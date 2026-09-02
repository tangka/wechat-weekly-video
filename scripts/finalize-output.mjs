#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));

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
    maxBuffer: 64 * 1024 * 1024,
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
      `ffprobe ${filePath}`,
    ),
  );
}

function fraction(value) {
  const [numerator, denominator] = String(value || "0/1").split("/").map(Number);
  return denominator ? numerator / denominator : 0;
}

function lastNumber(log, pattern) {
  const matches = [...String(log || "").matchAll(pattern)];
  return matches.length ? Number(matches.at(-1)[1]) : null;
}

function analyzeLoudness(filePath) {
  const log = run(
    "ffmpeg",
    ["-hide_banner", "-i", filePath, "-af", "ebur128=peak=true", "-f", "null", "-"],
    "final loudness analysis",
  );
  return {
    integratedLufs: lastNumber(log, /\bI:\s*(-?\d+(?:\.\d+)?)\s*LUFS/g),
    truePeakDbfs: lastNumber(log, /\bPeak:\s*(-?\d+(?:\.\d+)?)\s*dBFS/g),
  };
}

function beatSampleTimes(config) {
  const duration = Number(config.duration);
  const samples = new Set([0.05, Math.max(0.05, duration - 0.05)]);
  for (const beat of config.beats || []) {
    const start = Number(beat.start);
    const end = Number(beat.end);
    if (Number.isFinite(start) && Number.isFinite(end) && end > start) samples.add((start + end) / 2);
  }
  return [...samples].sort((a, b) => a - b);
}

