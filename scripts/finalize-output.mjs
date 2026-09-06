#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

function parseArgs(argv) {
  const result = {};
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token.startsWith("--")) throw new Error(`Unexpected argument: ${token}`);
    const value = argv[index + 1];
    if (!value || value.startsWith("--")) throw new Error(`Missing value for ${token}`);
    result[token.slice(2)] = value;
    index += 1;
  }
  return result;
}

function run(command, args, label, inherit = false) {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    stdio: inherit ? "inherit" : ["ignore", "pipe", "pipe"],
  });
  if (result.status !== 0) {
    throw new Error(`${label} failed:\n${result.stderr || result.stdout || "unknown error"}`);
  }
  return `${result.stdout || ""}${result.stderr || ""}`;
}

function probe(filePath) {
  return JSON.parse(
    run(
      "ffprobe",
      [
        "-v",
        "error",
        "-show_entries",
        "format=duration,size,bit_rate:stream=codec_type,codec_name,width,height,r_frame_rate,sample_rate,channels",
        "-of",
        "json",
        filePath,
      ],
      "ffprobe",
    ),
  );
}

function fraction(value) {
  const [numerator, denominator] = String(value || "0/1").split("/").map(Number);
  return denominator ? numerator / denominator : 0;
}

function parseLoudness(log) {
  const integrated = [...log.matchAll(/\bI:\s*(-?\d+(?:\.\d+)?)\s*LUFS/g)].at(-1);
  const peak = [...log.matchAll(/\bPeak:\s*(-?\d+(?:\.\d+)?)\s*dBFS/g)].at(-1);
  return {
    integratedLufs: integrated ? Number(integrated[1]) : null,
    truePeakDbfs: peak ? Number(peak[1]) : null,
  };
}

function audioTiming(filePath, expectedSamples, requireAacPackets = false) {
  const metadata = JSON.parse(run("ffprobe", [
    "-v", "error", "-select_streams", "a:0", "-show_packets", "-show_streams",
    "-show_entries", "stream=sample_rate,time_base,duration_ts:packet=pts,dts,duration",
    "-of", "json", filePath,
  ], "audio sample and timestamp verification"));
  const stream = metadata.streams?.[0];
  const sampleRate = Number(stream?.sample_rate);
  const timeBase = fraction(stream?.time_base);
  const streamSamples = Math.round(Number(stream?.duration_ts) * timeBase * sampleRate);
  if (sampleRate !== 48000 || streamSamples !== expectedSamples) {
    throw new Error(`Continuous BGM must contain ${expectedSamples} samples at 48000Hz; found ${streamSamples} at ${sampleRate}Hz.`);
  }
  const packets = metadata.packets || [];
  if (!packets.length) throw new Error("Continuous BGM has no audio packets.");
  let previousEnd = null;
  let effectiveSamples = 0;
  let largestPacketSamples = 0;
  for (const packet of packets) {
    const start = Math.round(Number(packet.pts) * timeBase * sampleRate);
    const count = Math.round(Number(packet.duration) * timeBase * sampleRate);
    if (!Number.isFinite(start) || !Number.isFinite(count) || count <= 0 ||
        (previousEnd !== null && start !== previousEnd)) {
      throw new Error(`Continuous BGM has an audio timestamp gap or overlap at ${start / 48000}s.`);
    }
    if (requireAacPackets && count > 1024) {
      throw new Error(`Continuous BGM has an overlong AAC packet (${count} samples) at ${start / 48000}s.`);
    }
    effectiveSamples += Math.max(0, Math.min(start + count, expectedSamples) - Math.max(start, 0));
    largestPacketSamples = Math.max(largestPacketSamples, count);
    previousEnd = start + count;
  }
  if (effectiveSamples !== expectedSamples) {
    throw new Error(`Continuous BGM packet coverage is ${effectiveSamples} samples; expected ${expectedSamples}.`);
  }
  return { sampleRate, effectiveSamples, streamSamples, packetCount: packets.length, largestPacketSamples, timestampsContinuous: true };
}

