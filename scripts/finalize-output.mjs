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

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const projectDir = path.resolve(args.project || ".");
  const input = path.resolve(projectDir, args.input || "renders/raw.mp4");
  const output = path.resolve(projectDir, args.output || "output/video.mp4");
  const outputDir = path.dirname(output);
  const qaDir = path.join(projectDir, "qa");
  await Promise.all([mkdir(outputDir, { recursive: true }), mkdir(qaDir, { recursive: true })]);

  const config = JSON.parse(await readFile(path.join(projectDir, "video.config.json"), "utf8"));
  run(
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
  const coverAt = Math.min(0.2, Math.max(0.05, duration / 8)).toFixed(3);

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
  if (loopSsim === null) errors.push("loop SSIM could not be measured");
  else if (loopSsim < 0.9) errors.push(`first/last frame loop SSIM is too low: ${loopSsim}`);
  if (blackDurations.some((value) => value > 1)) errors.push(`black segment exceeds one second: ${Math.max(...blackDurations)}s`);
  else if (blackDurations.some((value) => value > 0.65)) warnings.push("dark loop transition is longer than 0.65 seconds");

  const report = {
    ok: errors.length === 0,
    errors,
    warnings,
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
      "two consecutive loops have no visible or audible jump",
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