function expectedSize(aspect) {
  if (aspect === "3:4") return { width: 1080, height: 1440 };
  if (aspect === "9:16") return { width: 1080, height: 1920 };
  return null;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const projectDir = path.resolve(args.project || ".");
  const input = path.resolve(projectDir, args.input || "renders/raw.mp4");
  const output = path.resolve(projectDir, args.output || "output/video.mp4");
  const mix = path.join(projectDir, "assets", "audio", "mix.m4a");
  const qaDir = path.join(projectDir, "qa");
  const outputDir = path.dirname(output);
  await Promise.all([mkdir(qaDir, { recursive: true }), mkdir(outputDir, { recursive: true })]);

  const validationScript = path.join(scriptDir, "validate-project.mjs");
  const validation = spawnSync(process.execPath, [validationScript, "--project", projectDir], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 64 * 1024 * 1024,
  });
  if (validation.status !== 0) {
    throw new Error(`project validation failed before finalize:\n${validation.stderr || validation.stdout || "unknown error"}`);
  }

  await Promise.all([access(input), access(mix)]);
  const config = JSON.parse(await readFile(path.join(projectDir, "video.config.json"), "utf8"));
  const duration = Number(config.duration);
  const size = expectedSize(config.aspect);
  if (!size || !Number.isFinite(duration)) throw new Error("video.config.json has an invalid aspect or duration");

  run(
    "ffmpeg",
    [
      "-hide_banner",
      "-loglevel",
      "error",
      "-y",
      "-i",
      input,
      "-i",
      mix,
      "-map",
      "0:v:0",
      "-map",
      "1:a:0",
      "-c:v",
      "libx264",
      "-preset",
      "medium",
      "-crf",
      "18",
      "-pix_fmt",
      "yuv420p",
      "-r",
      "30",
      "-fps_mode",
      "cfr",
      "-af",
      "loudnorm=I=-15:LRA=7:TP=-1.5",
      "-c:a",
      "aac",
      "-b:a",
      "192k",
      "-ar",
      "48000",
      "-ac",
      "2",
      "-t",
      String(duration),
      "-movflags",
      "+faststart",
      output,
    ],
    "final video mux and normalization",
  );

  const cover = path.join(outputDir, "cover.png");
  const firstFrame = path.join(qaDir, "first-frame.png");
  const lastFrame = path.join(qaDir, "last-frame.png");
  const contactSheet = path.join(qaDir, "contact-sheet.jpg");
  const coverAt = Math.max(0.05, Math.min(duration - 0.05, Number(config.coverAtSeconds ?? config.outputs?.coverAtSeconds ?? 0.2)));
  for (const [at, target, label] of [
    [0.05, firstFrame, "first frame"],
    [Math.max(0.05, duration - 0.05), lastFrame, "last frame"],
    [coverAt, cover, "cover"],
  ]) {
    run(
      "ffmpeg",
      ["-hide_banner", "-loglevel", "error", "-y", "-ss", Number(at).toFixed(3), "-i", output, "-frames:v", "1", target],
      `${label} extraction`,
    );
  }

  const sampleTimes = beatSampleTimes(config);
  const sampleFrames = [...new Set(sampleTimes.map((time) => Math.max(0, Math.min(Math.round(time * 30), Math.round(duration * 30) - 1))))];
  const select = sampleFrames.map((frame) => `eq(n\\,${frame})`).join("+");
  const columns = 4;
  const rows = Math.ceil(sampleFrames.length / columns);
  const cellWidth = 240;
  const cellHeight = Math.ceil((cellWidth * size.height) / size.width / 2) * 2;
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
      `select=${select},setpts=N/FRAME_RATE/TB,scale=${cellWidth}:-2:force_original_aspect_ratio=decrease,pad=${cellWidth}:${cellHeight}:(ow-iw)/2:(oh-ih)/2:black,tile=${columns}x${rows}:padding=6:margin=8:color=black`,
      "-frames:v",
      "1",
      contactSheet,
    ],
    "contact sheet generation",
  );

  const metadata = probe(output);
  const videoStreams = metadata.streams?.filter((stream) => stream.codec_type === "video") || [];
  const audioStreams = metadata.streams?.filter((stream) => stream.codec_type === "audio") || [];
  const subtitleStreams = metadata.streams?.filter((stream) => stream.codec_type === "subtitle") || [];
  const video = videoStreams[0] || {};
  const finalDuration = Number(metadata.format?.duration || 0);
  const fps = fraction(video.r_frame_rate);
  const loudness = analyzeLoudness(output);
  const blackLog = run(
    "ffmpeg",
    [
      "-hide_banner",
      "-i",
      output,
      "-vf",
      "blackdetect=d=0.08:pix_th=0.05:pic_th=0.98",
      "-an",
      "-f",
      "null",
      "-",
    ],
    "black-frame analysis",
  );
  const blackDurations = [...blackLog.matchAll(/black_duration:([0-9.]+)/g)].map((match) => Number(match[1]));
  const coverProbe = probe(cover);
  const coverVideo = coverProbe.streams?.find((stream) => stream.codec_type === "video") || {};

  const errors = [];
  const warnings = [];
  if (videoStreams.length !== 1) errors.push(`expected one video stream, found ${videoStreams.length}`);
  if (audioStreams.length !== 1) errors.push(`expected one mixed audio stream, found ${audioStreams.length}`);
  if (subtitleStreams.length > 0) errors.push("subtitle streams are forbidden");
  if (video.codec_name !== "h264") errors.push(`video codec must be H.264, found ${video.codec_name || "none"}`);
  if (audioStreams[0]?.codec_name !== "aac") errors.push(`audio codec must be AAC, found ${audioStreams[0]?.codec_name || "none"}`);
  if (video.width !== size.width || video.height !== size.height) {
    errors.push(`output size ${video.width}x${video.height} does not match ${size.width}x${size.height}`);
  }
  if (Math.abs(fps - 30) > 0.01) errors.push(`fps must be 30, found ${fps}`);
  if (finalDuration < 24 || finalDuration > 40.05) errors.push(`output duration must be 24–40 seconds, found ${finalDuration.toFixed(3)}`);
  if (Math.abs(finalDuration - duration) > 0.15) {
    errors.push(`output duration ${finalDuration.toFixed(3)} differs from config ${duration.toFixed(3)} by more than 0.15s`);
  }
  if (loudness.integratedLufs === null) errors.push("integrated loudness could not be measured");
  else if (loudness.integratedLufs < -17 || loudness.integratedLufs > -13) {
    errors.push(`integrated loudness must be -17 to -13 LUFS, found ${loudness.integratedLufs}`);
  }
  if (loudness.truePeakDbfs === null) errors.push("true peak could not be measured");
  else if (loudness.truePeakDbfs > -1) errors.push(`true peak must be at or below -1 dBFS, found ${loudness.truePeakDbfs}`);
  const longestBlack = blackDurations.length ? Math.max(...blackDurations) : 0;
  if (longestBlack > 0.5) errors.push(`black segment exceeds 0.5 seconds (${longestBlack.toFixed(3)}s)`);
  else if (longestBlack > 0.35) warnings.push(`black segment approaches the 0.5s limit (${longestBlack.toFixed(3)}s)`);
  if (coverVideo.width !== size.width || coverVideo.height !== size.height) {
    errors.push(`cover size ${coverVideo.width}x${coverVideo.height} does not match ${size.width}x${size.height}`);
  }

  const report = {
    ok: errors.length === 0,
    errors,
    warnings,
    media: {
      duration: finalDuration,
      configuredDuration: duration,
      width: video.width,
      height: video.height,
      fps,
      videoCodec: video.codec_name,
      audioCodec: audioStreams[0]?.codec_name,
      audioSampleRate: audioStreams[0]?.sample_rate,
      audioChannels: audioStreams[0]?.channels,
      integratedLufs: loudness.integratedLufs,
      truePeakDbfs: loudness.truePeakDbfs,
      blackDurations,
      longestBlack,
    },
    artifacts: {
      video: path.relative(projectDir, output),
      cover: path.relative(projectDir, cover),
      contactSheet: path.relative(projectDir, contactSheet),
      firstFrame: path.relative(projectDir, firstFrame),
      lastFrame: path.relative(projectDir, lastFrame),
      narrationStem: "qa/narration-stem.wav",
      bgmStem: "qa/bgm-stem.wav",
      duckedBgmStem: "qa/bgm-ducked.wav",
      mix: "assets/audio/mix.m4a",
    },
    samples: sampleTimes,
    manualChecks: [
      "watch the complete video at normal speed twice",
      "narration is natural and synchronized with every source cut and capsule",
      "BGM is instrumental and ducks cleanly under speech",
      "no WeChat player chrome is baked into the composition",
      "direct source media remains readable and the lower overlay region stays quiet",
    ],
  };
  await writeFile(path.join(qaDir, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  if (!report.ok) process.exitCode = 1;
}

main().catch(async (error) => {
  process.stderr.write(`${error.stack || error.message}\n`);
  process.exitCode = 1;
});
