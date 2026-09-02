#!/usr/bin/env node

import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { access, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { spawnSync } from "node:child_process";

const AUDIO_PATHS = {
  narration: "qa/narration-stem.wav",
  bgm: "qa/bgm-stem.wav",
  bgmDucked: "qa/bgm-ducked.wav",
  mix: "assets/audio/mix.m4a",
};
const VOICE_PRESETS = Object.freeze({
  "mandarin-sunshine-male": { name: "zh-CN-YunxiNeural", rate: "-3%", pitch: "+0Hz" },
  "mandarin-lively-female": { name: "zh-CN-XiaoyiNeural", rate: "-3%", pitch: "+0Hz" },
  "liaoning-humorous-female": { name: "zh-CN-liaoning-XiaobeiNeural", rate: "-3%", pitch: "+0Hz" },
  "shaanxi-bright-female": { name: "zh-CN-shaanxi-XiaoniNeural", rate: "-3%", pitch: "+0Hz" },
});

function parseArgs(argv) {
  const projectAt = argv.indexOf("--project");
  return { projectDir: path.resolve(projectAt >= 0 && argv[projectAt + 1] ? argv[projectAt + 1] : ".") };
}

function run(command, args, label, encoding = "utf8") {
  const result = spawnSync(command, args, {
    encoding,
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 128 * 1024 * 1024,
  });
  if (result.status !== 0) {
    const stderr = encoding === null ? String(result.stderr || "") : result.stderr;
    const stdout = encoding === null ? String(result.stdout || "") : result.stdout;
    throw new Error(`${label} failed:\n${stderr || stdout || "unknown error"}`);
  }
  return result.stdout;
}

function probe(filePath) {
  return JSON.parse(
    run(
      "ffprobe",
      [
        "-v",
        "error",
        "-show_entries",
        "format=duration,size:stream=codec_type,codec_name,width,height,pix_fmt,r_frame_rate,sample_rate,channels",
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

function charCount(value) {
  return Array.from(String(value || "")).length;
}

function normalizeSpeechText(value) {
  return String(value || "")
    .normalize("NFKC")
    .replace(/[\p{P}\p{Z}\p{S}\s]+/gu, "")
    .toLowerCase();
}

function continuousScript(texts) {
  return texts
    .map((text, index) => {
      const stripped = String(text || "").trim().replace(/[。！？!?…]+$/u, "");
      return `${stripped}${index === texts.length - 1 ? "。" : "；"}`;
    })
    .join("");
}

function parseSrtTimestamp(value) {
  const match = String(value || "").match(/^(\d{2}):(\d{2}):(\d{2}),(\d{3})$/);
  if (!match) throw new Error(`invalid SRT timestamp: ${value}`);
  return Number((Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]) + Number(match[4]) / 1000).toFixed(3));
}

function parseSrt(body) {
  return String(body || "")
    .trim()
    .split(/\r?\n\s*\r?\n/)
    .filter(Boolean)
    .map((block, index) => {
      const lines = block.split(/\r?\n/);
      const timingLine = lines.find((line) => line.includes(" --> "));
      if (!timingLine) throw new Error(`cue ${index + 1} is missing timing`);
      const [start, end] = timingLine.split(" --> ").map((item) => item.trim());
      const timingIndex = lines.indexOf(timingLine);
      return { index: index + 1, start: parseSrtTimestamp(start), end: parseSrtTimestamp(end), text: lines.slice(timingIndex + 1).join(" ").trim() };
    });
}

function detectSilences(filePath, minimum = 0.65) {
  const result = spawnSync(
    "ffmpeg",
    ["-hide_banner", "-i", filePath, "-af", `silencedetect=noise=-48dB:d=${minimum}`, "-f", "null", "-"],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 16 * 1024 * 1024 },
  );
  if (result.status !== 0) throw new Error(result.stderr || `silencedetect failed for ${filePath}`);
  const log = `${result.stdout || ""}${result.stderr || ""}`;
  const starts = [...log.matchAll(/silence_start:\s*(\d+(?:\.\d+)?)/g)].map((match) => Number(match[1]));
  const ends = [...log.matchAll(/silence_end:\s*(\d+(?:\.\d+)?)/g)].map((match) => Number(match[1]));
  return starts.map((start, index) => ({ start, end: ends[index] ?? Number.POSITIVE_INFINITY }));
}

function isHexSha256(value) {
  return /^[0-9a-f]{64}$/i.test(String(value || ""));
}

function nearlyEqual(first, second, tolerance = 0.05) {
  return Number.isFinite(first) && Number.isFinite(second) && Math.abs(first - second) <= tolerance;
}

function resolveInside(projectDir, relativePath, label) {
  if (!relativePath || typeof relativePath !== "string") throw new Error(`${label} path is missing`);
  if (path.isAbsolute(relativePath)) throw new Error(`${label} must be project-relative: ${relativePath}`);
  const resolved = path.resolve(projectDir, relativePath.replace(/^\.\//, ""));
  if (resolved !== projectDir && !resolved.startsWith(`${projectDir}${path.sep}`)) {
    throw new Error(`${label} escapes project directory: ${relativePath}`);
  }
  return resolved;
}

async function sha256File(filePath) {
  return await new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    const stream = createReadStream(filePath);
    stream.on("error", reject);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("end", () => resolve(hash.digest("hex")));
  });
}

function decodedPixelSha256(filePath) {
  const pixels = run(
    "ffmpeg",
    ["-hide_banner", "-loglevel", "error", "-i", filePath, "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgba", "pipe:1"],
    `pixel decode ${filePath}`,
    null,
  );
  return createHash("sha256").update(pixels).digest("hex");
}

function audioEnergy(filePath, start = null, duration = null) {
  const inputArgs = ["-hide_banner"];
  if (Number.isFinite(start)) inputArgs.push("-ss", String(start));
  inputArgs.push("-i", filePath);
  if (Number.isFinite(duration)) inputArgs.push("-t", String(duration));
  const result = spawnSync(
    "ffmpeg",
    [...inputArgs, "-af", "volumedetect,astats=metadata=1:reset=0", "-f", "null", "-"],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 16 * 1024 * 1024 },
  );
  if (result.status !== 0) throw new Error(result.stderr || `volumedetect failed for ${filePath}`);
  const log = `${result.stdout || ""}${result.stderr || ""}`;
  const meanMatch = log.match(/mean_volume:\s*(-?inf|-?\d+(?:\.\d+)?)\s*dB/i);
  const maxMatch = log.match(/max_volume:\s*(-?inf|-?\d+(?:\.\d+)?)\s*dB/i);
  const rmsMatches = [...log.matchAll(/RMS level dB:\s*(-?inf|-?\d+(?:\.\d+)?)/gi)];
  const parse = (match) => (!match || /inf/i.test(match[1]) ? Number.NEGATIVE_INFINITY : Number(match[1]));
  return { meanDb: parse(meanMatch), maxDb: parse(maxMatch), rmsDb: parse(rmsMatches.at(-1)) };
}

function decodedAudioDuration(filePath) {
  const pcm = run(
    "ffmpeg",
    ["-hide_banner", "-loglevel", "error", "-i", filePath, "-vn", "-ar", "48000", "-ac", "2", "-f", "s16le", "pipe:1"],
    `audio decode ${filePath}`,
    null,
  );
  return pcm.length / (48_000 * 2 * 2);
}

function manifestVisualEntries(manifest) {
  for (const key of ["beats", "visuals", "sources", "assets"]) {
    if (Array.isArray(manifest?.[key])) return manifest[key];
  }
  return [];
}

function manifestEntryForBeat(entries, beat, index) {
  return (
    entries.find((entry) => (entry?.beatId || entry?.id) === beat.id) ||
    entries.find((entry) => entry?.sourceId === beat.sourceId && (entry?.asset || entry?.path || entry?.copiedPath) === beat.asset) ||
    entries[index]
  );
}

function entryHash(entry) {
  return entry?.sha256 || entry?.hash || entry?.fileSha256 || "";
}

function entryPath(entry) {
  return entry?.copiedPath || entry?.asset || entry?.path || "";
}

function timingHashFromManifest(manifest) {
  const candidates = [
    manifest?.timingSha256,
    manifest?.timing?.sha256,
    manifest?.narrationTiming?.sha256,
    manifest?.hashes?.narrationTiming,
    manifest?.hashes?.timing,
  ];
  return candidates.find(isHexSha256) || "";
}

async function readJson(filePath, label) {
  try {
    return JSON.parse(await readFile(filePath, "utf8"));
  } catch (error) {
    throw new Error(`${label} is missing or invalid JSON: ${error.message}`);
  }
}

async function ensureRegularFile(filePath) {
  const info = await stat(filePath);
  if (!info.isFile()) throw new Error(`not a regular file: ${filePath}`);
}

function timingItems(timing) {
  if (Array.isArray(timing?.items)) return timing.items;
  if (Array.isArray(timing?.beats)) return timing.beats;
  return [];
}

function alignWordBoundaries(beats, boundaryPayload) {
  const words = (Array.isArray(boundaryPayload?.boundaries) ? boundaryPayload.boundaries : [])
    .map((item) => ({
      normalized: normalizeSpeechText(item?.text),
      start: Number(item?.offsetSeconds),
      end: Number(item?.offsetSeconds) + Number(item?.durationSeconds),
    }))
    .filter((item) => item.normalized);
  const segments = [];
  let cursor = 0;
  for (const beat of beats) {
    const target = normalizeSpeechText(beat.speech);
    const first = cursor;
    let consumed = "";
    while (cursor < words.length && consumed.length < target.length) {
      consumed += words[cursor].normalized;
      if (!target.startsWith(consumed)) throw new Error(`word boundary crosses beat ${beat.id}`);
      cursor += 1;
    }
    if (consumed !== target || cursor === first) throw new Error(`word boundaries do not cover beat ${beat.id}`);
    segments.push({ speechStart: words[first].start, speechEnd: words[cursor - 1].end });
  }
  if (cursor !== words.length) throw new Error("word-boundary transcript contains unassigned words");
  return segments;
}

async function main() {
  const { projectDir } = parseArgs(process.argv.slice(2));
  const errors = [];
  const warnings = [];
  const details = { projectDir };

  const configPath = path.join(projectDir, "video.config.json");
  const manifestPath = path.join(projectDir, "source-manifest.json");
  const timingPath = path.join(projectDir, "narration-timing.json");
  let config;
  let manifest;
  let timing;
  try {
    [config, manifest, timing] = await Promise.all([
      readJson(configPath, "video.config.json"),
      readJson(manifestPath, "source-manifest.json"),
      readJson(timingPath, "narration-timing.json"),
    ]);
  } catch (error) {
    errors.push(error.message);
  }

  if (config && manifest && timing) {
    const aspect = config.aspect || "3:4";
    const expected = aspect === "3:4" ? { width: 1080, height: 1440 } : aspect === "9:16" ? { width: 1080, height: 1920 } : null;
    const width = Number(config.width ?? config.canvas?.width);
    const height = Number(config.height ?? config.canvas?.height);
    const fps = Number(config.fps ?? config.canvas?.fps);
    const duration = Number(config.duration);
    const beats = Array.isArray(config.beats) ? config.beats : [];
    details.config = { aspect, width, height, fps, duration, beats: beats.length };

    if (!expected) errors.push(`aspect must be 3:4 or 9:16, found ${aspect}`);
    else if (width !== expected.width || height !== expected.height) {
      errors.push(`canvas ${width}x${height} does not match ${aspect} (${expected.width}x${expected.height})`);
    }
    if (fps !== 30) errors.push(`fps must be 30, found ${fps}`);
    if (!Number.isFinite(duration) || duration < 24 || duration > 40) errors.push(`duration must be 24–40 seconds, found ${duration}`);
    if (beats.length < 8 || beats.length > 14) errors.push(`beats must contain 8–14 items, found ${beats.length}`);

    const headlineRuns = config.headline?.runs;
    if (!Array.isArray(headlineRuns) || headlineRuns.length < 1 || headlineRuns.length > 3) {
      errors.push("headline.runs must contain 1–3 runs");
    } else if (headlineRuns.filter((run) => run?.accent).length > 1) {
      errors.push("headline.runs may contain at most one accent run");
    }
    if (!Array.isArray(config.deck) || config.deck.length < 1 || config.deck.length > 2) {
      errors.push("deck must contain one or two lines");
    }

    const ids = beats.map((beat) => beat?.id).filter(Boolean);
    if (ids.length !== beats.length || new Set(ids).size !== ids.length) errors.push("every beat must have a unique id");
    const visualEntries = manifestVisualEntries(manifest);
    if (visualEntries.length !== beats.length) {
      errors.push(`source manifest must contain one visual entry per beat (${beats.length}), found ${visualEntries.length}`);
    }

    const visualFingerprints = new Map();
    const assetDetails = [];
    for (let index = 0; index < beats.length; index += 1) {
      const beat = beats[index] || {};
      const label = `beat ${index + 1}${beat.id ? ` (${beat.id})` : ""}`;
      const start = Number(beat.start);
      const end = Number(beat.end);
      const beatDuration = end - start;
      if (!beat.speech || typeof beat.speech !== "string") errors.push(`${label} is missing speech`);
      if (!beat.capsule || typeof beat.capsule !== "string") errors.push(`${label} is missing capsule`);
      else {
        if (/\r|\n/.test(beat.capsule)) errors.push(`${label} capsule must stay on one line`);
        if (charCount(beat.capsule) > 28) errors.push(`${label} capsule exceeds 28 characters`);
        else if (charCount(beat.capsule) > 22) warnings.push(`${label} capsule is dense (${charCount(beat.capsule)} characters)`);
      }
      if (!beat.sourceId || typeof beat.sourceId !== "string") errors.push(`${label} is missing sourceId`);
      const fit = beat.fit || "contain";
      if (!['cover', 'contain'].includes(fit)) errors.push(`${label} fit must be cover or contain`);
      if (beat.allowCrop != null && typeof beat.allowCrop !== "boolean") errors.push(`${label} allowCrop must be boolean`);
      if (fit === "cover" && beat.allowCrop !== true) errors.push(`${label} requires allowCrop=true when fit=cover`);
      const transition = beat.transitionIn || {};
      const transitionPreset = transition.preset;
      const transitionFrames = Number(transition.durationFrames);
      if (!['cut', 'contain-settle'].includes(transitionPreset)) errors.push(`${label} transitionIn.preset must be cut or contain-settle`);
      if (!Number.isInteger(transitionFrames)) errors.push(`${label} transitionIn.durationFrames must be an integer`);
      if (transitionPreset === 'cut' && transitionFrames !== 0) errors.push(`${label} cut transition requires durationFrames=0`);
      if (transitionPreset === 'contain-settle' && (transitionFrames < 4 || transitionFrames > 10)) {
        errors.push(`${label} contain-settle requires 4–10 frames`);
      }
      if (transitionPreset === 'contain-settle' && (fit !== 'contain' || beat.allowCrop === true)) {
        errors.push(`${label} contain-settle requires fit=contain and allowCrop=false`);
      }
      if (index === 0 && (transitionPreset !== 'cut' || transitionFrames !== 0)) errors.push(`${label} first beat must use cut`);
      const focalX = Number(beat.focalPoint?.x ?? 0.5);
      const focalY = Number(beat.focalPoint?.y ?? 0.5);
      if (!Number.isFinite(focalX) || focalX < 0 || focalX > 1 || !Number.isFinite(focalY) || focalY < 0 || focalY > 1) {
        errors.push(`${label} focalPoint.x/y must be between 0 and 1`);
      }
      if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) errors.push(`${label} has invalid start/end`);
      else if (beatDuration < 1.4 || beatDuration > 5.5) errors.push(`${label} duration must be 1.4–5.5 seconds, found ${beatDuration.toFixed(3)}`);
      if (index === 0 && !nearlyEqual(start, 0, 0.03)) errors.push(`${label} must start at 0`);
      if (index > 0 && !nearlyEqual(start, Number(beats[index - 1]?.end), 0.03)) {
        errors.push(`${label} must start when the previous beat ends`);
      }
      if (!beat.asset || typeof beat.asset !== "string") {
        errors.push(`${label} is missing asset`);
        continue;
      }

      const entry = manifestEntryForBeat(visualEntries, beat, index);
      if (!entry) {
        errors.push(`${label} is missing from source-manifest.json`);
        continue;
      }
      if (!entry?.sourceId) errors.push(`${label} manifest entry is missing sourceId provenance`);
      else if (beat.sourceId && entry.sourceId !== beat.sourceId) errors.push(`${label} sourceId differs from manifest`);
      if (entry?.fit !== fit) errors.push(`${label} fit differs from manifest`);
      if (entry?.allowCrop !== (beat.allowCrop === true)) errors.push(`${label} allowCrop differs from manifest`);
      if (entry?.transitionIn?.preset !== transitionPreset || Number(entry?.transitionIn?.durationFrames) !== transitionFrames) {
        errors.push(`${label} transitionIn differs from manifest`);
      }

      try {
        const assetPath = resolveInside(projectDir, beat.asset, `${label} asset`);
        await ensureRegularFile(assetPath);
        const hash = await sha256File(assetPath);
        const expectedHash = entryHash(entry);
        if (!isHexSha256(expectedHash)) errors.push(`${label} manifest entry is missing a SHA-256`);
        else if (hash !== expectedHash) errors.push(`${label} asset SHA-256 does not match manifest`);
        const recordedPath = entryPath(entry);
        if (recordedPath && recordedPath !== beat.asset && recordedPath.replace(/^\.\//, "") !== beat.asset.replace(/^\.\//, "")) {
          errors.push(`${label} asset path differs from manifest (${recordedPath})`);
        }

        const metadata = probe(assetPath);
        const videoStreams = metadata.streams?.filter((stream) => stream.codec_type === "video") || [];
        const audioStreams = metadata.streams?.filter((stream) => stream.codec_type === "audio") || [];
        if (videoStreams.length !== 1) errors.push(`${label} asset must have one decodable visual stream`);
        const visual = videoStreams[0] || {};
        if (Math.max(Number(visual.width || 0), Number(visual.height || 0)) < 600) {
          errors.push(`${label} asset is too small (${visual.width || 0}x${visual.height || 0})`);
        }
        const kind = beat.kind || entry.kind;
        if (!['image', 'video'].includes(kind)) errors.push(`${label} kind must be image or video`);
        if (kind === 'video' && (transitionPreset !== 'cut' || transitionFrames !== 0)) {
          errors.push(`${label} video beats must use cut because the source supplies its own motion`);
        }
        if (kind === "video") {
          if (audioStreams.length > 0) errors.push(`${label} prepared source video still contains audio`);
          const rate = fraction(visual.r_frame_rate);
          if (Math.abs(rate - 30) > 0.05) errors.push(`${label} prepared source video must be 30fps, found ${rate}`);
          if (visual.codec_name !== "h264") errors.push(`${label} prepared source video must use H.264, found ${visual.codec_name || "none"}`);
          if (visual.pix_fmt !== "yuv420p") errors.push(`${label} prepared source video must use yuv420p, found ${visual.pix_fmt || "none"}`);
          const preparedDuration = Number(metadata.format?.duration || 0);
          if (!Number.isFinite(preparedDuration) || Math.abs(preparedDuration - beatDuration) > 0.08) {
            errors.push(`${label} prepared duration ${preparedDuration.toFixed(3)}s does not match beat duration ${beatDuration.toFixed(3)}s`);
          }
        } else {
          const pixelHash = decodedPixelSha256(assetPath);
          const expectedPixelHash = entry.pixelSha256 || entry.decodedPixelSha256;
          if (!isHexSha256(expectedPixelHash)) errors.push(`${label} image manifest entry is missing decoded pixel SHA-256`);
          else if (pixelHash !== expectedPixelHash) errors.push(`${label} decoded pixel SHA-256 does not match manifest`);
        }

        const trimIn = Number(beat.trimIn ?? entry.trimIn ?? 0);
        const trimOut = Number(beat.trimOut ?? entry.trimOut ?? 0);
        if (!Number.isFinite(trimIn) || trimIn < 0) errors.push(`${label} trimIn must be zero or positive`);
        if (entry.duration != null && Math.abs(Number(entry.duration) - beatDuration) > 0.03) {
          errors.push(`${label} manifest duration does not match beat duration`);
        }
        const fingerprint = [hash, kind, trimIn, trimOut, fit, beat.allowCrop === true, focalX, focalY].join("|");
        if (visualFingerprints.has(fingerprint)) {
          errors.push(`${label} duplicates ${visualFingerprints.get(fingerprint)} without a different trim or crop`);
        } else {
          visualFingerprints.set(fingerprint, label);
        }
        assetDetails.push({ id: beat.id, asset: beat.asset, sourceId: beat.sourceId, sha256: hash, kind, width: visual.width, height: visual.height });
      } catch (error) {
        errors.push(`${label} asset validation failed: ${error.message}`);
      }
    }
    if (beats.length > 0 && !nearlyEqual(Number(beats.at(-1)?.end), duration, 0.05)) {
      errors.push(`last beat must end at configured duration ${duration}`);
    }
    details.assets = assetDetails;

    const items = timingItems(timing);
    const voiceDelivery = timing.delivery || manifest.voice?.delivery || "per-beat";
    if (!["continuous", "per-beat"].includes(voiceDelivery)) errors.push(`unsupported voice delivery ${voiceDelivery}`);
    if (manifest.voice?.delivery && manifest.voice.delivery !== voiceDelivery) errors.push("timing and manifest voice delivery differ");
    if (items.length !== beats.length) errors.push(`narration timing must contain ${beats.length} items, found ${items.length}`);
    for (let index = 0; index < Math.min(items.length, beats.length); index += 1) {
      const item = items[index] || {};
      const beat = beats[index] || {};
      const timingId = item.beatId || item.id;
      if (!timingId) errors.push(`timing item ${index + 1} is missing id/beatId`);
      else if (timingId !== beat.id) errors.push(`timing item ${index + 1} belongs to ${timingId}, expected ${beat.id}`);
      const start = Number(item.start);
      const end = Number(item.end);
      const speechStart = Number(item.speechStart ?? item.start);
      const speechEnd = Number(item.speechEnd ?? item.end);
      if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) errors.push(`timing item ${index + 1} has invalid start/end`);
      if (!nearlyEqual(start, Number(beat.start), 0.05)) errors.push(`timing item ${index + 1} window start does not match beat ${beat.id}`);
      if (!nearlyEqual(end, Number(beat.end), 0.05)) errors.push(`timing item ${index + 1} window does not match beat ${beat.id}`);
      if (!Number.isFinite(speechStart) || !Number.isFinite(speechEnd) || speechEnd <= speechStart) {
        errors.push(`timing item ${index + 1} has invalid speechStart/speechEnd`);
      } else if (voiceDelivery === "continuous") {
        if (speechStart < Number(beat.start) - 0.08 || speechStart > Number(beat.start) + 0.35) {
          errors.push(`timing item ${index + 1} continuous speech is not aligned with beat ${beat.id}`);
        }
        if (speechEnd > Number(beat.end) + 0.08) {
          errors.push(`timing item ${index + 1} continuous speech crosses the next beat by more than 0.08s`);
        }
      } else if (speechStart < Number(beat.start) - 0.03 || speechStart > Number(beat.start) + 0.35) {
        errors.push(`timing item ${index + 1} speech must begin within 0.35s of beat ${beat.id}`);
      } else if (speechEnd > Number(beat.end) - 0.12) {
        errors.push(`timing item ${index + 1} narration leaves less than 0.12s in beat ${beat.id}`);
      }
      if (voiceDelivery !== "continuous" && Number.isFinite(speechEnd) && Number.isFinite(Number(beat.end)) && Number(beat.end) - speechEnd < 0.15) {
        warnings.push(`beat ${beat.id} leaves less than 0.15s after narration`);
      }
      if (!item.text) errors.push(`timing item ${index + 1} is missing text`);
      else if (beat.speech && item.text !== beat.speech) errors.push(`timing item ${index + 1} text does not match beat speech`);
      if (!item.sentencePath || !isHexSha256(item.sentenceSha256)) {
        errors.push(`timing item ${index + 1} is missing sentencePath or sentenceSha256`);
      } else {
        try {
          const sentencePath = resolveInside(projectDir, item.sentencePath, `timing item ${index + 1} sentence`);
          await ensureRegularFile(sentencePath);
          const sentenceHash = await sha256File(sentencePath);
          if (sentenceHash !== item.sentenceSha256) errors.push(`timing item ${index + 1} sentence SHA-256 mismatch`);
          const sentenceMeta = probe(sentencePath);
          const sentenceStreams = sentenceMeta.streams?.filter((stream) => stream.codec_type === "audio") || [];
          if (sentenceStreams.length !== 1) errors.push(`timing item ${index + 1} sentence must contain one audio stream`);
          const sentenceDuration = Number(sentenceMeta.format?.duration || 0);
          if (Math.abs(sentenceDuration - (speechEnd - speechStart)) > 0.08) {
            errors.push(`timing item ${index + 1} sentence duration does not match speech timing`);
          }
          const sentenceEnergy = audioEnergy(sentencePath);
          if (!Number.isFinite(sentenceEnergy.rmsDb) || sentenceEnergy.rmsDb < -55) {
            errors.push(`timing item ${index + 1} sentence audio is silent or trivial`);
          }
        } catch (error) {
          errors.push(`timing item ${index + 1} sentence validation failed: ${error.message}`);
        }
      }
    }
    if (voiceDelivery === "continuous") {
      try {
        if (timing.segmentation !== "edge-word-boundary") {
          errors.push(`continuous narration segmentation must be edge-word-boundary, found ${timing.segmentation || "missing"}`);
        }
        const voicePreset = manifest.voice?.preset;
        if (voicePreset) {
          const expectedVoice = VOICE_PRESETS[voicePreset];
          if (!expectedVoice) errors.push(`unknown voice preset ${voicePreset}`);
          else {
            if (manifest.voice?.name !== expectedVoice.name) errors.push(`voice preset ${voicePreset} resolved to the wrong voice`);
            if (manifest.voice?.rate !== expectedVoice.rate) errors.push(`voice preset ${voicePreset} resolved to the wrong rate`);
            if (manifest.voice?.pitch !== expectedVoice.pitch) errors.push(`voice preset ${voicePreset} resolved to the wrong pitch`);
          }
        }
        const boundariesPath = resolveInside(projectDir, timing.wordBoundariesPath, "continuous narration word boundaries");
        await ensureRegularFile(boundariesPath);
        const boundariesHash = await sha256File(boundariesPath);
        if (!isHexSha256(timing.wordBoundariesSha256) || timing.wordBoundariesSha256 !== boundariesHash) {
          errors.push("continuous narration word-boundary SHA-256 does not match timing metadata");
        }
        if (manifest.voice?.wordBoundariesPath !== timing.wordBoundariesPath || manifest.voice?.wordBoundariesSha256 !== boundariesHash) {
          errors.push("continuous narration word-boundary path/hash does not match source manifest");
        }
        const boundaryPayload = JSON.parse(await readFile(boundariesPath, "utf8"));
        const expectedTextSha256 = createHash("sha256").update(continuousScript(beats.map((beat) => beat.speech))).digest("hex");
        if (boundaryPayload?.textSha256 !== expectedTextSha256) {
          errors.push("continuous narration text hash does not match the requested script");
        }
        const alignedWords = alignWordBoundaries(beats, boundaryPayload);
        for (let index = 0; index < Math.min(alignedWords.length, items.length); index += 1) {
          if (!nearlyEqual(alignedWords[index].speechStart, Number(items[index].speechStart), 0.05)) {
            errors.push(`word-boundary start does not match timing item ${index + 1}`);
          }
          if (!nearlyEqual(alignedWords[index].speechEnd, Number(items[index].speechEnd), 0.05)) {
            errors.push(`word-boundary end does not match timing item ${index + 1}`);
          }
        }
        const transcriptPath = resolveInside(projectDir, timing.transcriptPath, "continuous narration transcript");
        await ensureRegularFile(transcriptPath);
        const transcriptHash = await sha256File(transcriptPath);
        if (!isHexSha256(timing.transcriptSha256) || timing.transcriptSha256 !== transcriptHash) {
          errors.push("continuous narration transcript SHA-256 does not match timing metadata");
        }
        if (manifest.voice?.transcriptPath !== timing.transcriptPath || manifest.voice?.transcriptSha256 !== transcriptHash) {
          errors.push("continuous narration transcript path/hash does not match source manifest");
        }
        const cues = parseSrt(await readFile(transcriptPath, "utf8"));
        if (cues.length < 1) errors.push("continuous transcript must contain at least one cue");
        const cueText = cues.map((cue) => normalizeSpeechText(cue.text)).join("");
        const beatText = beats.map((beat) => normalizeSpeechText(beat.speech)).join("");
        if (cueText !== beatText) errors.push("continuous transcript does not cover the complete beat script in order");
        for (let index = 1; index < items.length; index += 1) {
          if (Number(items[index].speechStart) - Number(items[index - 1].speechEnd) >= 0.65) {
            errors.push(`continuous narration has a gap over 0.65s before timing item ${index + 1}`);
          }
        }
        const narrationPath = resolveInside(projectDir, AUDIO_PATHS.narration, "continuous narration stem");
        const firstSpeechStart = Number(items[0]?.speechStart);
        const lastSpeechEnd = Number(items.at(-1)?.speechEnd);
        for (const silence of detectSilences(narrationPath, 0.65)) {
          const overlap = Math.min(silence.end, lastSpeechEnd - 0.05) - Math.max(silence.start, firstSpeechStart + 0.05);
          if (overlap >= 0.65) errors.push(`continuous narration contains an interior silence of ${overlap.toFixed(3)}s`);
        }
        const rawPath = resolveInside(projectDir, manifest.voice?.rawNarrationPath, "raw continuous narration");
        await ensureRegularFile(rawPath);
        const rawHash = await sha256File(rawPath);
        if (!isHexSha256(manifest.voice?.rawNarrationSha256) || manifest.voice.rawNarrationSha256 !== rawHash) {
          errors.push("raw continuous narration SHA-256 does not match source manifest");
        }
        const rawDuration = decodedAudioDuration(rawPath);
        const stemDuration = Number(probe(narrationPath).format?.duration || 0);
        const tailHold = Number(timing.tailHold ?? manifest.voice?.tailHold);
        if (!Number.isFinite(tailHold) || tailHold < 0.3 || tailHold > 0.8) {
          errors.push("continuous narration tailHold must be 0.3–0.8 seconds");
        } else if (stemDuration + 0.08 < lastSpeechEnd + tailHold) {
          errors.push("continuous narration stem truncates the final spoken word or configured tail hold");
        }
        if (stemDuration + 0.08 < Math.min(rawDuration, Number(timing.duration))) {
          errors.push("continuous narration stem is shorter than the intended decoded narration window");
        }
      } catch (error) {
        errors.push(`continuous narration validation failed: ${error.message}`);
      }
    }
    if (!Number.isFinite(Number(timing.duration))) errors.push("narration timing is missing duration");
    else if (!nearlyEqual(Number(timing.duration), duration, 0.15)) {
      errors.push(`narration timing duration ${timing.duration} does not match config duration ${duration}`);
    }
    const actualTimingHash = await sha256File(timingPath);
    const recordedTimingHash = timingHashFromManifest(manifest);
    if (!recordedTimingHash) errors.push("source manifest is missing narration-timing.json SHA-256");
    else if (recordedTimingHash !== actualTimingHash) errors.push("narration-timing.json SHA-256 does not match source manifest");
    details.timing = { items: items.length, sha256: actualTimingHash };

    const music = config.music || manifest.music || {};
    if (!music.title || !music.source || !music.license) errors.push("music title, source, and license are required");
    if (music.instrumentalVerified !== true) errors.push("music.instrumentalVerified must be true");

    const audioDetails = {};
    for (const [name, relativePath] of Object.entries(AUDIO_PATHS)) {
      try {
        const filePath = resolveInside(projectDir, relativePath, name);
        await ensureRegularFile(filePath);
        const metadata = probe(filePath);
        const streams = metadata.streams?.filter((stream) => stream.codec_type === "audio") || [];
        if (streams.length !== 1) errors.push(`${relativePath} must contain exactly one audio stream`);
        const stemDuration = Number(metadata.format?.duration || 0);
        if (!Number.isFinite(stemDuration) || Math.abs(stemDuration - duration) > 0.25) {
          errors.push(`${relativePath} duration ${stemDuration.toFixed(3)}s does not match ${duration}s`);
        }
        const energy = audioEnergy(filePath);
        if (!Number.isFinite(energy.rmsDb) || energy.rmsDb < -60 || !Number.isFinite(energy.maxDb) || energy.maxDb < -45) {
          errors.push(`${relativePath} is silent or has trivial energy`);
        }
        const hash = await sha256File(filePath);
        const recordedHashes = {
          narration: manifest.voice?.narrationStemSha256,
          bgm: manifest.music?.bgmStemSha256,
          bgmDucked: manifest.music?.duckedStemSha256,
          mix: manifest.mix?.sha256,
        };
        const recordedHash = recordedHashes[name];
        if (!isHexSha256(recordedHash)) errors.push(`${relativePath} SHA-256 is missing from source manifest`);
        else if (recordedHash !== hash) errors.push(`${relativePath} SHA-256 does not match source manifest`);
        audioDetails[name] = { path: relativePath, duration: stemDuration, codec: streams[0]?.codec_name, ...energy, sha256: hash };
      } catch (error) {
        errors.push(`${relativePath} validation failed: ${error.message}`);
      }
    }
    details.audio = audioDetails;
    if (audioDetails.bgm && audioDetails.bgmDucked) {
      const duckAmount = audioDetails.bgm.rmsDb - audioDetails.bgmDucked.rmsDb;
      if (!Number.isFinite(duckAmount) || duckAmount < 0.5) errors.push("ducked BGM does not show measurable narration-driven attenuation");
      details.audioDuckingDb = duckAmount;
    }
    try {
      const narrationPath = resolveInside(projectDir, AUDIO_PATHS.narration, "narration stem");
      for (let index = 0; index < Math.min(items.length, beats.length); index += 1) {
        const item = items[index];
        const speechStart = Number(item.speechStart);
        const speechEnd = Number(item.speechEnd);
        if (!Number.isFinite(speechStart) || !Number.isFinite(speechEnd) || speechEnd <= speechStart) continue;
        const windowEnergy = audioEnergy(narrationPath, speechStart, speechEnd - speechStart);
        if (!Number.isFinite(windowEnergy.rmsDb) || windowEnergy.rmsDb < -55) {
          errors.push(`narration stem is silent or trivial during timing item ${index + 1}`);
        }
      }
    } catch (error) {
      errors.push(`per-beat narration energy validation failed: ${error.message}`);
    }

    try {
      await access(path.join(projectDir, "index.html"));
      const html = await readFile(path.join(projectDir, "index.html"), "utf8");
      if ((html.match(/<audio\b/gi) || []).length !== 1) errors.push("composition must contain exactly one mixed-audio element");
      if (!html.includes("assets/audio/mix.m4a")) errors.push("composition audio must use assets/audio/mix.m4a");
      if (/<video\b[^>]*data-volume\s*=\s*["'](?!0)/i.test(html)) errors.push("source video audio must not be enabled");
      if (!/\.muted\s*=\s*true|muted\s*=\s*["']?muted|<video\b[^>]*\bmuted\b/i.test(html)) {
        errors.push("composition does not explicitly mute source videos");
      }
    } catch (error) {
      errors.push(`index.html validation failed: ${error.message}`);
    }

    details.manifestSha256 = await sha256File(manifestPath);
  }

  const report = { ok: errors.length === 0, errors, warnings, details };
  await mkdir(path.join(projectDir, "qa"), { recursive: true });
  await writeFile(path.join(projectDir, "qa", "project-validation.json"), `${JSON.stringify(report, null, 2)}\n`);
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  if (!report.ok) process.exitCode = 1;
}

main().catch(async (error) => {
  process.stderr.write(`${error.stack || error.message}\n`);
  process.exitCode = 1;
});
