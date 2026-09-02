#!/usr/bin/env node

import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

function parseProject(argv) {
  const index = argv.indexOf("--project");
  return path.resolve(index >= 0 && argv[index + 1] ? argv[index + 1] : ".");
}

function charCount(value) {
  return Array.from(value || "").length;
}

async function sha256(filePath) {
  const body = await readFile(filePath);
  return createHash("sha256").update(body).digest("hex");
}

function probe(filePath) {
  const result = spawnSync(
    "ffprobe",
    [
      "-v",
      "error",
      "-show_entries",
      "format=duration:stream=codec_type,codec_name,width,height,r_frame_rate,sample_rate,channels",
      "-of",
      "json",
      filePath,
    ],
    { encoding: "utf8" },
  );
  if (result.status !== 0) throw new Error(result.stderr || `ffprobe failed for ${filePath}`);
  return JSON.parse(result.stdout);
}

function decodedPixelSha256(filePath) {
  const result = spawnSync(
    "ffmpeg",
    ["-hide_banner", "-loglevel", "error", "-i", filePath, "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgba", "pipe:1"],
    { encoding: null, maxBuffer: 128 * 1024 * 1024 },
  );
  if (result.status !== 0) throw new Error(`pixel decode failed: ${String(result.stderr || "")}`);
  return createHash("sha256").update(result.stdout).digest("hex");
}

function imageSsim(first, second) {
  const result = spawnSync(
    "ffmpeg",
    [
      "-hide_banner",
      "-i",
      first,
      "-i",
      second,
      "-filter_complex",
      "[0:v]scale=256:256,format=yuv444p[a];[1:v]scale=256:256,format=yuv444p[b];[a][b]ssim",
      "-f",
      "null",
      "-",
    ],
    { encoding: "utf8", maxBuffer: 8 * 1024 * 1024 },
  );
  if (result.status !== 0) throw new Error(result.stderr || "SSIM comparison failed");
  const match = `${result.stdout || ""}${result.stderr || ""}`.match(/All:([0-9.]+)/);
  if (!match) throw new Error("SSIM result was not found");
  return Number(match[1]);
}