function finalizeContinuousAudio(input, output, duration) {
  const expectedSamples = Math.round(duration * 48000);
  audioTiming(input, expectedSamples, true);
  const sourceLoudness = parseLoudness(run("ffmpeg", [
    "-hide_banner", "-i", input, "-map", "0:a:0", "-af", "ebur128=peak=true", "-f", "null", "-",
  ], "continuous BGM source loudness"));
  if (sourceLoudness.integratedLufs === null || sourceLoudness.truePeakDbfs === null) {
    throw new Error("Continuous BGM source loudness could not be measured.");
  }
  const gainDb = Math.min(-15 - sourceLoudness.integratedLufs, -1.5 - sourceLoudness.truePeakDbfs);
  run("ffmpeg", [
    "-hide_banner", "-loglevel", "error", "-y", "-i", input,
    "-map", "0:v:0", "-map", "0:a:0", "-c:v", "copy",
    "-af", `volume=${gainDb.toFixed(6)}dB,atrim=duration=${duration},asetpts=N/SR/TB`,
    "-c:a", "aac", "-b:a", "160k", "-ar", "48000", "-ac", "2",
    "-t", String(duration), "-movflags", "+faststart", output,
  ], "continuous BGM fixed-gain normalization");
  return {
    mode: "fixed-gain", gainDb: Number(gainDb.toFixed(6)), sourceLoudness,
    targetIntegratedLufs: -15, targetTruePeakDbfs: -1.5,
    timing: audioTiming(output, expectedSamples, true),
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const projectDir = path.resolve(args.project || ".");
  const input = path.resolve(projectDir, args.input || "renders/raw.mp4");
  const output = path.resolve(projectDir, args.output || "output/video.mp4");
  const outputDir = path.dirname(output);
  const qaDir = path.join(projectDir, "qa");
  await Promise.all([mkdir(outputDir, { recursive: true }), mkdir(qaDir, { recursive: true })]);

  const config = JSON.parse(await readFile(path.join(projectDir, "video.config.json"), "utf8"));
  const sceneBased = config.template === "split-overlay" && config.schemaVersion === 2;
  let sceneAudio = null;
  if (sceneBased) {
    run(process.execPath, [path.join(projectDir, "scripts/validate-project.mjs"), "--project", projectDir], "scene contract validation");
    const { muxPreparedAudio } = await import("./continuous-audio.mjs");
    const manifest = JSON.parse(await readFile(path.join(projectDir, "source-manifest.json"), "utf8"));
    sceneAudio = await muxPreparedAudio(input, path.resolve(projectDir, config.bgm), output, config.duration, manifest.bgm.preparedSha256);
  }
  const continuousAudio = sceneAudio || (config.template === "split-overlay"
    ? finalizeContinuousAudio(input, output, Number(config.duration))
    : null);
  if (!continuousAudio) run(
    "ffmpeg",
    [
      "-hide_banner",
      "-loglevel",
      "error",
      "-y",
      "-i",
      input,
      "-map",
      "0:v:0",
      "-map",
      "0:a:0",
      "-c:v",
      "copy",
      "-af",
      "loudnorm=I=-15:LRA=5:TP=-1.5",
      "-c:a",
      "aac",
      "-b:a",
      "160k",
      "-ar",
      "48000",
      "-ac",
      "2",
      "-shortest",
      "-movflags",
      "+faststart",
      output,
    ],
    "audio normalization",
  );

  const metadata = probe(output);
  const duration = Number(metadata.format?.duration || 0);
  const videoStreams = metadata.streams?.filter((stream) => stream.codec_type === "video") || [];
  const audioStreams = metadata.streams?.filter((stream) => stream.codec_type === "audio") || [];
  const subtitleStreams = metadata.streams?.filter((stream) => stream.codec_type === "subtitle") || [];
  const video = videoStreams[0] || {};

  const cover = path.join(outputDir, "cover.png");
  const firstFrame = path.join(qaDir, "first-frame.png");
  const lastFrame = path.join(qaDir, "last-frame.png");
  const contactSheet = path.join(qaDir, "contact-sheet.jpg");
  const lastAt = Math.max(0, duration - 0.05).toFixed(3);
  const coverAt = (sceneBased ? 0.4 : Math.min(0.2, Math.max(0.05, duration / 8))).toFixed(3);

  for (const [at, target] of [
    ["0.050", firstFrame],
    [lastAt, lastFrame],
    [coverAt, cover],
  ]) {
    run(
      "ffmpeg",
      ["-hide_banner", "-loglevel", "error", "-y", "-ss", at, "-i", output, "-frames:v", "1", target],
      `frame extraction at ${at}s`,
    );
  }

  const sampleFps = Math.max(0.1, 6 / Math.max(duration, 1)).toFixed(6);
  run(
    "ffmpeg",
    [
      "-hide_banner",
      "-loglevel",
      "error",
      "-y",
      "-i",
      output,
      "-vf",
      `fps=${sampleFps},scale=270:-2:force_original_aspect_ratio=decrease,pad=270:360:0:0:white,tile=3x2:padding=6:margin=8:color=black`,
      "-frames:v",
      "1",
      contactSheet,
    ],
    "contact sheet generation",
  );

  const ssimLog = run(
    "ffmpeg",
    ["-hide_banner", "-i", firstFrame, "-i", lastFrame, "-lavfi", "ssim", "-f", "null", "-"],
    "loop frame comparison",
  );
  const ssimMatch = ssimLog.match(/All:([0-9.]+)/);
  const loopSsim = ssimMatch ? Number(ssimMatch[1]) : null;

  const loudness = parseLoudness(
    run("ffmpeg", ["-hide_banner", "-i", output, "-af", "ebur128=peak=true", "-f", "null", "-"], "loudness analysis"),
  );
  const blackLog = run(
    "ffmpeg",
    ["-hide_banner", "-i", output, "-vf", "blackdetect=d=0.12:pix_th=0.08", "-an", "-f", "null", "-"],
    "black-frame analysis",
  );
  const blackDurations = [...blackLog.matchAll(/black_duration:([0-9.]+)/g)].map((match) => Number(match[1]));

  const errors = [];
  const warnings = [];
  if (config.aspect !== "3:4" || config.width !== 1080 || config.height !== 1440) {
    errors.push(`wechat-silent-signal-video requires 3:4 at 1080x1440, found ${config.aspect} at ${config.width}x${config.height}`);
  }
  if (videoStreams.length !== 1) errors.push(`expected one video stream, found ${videoStreams.length}`);
  if (audioStreams.length !== 1) errors.push(`expected one BGM audio stream, found ${audioStreams.length}`);
  if (subtitleStreams.length > 0) errors.push("subtitle streams are forbidden");
  if (duration < 6 || duration > 12.12) errors.push(`duration out of range: ${duration.toFixed(3)}s`);
  if (Math.abs(duration - Number(config.duration)) > 0.12) errors.push("output duration does not match project config");
  if (video.width !== config.width || video.height !== config.height) {
    errors.push(`output size ${video.width}x${video.height} does not match ${config.width}x${config.height}`);
  }
  const fps = fraction(video.r_frame_rate);
  if (Math.abs(fps - 30) > 0.01) errors.push(`fps must be 30, found ${fps}`);
  if (loudness.integratedLufs === null) errors.push("integrated loudness could not be measured");
  else if (loudness.integratedLufs < -18 || loudness.integratedLufs > -12) {
    errors.push(`integrated loudness out of range: ${loudness.integratedLufs} LUFS`);
  }
  if (loudness.truePeakDbfs === null) errors.push("true peak could not be measured");
  else if (loudness.truePeakDbfs > -1) errors.push(`true peak is too high: ${loudness.truePeakDbfs} dBFS`);
  if (!sceneBased && loopSsim === null) errors.push("loop SSIM could not be measured");
  else if (!sceneBased && loopSsim < 0.9) errors.push(`first/last frame loop SSIM is too low: ${loopSsim}`);
  if (blackDurations.some((value) => value > 1)) errors.push(`black segment exceeds one second: ${Math.max(...blackDurations)}s`);
  else if (blackDurations.some((value) => value > 0.65)) warnings.push("dark loop transition is longer than 0.65 seconds");

  let sceneQuality;
  if (sceneBased) {
    const { validateSceneOutput } = await import("./scene-output-qa.mjs");
    sceneQuality = await validateSceneOutput(projectDir, output, config);
    if (!sceneQuality.ok) errors.push("Rendered scene checks failed; see qa/scene-output-qa.json");
  }
  const report = {
    ok: errors.length === 0,
    errors,
    warnings,
    ...(sceneBased ? { deliveryReady: false, status: "machine-checks-only; visual and playback review required", sceneQuality } : {}),
    media: {
      duration,
      width: video.width,
      height: video.height,
      fps,
      videoCodec: video.codec_name,
      audioCodec: audioStreams[0]?.codec_name,
      audioChannels: audioStreams[0]?.channels,
      integratedLufs: loudness.integratedLufs,
      truePeakDbfs: loudness.truePeakDbfs,
      loopSsim,
      blackDurations,
      ...(continuousAudio ? { audioNormalization: continuousAudio } : {}),
    },
    artifacts: {
      video: path.relative(projectDir, output),
      cover: path.relative(projectDir, cover),
      contactSheet: path.relative(projectDir, contactSheet),
      firstFrame: path.relative(projectDir, firstFrame),
      lastFrame: path.relative(projectDir, lastFrame),
    },
    manualChecks: [
      "the WeChat Channels canvas is 3:4 at 1080x1440",
      "BGM is instrumental and contains no voice or lyrics",
      "all source images are direct, readable, and factually matched",
      "top and bottom WeChat safe zones are clear",
      sceneBased ? "four normal-speed plays confirm legibility and continuous source music within each play" : "two consecutive loops have no visible or audible jump",
    ],
  };

  await writeFile(path.join(qaDir, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  if (!report.ok) process.exitCode = 1;
}

main().catch((error) => {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
});