function resolveInside(projectDir, relativePath) {
  const normalized = String(relativePath).replace(/^\.\//, "");
  const resolved = path.resolve(projectDir, normalized);
  if (resolved !== projectDir && !resolved.startsWith(`${projectDir}${path.sep}`)) {
    throw new Error(`Asset escapes the project directory: ${relativePath}`);
  }
  return resolved;
}

async function main() {
  const projectDir = parseProject(process.argv.slice(2));
  const errors = [];
  const warnings = [];
  const details = {};

  try {
    await access(path.join(projectDir, ".silent-signal-project"));
  } catch {
    errors.push("missing project marker .silent-signal-project");
  }

  const config = JSON.parse(await readFile(path.join(projectDir, "video.config.json"), "utf8"));
  const manifest = JSON.parse(await readFile(path.join(projectDir, "source-manifest.json"), "utf8"));
  const html = await readFile(path.join(projectDir, "index.html"), "utf8");

  if (manifest.schemaVersion !== 2) errors.push("source manifest schemaVersion must be 2");

  if (config.mode !== "bgm-only") errors.push("config.mode must be bgm-only");
  if (!Number.isFinite(config.duration) || config.duration < 6 || config.duration > 12) {
    errors.push("duration must be between 6 and 12 seconds");
  }
  if (config.fps !== 30) errors.push("fps must be 30");
  if (config.aspect !== "3:4") errors.push("aspect must be 3:4 for wechat-silent-signal-video");
  const expectedSize = [1080, 1440];
  if (config.width !== expectedSize[0] || config.height !== expectedSize[1]) {
    errors.push(`unexpected canvas ${config.width}x${config.height} for ${config.aspect}`);
  }
  if (!Array.isArray(config.titleLines) || config.titleLines.length < 1 || config.titleLines.length > 2) {
    errors.push("titleLines must contain one or two lines");
  }
  for (const line of config.titleLines || []) {
    if (charCount(line) > 18) errors.push(`title line exceeds 18 characters: ${line}`);
    else if (charCount(line) > 16) warnings.push(`title line is dense (${charCount(line)} characters): ${line}`);
  }
  if (!Array.isArray(config.bullets) || config.bullets.length > 3) errors.push("bullets must contain zero to three items");
  for (const bullet of config.bullets || []) {
    if (charCount(bullet) > 30) errors.push(`bullet exceeds 30 characters: ${bullet}`);
    else if (charCount(bullet) > 24) warnings.push(`bullet is dense (${charCount(bullet)} characters): ${bullet}`);
  }
  if (!Array.isArray(config.images) || config.images.length < 2 || config.images.length > 3) {
    errors.push("images must contain two or three sources");
  }

  const forbiddenConfigKeys = Object.keys(config).filter((key) => /voice|speech|narration|tts/i.test(key));
  if (forbiddenConfigKeys.length > 0) errors.push(`voice-related config keys are forbidden: ${forbiddenConfigKeys.join(", ")}`);
  if ((html.match(/<audio\b/gi) || []).length !== 1) errors.push("composition must contain exactly one audio element");
  if (/\bvoiceover\b|\bnarration\b|text-to-speech|edge-tts/i.test(html)) {
    errors.push("composition contains a narration or TTS marker");
  }
  if (!html.includes(`data-duration="${config.duration}"`)) errors.push("static root duration does not match config");
  if (!html.includes(`data-width="${config.width}"`) || !html.includes(`data-height="${config.height}"`)) {
    errors.push("static root dimensions do not match config");
  }

  const imageHashes = [];
  const pixelHashes = [];
  const imageDetails = [];
  const imagePaths = [];
  for (let index = 0; index < (config.images || []).length; index += 1) {
    const assetPath = resolveInside(projectDir, config.images[index]);
    try {
      const hash = await sha256(assetPath);
      const pixelHash = decodedPixelSha256(assetPath);
      imageHashes.push(hash);
      pixelHashes.push(pixelHash);
      imagePaths.push(assetPath);
      const manifestItem = manifest.images?.[index];
      if (!manifestItem || manifestItem.sha256 !== hash) errors.push(`source image hash mismatch at index ${index + 1}`);
      if (!manifestItem?.sourceId) errors.push(`source image ${index + 1} is missing sourceId provenance`);
      if (manifestItem?.pixelSha256 !== pixelHash) errors.push(`source image pixel hash mismatch at index ${index + 1}`);
      const metadata = probe(assetPath);
      const stream = metadata.streams?.find((item) => item.codec_type === "video");
      if (!stream?.width || !stream?.height) errors.push(`source image ${index + 1} is not decodable`);
      if (Math.max(stream?.width || 0, stream?.height || 0) < 600) {
        errors.push(`source image ${index + 1} is too small: ${stream?.width || 0}x${stream?.height || 0}`);
      }
      imageDetails.push({
        path: config.images[index],
        width: stream?.width,
        height: stream?.height,
        sha256: hash,
        pixelSha256: pixelHash,
        sourceId: manifestItem?.sourceId,
      });
    } catch (error) {
      errors.push(`source image ${index + 1} failed validation: ${error.message}`);
    }
  }
  if (new Set(imageHashes).size !== imageHashes.length) errors.push("source images must be different files, not duplicate hashes");
  if (new Set(pixelHashes).size !== pixelHashes.length) errors.push("source images decode to identical pixels and are not distinct sources");
  const sourceIds = (manifest.images || []).map((item) => item?.sourceId).filter(Boolean);
  if (sourceIds.length !== config.images?.length || new Set(sourceIds).size !== sourceIds.length) {
    errors.push("each source image must have a unique sourceId");
  }
  for (let first = 0; first < imagePaths.length; first += 1) {
    for (let second = first + 1; second < imagePaths.length; second += 1) {
      try {
        const ssim = imageSsim(imagePaths[first], imagePaths[second]);
        if (ssim >= 0.985) {
          errors.push(`source images ${first + 1} and ${second + 1} are perceptually near-identical (SSIM ${ssim.toFixed(4)})`);
        }
      } catch (error) {
        errors.push(`source image similarity check failed for ${first + 1}/${second + 1}: ${error.message}`);
      }
    }
  }

  try {
    const bgmPath = resolveInside(projectDir, config.bgm);
    const bgmHash = await sha256(bgmPath);
    if (manifest.bgm?.loopSha256 !== bgmHash) errors.push("BGM loop hash does not match manifest");
    for (const field of ["title", "source", "license"]) {
      if (!manifest.bgm?.[field]) errors.push(`BGM provenance is missing ${field}`);
    }
    const metadata = probe(bgmPath);
    const streams = metadata.streams?.filter((item) => item.codec_type === "audio") || [];
    if (streams.length !== 1) errors.push("BGM asset must contain exactly one audio stream");
    const bgmDuration = Number(metadata.format?.duration || 0);
    if (Math.abs(bgmDuration - config.duration) > 0.12) {
      errors.push(`BGM duration ${bgmDuration.toFixed(3)}s does not match video duration ${config.duration}s`);
    }
    details.bgm = { duration: bgmDuration, codec: streams[0]?.codec_name, channels: streams[0]?.channels };
  } catch (error) {
    errors.push(`BGM failed validation: ${error.message}`);
  }

  const starts = config.timeline?.imageStarts || [];
  const visibleEnds = [...starts.slice(1), config.timeline?.fadeStart];
  if (starts.length !== config.images?.length) errors.push("timeline imageStarts count does not match images");
  for (let index = 0; index < starts.length; index += 1) {
    const hold = Number(visibleEnds[index]) - Number(starts[index]);
    if (!Number.isFinite(hold) || hold < 1.5) errors.push(`source image ${index + 1} is visible for less than 1.5 seconds`);
  }
  if (!(config.timeline?.fadeStart < config.timeline?.loopStart && config.timeline?.loopStart < config.duration)) {
    errors.push("fadeStart and loopStart are invalid");
  }

  details.images = imageDetails;
  const report = { ok: errors.length === 0, errors, warnings, details };
  await mkdir(path.join(projectDir, "qa"), { recursive: true });
  await writeFile(path.join(projectDir, "qa", "project-validation.json"), `${JSON.stringify(report, null, 2)}\n`);
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  if (!report.ok) process.exitCode = 1;
}

main().catch((error) => {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
});
