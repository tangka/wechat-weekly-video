#!/usr/bin/env node

import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { access, copyFile, mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const skillDir = path.dirname(scriptDir);
const templateDir = path.join(skillDir, "assets", "project-template");
const EXTERNAL_SILENCE_TRIM = "silenceremove=start_periods=1:start_duration=0.02:start_threshold=-48dB,areverse,silenceremove=start_periods=1:start_duration=0.08:start_threshold=-48dB,areverse";
const VOICE_PRESETS = Object.freeze({
  "mandarin-sunshine-male": { name: "zh-CN-YunxiNeural", rate: "-3%", pitch: "+0Hz" },
  "mandarin-lively-female": { name: "zh-CN-XiaoyiNeural", rate: "-3%", pitch: "+0Hz" },
  "liaoning-humorous-female": { name: "zh-CN-liaoning-XiaobeiNeural", rate: "-3%", pitch: "+0Hz" },
  "shaanxi-bright-female": { name: "zh-CN-shaanxi-XiaoniNeural", rate: "-3%", pitch: "+0Hz" },
});

function usage() {
  return "Usage: node create-project.mjs --story /absolute/story.json --out /absolute/project-dir\n";
}

function parseArgs(argv) {
  const result = {};
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === "--help" || token === "-h") return { help: true };
    if (!token.startsWith("--")) throw new Error(`Unexpected argument: ${token}`);
    const value = argv[index + 1];
    if (!value || value.startsWith("--")) throw new Error(`Missing value for ${token}`);
    result[token.slice(2)] = value;
    index += 1;
  }
  return result;
}

function run(command, args, label, options = {}) {
  const result = spawnSync(command, args, {
    encoding: options.binary ? null : "utf8",
    maxBuffer: options.maxBuffer || 128 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (result.status !== 0) {
    throw new Error(`${label} failed:\n${String(result.stderr || result.stdout || "unknown error")}`);
  }
  return result.stdout;
}

function runWithRetries(command, args, label, attempts = 3) {
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return run(command, args, label);
    } catch (error) {
      lastError = error;
    }
  }
  throw new Error(`${label} failed after ${attempts} attempts:\n${lastError?.message || "unknown error"}`);
}

function round(value) {
  return Number(Number(value).toFixed(3));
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
  if (!match) throw new Error(`Invalid SRT timestamp: ${value}`);
  return round(Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]) + Number(match[4]) / 1000);
}

function parseSrt(body) {
  return String(body || "")
    .trim()
    .split(/\r?\n\s*\r?\n/)
    .filter(Boolean)
    .map((block, index) => {
      const lines = block.split(/\r?\n/);
      const timingLine = lines.find((line) => line.includes(" --> "));
      if (!timingLine) throw new Error(`SRT cue ${index + 1} is missing timing`);
      const [start, end] = timingLine.split(" --> ").map((item) => item.trim());
      const timingIndex = lines.indexOf(timingLine);
      return {
        index: index + 1,
        start: parseSrtTimestamp(start),
        end: parseSrtTimestamp(end),
        text: lines.slice(timingIndex + 1).join(" ").trim(),
      };
    });
}

function detectSilences(filePath, minimum = 0.35) {
  const result = spawnSync(
    "ffmpeg",
    ["-hide_banner", "-i", filePath, "-af", `silencedetect=noise=-48dB:d=${minimum}`, "-f", "null", "-"],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 16 * 1024 * 1024 },
  );
  if (result.status !== 0) throw new Error(result.stderr || `silencedetect failed for ${filePath}`);
  const log = `${result.stdout || ""}${result.stderr || ""}`;
  const starts = [...log.matchAll(/silence_start:\s*(\d+(?:\.\d+)?)/g)].map((match) => Number(match[1]));
  const ends = [...log.matchAll(/silence_end:\s*(\d+(?:\.\d+)?)/g)].map((match) => Number(match[1]));
  return starts.map((start, index) => ({ start: round(start), end: round(ends[index] ?? Number.POSITIVE_INFINITY) }));
}

function deriveContinuousTiming(beats, wordBoundaries, silences, totalDuration) {
  const words = wordBoundaries
    .map((item) => ({
      text: String(item?.text || ""),
      normalized: normalizeSpeechText(item?.text),
      start: Number(item?.offsetSeconds),
      end: round(Number(item?.offsetSeconds) + Number(item?.durationSeconds)),
    }))
    .filter((item) => item.normalized);
  if (words.length < beats.length || words.some((item) => !(item.end > item.start))) {
    throw new Error("continuous narration word-boundary metadata is incomplete or invalid");
  }

  const expectedText = beats.map((beat) => normalizeSpeechText(beat.speech)).join("");
  const boundaryText = words.map((word) => word.normalized).join("");
  if (boundaryText !== expectedText) {
    throw new Error("continuous narration word boundaries do not cover the complete beat script in order");
  }

  const segments = [];
  let wordCursor = 0;
  for (const beat of beats) {
    const target = normalizeSpeechText(beat.speech);
    const firstWord = wordCursor;
    let consumed = "";
    while (wordCursor < words.length && consumed.length < target.length) {
      consumed += words[wordCursor].normalized;
      if (!target.startsWith(consumed)) {
        throw new Error(`continuous narration word boundary crosses beat ${beat.id}`);
      }
      wordCursor += 1;
    }
    if (consumed !== target || wordCursor === firstWord) {
      throw new Error(`continuous narration could not align all words for beat ${beat.id}`);
    }
    segments.push({
      beat,
      speechStart: words[firstWord].start,
      speechEnd: words[wordCursor - 1].end,
    });
  }
  if (wordCursor !== words.length) throw new Error("continuous narration has unassigned word boundaries");

  const firstSpeechStart = segments[0].speechStart;
  const lastSpeechEnd = segments.at(-1).speechEnd;
  for (const silence of silences) {
    const overlap = Math.min(silence.end, lastSpeechEnd - 0.05) - Math.max(silence.start, firstSpeechStart + 0.05);
    if (overlap >= 0.65) throw new Error(`continuous narration contains an interior silence of ${round(overlap)} seconds`);
  }

  const windows = [0];
  for (let index = 1; index < segments.length; index += 1) {
    const gap = round(segments[index].speechStart - segments[index - 1].speechEnd);
    if (gap >= 0.65) throw new Error(`continuous narration has a gap of ${gap}s before beat ${beats[index].id}`);
    if (gap < -0.16) throw new Error(`continuous narration word timing overlaps across beat ${beats[index].id}`);
    windows.push(round((segments[index - 1].speechEnd + segments[index].speechStart) / 2));
  }
  windows.push(totalDuration);

  return segments.map((segment, index) => {
    const start = windows[index];
    const end = windows[index + 1];
    const duration = round(end - start);
    if (duration < 1.4 || duration > 5.5) {
      throw new Error(`continuous narration gives beat ${segment.beat.id} ${duration}s; rewrite that sentence to fit 1.4–5.5 seconds`);
    }
    return {
      id: segment.beat.id,
      text: segment.beat.speech,
      start,
      end,
      speechStart: segment.speechStart,
      speechEnd: segment.speechEnd,
      segmentIndex: index + 1,
    };
  });
}

function formatSrtTimestamp(seconds) {
  const milliseconds = Math.max(0, Math.round(Number(seconds) * 1000));
  const hours = Math.floor(milliseconds / 3_600_000);
  const minutes = Math.floor((milliseconds % 3_600_000) / 60_000);
  const secs = Math.floor((milliseconds % 60_000) / 1000);
  const millis = milliseconds % 1000;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(secs).padStart(2, "0")},${String(millis).padStart(3, "0")}`;
}

function buildContinuousSrt(timing) {
  return `${timing.map((item, index) => [
    index + 1,
    `${formatSrtTimestamp(item.speechStart)} --> ${formatSrtTimestamp(item.speechEnd)}`,
    item.text,
  ].join("\n")).join("\n\n")}\n`;
}

async function sha256(filePath) {
  const body = await readFile(filePath);
  return createHash("sha256").update(body).digest("hex");
}

function decodedPixelSha256(filePath) {
  const raw = run(
    "ffmpeg",
    ["-hide_banner", "-loglevel", "error", "-i", filePath, "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgba", "pipe:1"],
    `pixel decode for ${filePath}`,
    { binary: true },
  );
  return createHash("sha256").update(raw).digest("hex");
}

function probe(filePath) {
  return JSON.parse(
    run(
      "ffprobe",
      [
        "-v", "error",
        "-show_entries", "format=duration:stream=codec_type,codec_name,width,height,r_frame_rate,sample_rate,channels",
        "-of", "json",
        filePath,
      ],
      `ffprobe for ${filePath}`,
    ),
  );
}

async function ensureFile(filePath, label) {
  const info = await stat(filePath);
  if (!info.isFile()) throw new Error(`${label} is not a regular file: ${filePath}`);
}

async function ensureEmptyTarget(targetDir) {
  try {
    await access(targetDir);
    const entries = await readdir(targetDir);
    if (entries.length > 0) throw new Error(`Output directory is not empty: ${targetDir}`);
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
}

function dimensionsFor(aspect) {
  if (aspect === "3:4") return { width: 1080, height: 1440 };
  if (aspect === "9:16") return { width: 1080, height: 1920 };
  throw new Error(`Unsupported aspect ${aspect}; use 3:4 or 9:16.`);
}

function resolveInput(value, storyDir) {
  if (!value) return "";
  return path.isAbsolute(value) ? value : path.resolve(storyDir, value);
}

const TRANSITION_PRESETS = new Set(["cut", "contain-settle"]);

function validateTransitionDeclaration(value, label) {
  if (value == null) return;
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${label} must be an object`);
  }
  const preset = value.preset || "cut";
  if (!TRANSITION_PRESETS.has(preset)) throw new Error(`${label}.preset must be cut or contain-settle`);
  if (value.durationFrames != null && !Number.isInteger(Number(value.durationFrames))) {
    throw new Error(`${label}.durationFrames must be an integer`);
  }
}

function normalizeTransition(value, { index, isVideo, fit, allowCrop, label }) {
  const declared = value != null;
  const preset = value?.preset || (index > 0 && !isVideo ? "contain-settle" : "cut");
  const durationFrames = preset === "contain-settle" ? Number(value?.durationFrames ?? 8) : Number(value?.durationFrames ?? 0);
  if (!TRANSITION_PRESETS.has(preset)) throw new Error(`${label}.preset must be cut or contain-settle`);
  if (!Number.isInteger(durationFrames)) throw new Error(`${label}.durationFrames must be an integer`);
  if (preset === "cut" && durationFrames !== 0) throw new Error(`${label} cut requires durationFrames=0`);
  if (preset === "contain-settle" && (durationFrames < 4 || durationFrames > 10)) {
    throw new Error(`${label} contain-settle requires durationFrames between 4 and 10`);
  }
  if (index === 0 || isVideo) return { preset: "cut", durationFrames: 0, declared };
  if (preset === "contain-settle" && (fit !== "contain" || allowCrop)) {
    throw new Error(`${label} contain-settle requires fit=contain and allowCrop=false`);
  }
  return { preset, durationFrames, declared };
}

function availableMacVoice(requested) {
  const list = String(run("say", ["-v", "?"], "voice discovery"));
  const lines = list.split(/\r?\n/).filter(Boolean);
  if (requested && lines.some((line) => line.startsWith(`${requested} `))) return requested;
  throw new Error(`Requested macOS TTS voice is unavailable: ${requested || "(missing)"}`);
}

function availableEdgeVoice(requested) {
  const list = String(run("uvx", ["edge-tts", "--list-voices"], "Edge TTS voice discovery"));
  if (!list.split(/\r?\n/).some((line) => line.trim().startsWith(`${requested} `))) {
    throw new Error(`Requested Edge TTS voice is unavailable: ${requested}`);
  }
  return requested;
}

function synthesizeSentence({ text, provider, voice, rate, pitch, outputRaw, outputWav, voiceFile }) {
  if (voiceFile) {
    run(
      "ffmpeg",
      [
        "-hide_banner", "-loglevel", "error", "-y", "-i", voiceFile,
        "-vn", "-af",
        `${EXTERNAL_SILENCE_TRIM},apad=pad_dur=0.06,loudnorm=I=-19:LRA=5:TP=-2`,
        "-ar", "48000", "-ac", "2", "-c:a", "pcm_s16le", outputWav,
      ],
      `voice normalization for ${path.basename(outputWav)}`,
    );
  } else if (provider === "edge-tts") {
    runWithRetries(
      "uvx",
      [
        "edge-tts",
        "--voice", voice,
        `--rate=${rate}`,
        `--pitch=${pitch}`,
        "--text", text,
        "--write-media", outputRaw,
      ],
      `Edge TTS for ${path.basename(outputWav)}`,
      4,
    );
    run(
      "ffmpeg",
      [
        "-hide_banner", "-loglevel", "error", "-y", "-i", outputRaw,
        "-af",
        `${EXTERNAL_SILENCE_TRIM},apad=pad_dur=0.06,loudnorm=I=-19:LRA=5:TP=-2`,
        "-ar", "48000", "-ac", "2", "-c:a", "pcm_s16le", outputWav,
      ],
      `Edge TTS conversion for ${path.basename(outputWav)}`,
    );
  } else {
    run("say", ["-v", voice, "-r", String(rate), "-o", outputRaw, text], `macOS TTS for ${path.basename(outputWav)}`);
    run(
      "ffmpeg",
      [
        "-hide_banner", "-loglevel", "error", "-y", "-i", outputRaw,
        "-af",
        `${EXTERNAL_SILENCE_TRIM},apad=pad_dur=0.06,loudnorm=I=-19:LRA=5:TP=-2`,
        "-ar", "48000", "-ac", "2", "-c:a", "pcm_s16le", outputWav,
      ],
      `TTS conversion for ${path.basename(outputWav)}`,
    );
  }
  return Number(probe(outputWav).format?.duration || 0);
}

function synthesizeContinuousEdge({ texts, voice, rate, pitch, outputRaw, outputBoundaries }) {
  const helper = path.join(scriptDir, "synthesize-edge-word-boundaries.py");
  runWithRetries(
    "uv",
    [
      "run", "--with", "edge-tts", "python", helper,
      "--text", continuousScript(texts),
      "--voice", voice,
      `--rate=${rate}`,
      `--pitch=${pitch}`,
      "--media", outputRaw,
      "--boundaries", outputBoundaries,
    ],
    "continuous Edge TTS narration",
    4,
  );
}

function buildContinuousNarration(input, duration, output) {
  run(
    "ffmpeg",
    [
      "-hide_banner", "-loglevel", "error", "-y", "-i", input,
      "-vn", "-af", `loudnorm=I=-19:LRA=5:TP=-2,apad,atrim=0:${duration}`,
      "-ar", "48000", "-ac", "2", "-c:a", "pcm_s16le", output,
    ],
    "continuous narration normalization",
  );
}

function buildNarration(sentenceFiles, starts, duration, output) {
  const args = ["-hide_banner", "-loglevel", "error", "-y"];
  for (const file of sentenceFiles) args.push("-i", file);
  const filters = sentenceFiles.map((_, index) => `[${index}:a]adelay=${Math.round(starts[index] * 1000)}:all=1[a${index}]`);
  const inputs = sentenceFiles.map((_, index) => `[a${index}]`).join("");
  filters.push(`${inputs}amix=inputs=${sentenceFiles.length}:normalize=0,apad,atrim=0:${duration},loudnorm=I=-18:LRA=5:TP=-2[n]`);
  args.push("-filter_complex", filters.join(";"), "-map", "[n]", "-ar", "48000", "-ac", "2", "-c:a", "pcm_s16le", output);
  run("ffmpeg", args, "narration stem assembly");
}

function buildBgm(input, duration, output) {
  const fadeOutStart = Math.max(0, duration - 0.55).toFixed(3);
  run(
    "ffmpeg",
    [
      "-hide_banner", "-loglevel", "error", "-y", "-stream_loop", "-1", "-i", input,
      "-vn", "-t", String(duration), "-af",
      `aformat=sample_rates=48000:channel_layouts=stereo,volume=-22dB,afade=t=in:st=0:d=0.35,afade=t=out:st=${fadeOutStart}:d=0.5`,
      "-ar", "48000", "-ac", "2", "-c:a", "pcm_s16le", output,
    ],
    "BGM stem preparation",
  );
}

function duckAndMix(narration, bgm, ducked, mixed, duration) {
  run(
    "ffmpeg",
    [
      "-hide_banner", "-loglevel", "error", "-y", "-i", bgm, "-i", narration,
      "-filter_complex", `[0:a][1:a]sidechaincompress=threshold=0.012:ratio=10:attack=20:release=280:makeup=1,atrim=0:${duration}[d]`,
      "-map", "[d]", "-ar", "48000", "-ac", "2", "-c:a", "pcm_s16le", ducked,
    ],
    "BGM sidechain ducking",
  );
  run(
    "ffmpeg",
    [
      "-hide_banner", "-loglevel", "error", "-y", "-i", narration, "-i", ducked,
      "-filter_complex", `[0:a][1:a]amix=inputs=2:normalize=0,atrim=0:${duration},loudnorm=I=-15:LRA=5:TP=-1.5[m]`,
      "-map", "[m]", "-ar", "48000", "-ac", "2", "-c:a", "aac", "-b:a", "192k", mixed,
    ],
    "narration and BGM mix",
  );
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    process.stdout.write(usage());
    return;
  }
  if (!args.story || !args.out) throw new Error(usage());

  const storyPath = path.resolve(args.story);
  const storyDir = path.dirname(storyPath);
  const targetDir = path.resolve(args.out);
  await ensureFile(storyPath, "story");
  await ensureEmptyTarget(targetDir);
  const story = JSON.parse(await readFile(storyPath, "utf8"));

  if (story.schemaVersion !== 1) throw new Error("story.schemaVersion must be 1");
  const aspect = story.aspect || "3:4";
  const dimensions = dimensionsFor(aspect);
  const headlineRuns = story.headline?.runs || [];
  const deck = story.deck || [];
  const beats = story.beats || [];
  const voiceMode = story.voice?.mode || "tts";
  if (!["tts", "files"].includes(voiceMode)) throw new Error("voice.mode must be tts or files");
  const voiceProvider = voiceMode === "tts" ? (story.voice?.provider || "edge-tts") : "files";
  if (voiceMode === "tts" && !["edge-tts", "macos-say"].includes(voiceProvider)) {
    throw new Error("voice.provider must be edge-tts or macos-say");
  }
  const voiceDelivery = story.voice?.delivery || (voiceMode === "tts" && voiceProvider === "edge-tts" ? "continuous" : "per-beat");
  if (!["continuous", "per-beat"].includes(voiceDelivery)) throw new Error("voice.delivery must be continuous or per-beat");
  if (voiceDelivery === "continuous" && (voiceMode !== "tts" || voiceProvider !== "edge-tts")) {
    throw new Error("continuous voice delivery requires voice.mode=tts and voice.provider=edge-tts");
  }
  validateTransitionDeclaration(story.transition, "story.transition");
  if (headlineRuns.length < 1 || headlineRuns.length > 3) throw new Error("headline.runs must contain 1–3 items");
  if (headlineRuns.filter((item) => item.accent).length > 1) throw new Error("headline may contain at most one accent run");
  if (charCount(headlineRuns.map((item) => item.text).join("")) > 25) throw new Error("combined headline exceeds 25 characters");
  if (deck.length < 1 || deck.length > 2 || deck.some((line) => charCount(line) > 32)) throw new Error("deck must contain 1–2 lines of at most 32 characters");
  if (beats.length < 8 || beats.length > 14) throw new Error("beats must contain 8–14 items");
  if (new Set(beats.map((beat) => beat.id)).size !== beats.length) throw new Error("beat ids must be unique");
  beats.forEach((beat, index) => {
    if (!beat.id || !beat.asset || !beat.sourceId || !beat.speech || !beat.capsule) throw new Error(`beat ${index + 1} is missing id/asset/sourceId/speech/capsule`);
    if (voiceDelivery === "per-beat" && (!Number.isFinite(Number(beat.duration)) || Number(beat.duration) < 1.4 || Number(beat.duration) > 5.5)) {
      throw new Error(`beat ${beat.id} duration must be 1.4–5.5 seconds`);
    }
    if (voiceDelivery === "continuous" && !/[。！？!?…]$/.test(String(beat.speech).trim())) {
      throw new Error(`beat ${beat.id} speech must be one complete sentence ending with punctuation in continuous mode`);
    }
    if (charCount(beat.capsule) > 24) throw new Error(`beat ${beat.id} capsule exceeds 24 characters`);
    if (beat.fit && !["cover", "contain"].includes(beat.fit)) throw new Error(`beat ${beat.id} fit must be cover or contain`);
    if (beat.allowCrop != null && typeof beat.allowCrop !== "boolean") throw new Error(`beat ${beat.id} allowCrop must be boolean`);
    if (beat.fit === "cover" && beat.allowCrop !== true) throw new Error(`beat ${beat.id} requires allowCrop=true when fit=cover`);
    validateTransitionDeclaration(beat.transitionIn, `beat ${beat.id}.transitionIn`);
  });
  let totalDuration = round(beats.reduce((sum, beat) => sum + Number(beat.duration || 0), 0));
  if (voiceDelivery === "per-beat" && (totalDuration < 24 || totalDuration > 40)) {
    throw new Error(`total duration must be 24–40 seconds; found ${totalDuration}`);
  }

  const music = story.music || {};
  const musicInput = resolveInput(music.file, storyDir);
  if (!musicInput || !music.title || !music.source || !music.license || music.instrumentalVerified !== true) {
    throw new Error("music file/title/source/license and instrumentalVerified=true are required");
  }
  await ensureFile(musicInput, "music");

  let voiceName = "supplied-files";
  let voiceRate = null;
  let voicePitch = null;
  let voicePreset = null;
  let voiceSelectionMode = null;
  if (voiceMode === "tts" && voiceProvider === "edge-tts") {
    voicePreset = story.voice?.preset || null;
    const selectedPreset = voicePreset ? VOICE_PRESETS[voicePreset] : null;
    if (voicePreset && !selectedPreset) {
      throw new Error(`voice.preset must be one of: ${Object.keys(VOICE_PRESETS).join(", ")}`);
    }
    if (selectedPreset && (story.voice?.name || story.voice?.rate || story.voice?.pitch)) {
      throw new Error("voice.preset cannot be combined with voice.name, voice.rate, or voice.pitch");
    }
    const fallbackPreset = VOICE_PRESETS["mandarin-sunshine-male"];
    voiceName = availableEdgeVoice(story.voice?.name || selectedPreset?.name || fallbackPreset.name);
    voiceRate = String(story.voice?.rate || selectedPreset?.rate || fallbackPreset.rate);
    voicePitch = String(story.voice?.pitch || selectedPreset?.pitch || fallbackPreset.pitch);
    voiceSelectionMode = String(story.voice?.selectionMode || (voicePreset ? "skill-selected" : story.voice?.name ? "explicit-name" : "legacy-default"));
    if (!/^[+-]\d{1,3}%$/.test(voiceRate)) throw new Error("Edge TTS voice.rate must look like +20% or -10%");
    if (!/^[+-]\d{1,3}Hz$/.test(voicePitch)) throw new Error("Edge TTS voice.pitch must look like -4Hz or +2Hz");
  } else if (voiceMode === "tts") {
    voiceName = availableMacVoice(story.voice?.name);
    voiceRate = Number(story.voice?.rate || 250);
    if (!Number.isFinite(voiceRate) || voiceRate < 150 || voiceRate > 360) throw new Error("macOS TTS voice.rate must be 150–360");
  }

  const assetsDir = path.join(targetDir, "assets");
  const mediaDir = path.join(assetsDir, "media");
  const audioDir = path.join(assetsDir, "audio");
  const sentenceDir = path.join(audioDir, "sentences");
  const vendorDir = path.join(assetsDir, "vendor");
  const qaDir = path.join(targetDir, "qa");
  const projectScripts = path.join(targetDir, "scripts");
  await Promise.all([
    mkdir(mediaDir, { recursive: true }),
    mkdir(sentenceDir, { recursive: true }),
    mkdir(vendorDir, { recursive: true }),
    mkdir(qaDir, { recursive: true }),
    mkdir(projectScripts, { recursive: true }),
    mkdir(path.join(targetDir, "renders"), { recursive: true }),
    mkdir(path.join(targetDir, "output"), { recursive: true }),
  ]);

  let continuousRaw = null;
  let continuousSubtitles = null;
  let continuousBoundaries = null;
  let continuousTailHold = null;
  let continuousTiming = null;
  if (voiceDelivery === "continuous") {
    continuousRaw = path.join(audioDir, "narration.mp3");
    continuousSubtitles = path.join(audioDir, "narration.srt");
    continuousBoundaries = path.join(audioDir, "narration-word-boundaries.json");
    synthesizeContinuousEdge({
      texts: beats.map((beat) => beat.speech),
      voice: voiceName,
      rate: voiceRate,
      pitch: voicePitch,
      outputRaw: continuousRaw,
      outputBoundaries: continuousBoundaries,
    });
    const boundaryPayload = JSON.parse(await readFile(continuousBoundaries, "utf8"));
    const wordBoundaries = Array.isArray(boundaryPayload?.boundaries) ? boundaryPayload.boundaries : [];
    const expectedTextSha256 = createHash("sha256").update(continuousScript(beats.map((beat) => beat.speech))).digest("hex");
    if (boundaryPayload?.textSha256 !== expectedTextSha256) {
      throw new Error("continuous narration text hash does not match the requested script");
    }
    const rawDuration = Number(probe(continuousRaw).format?.duration || 0);
    const silences = detectSilences(continuousRaw, 0.65);
    continuousTailHold = Number(story.voice?.tailHold ?? 0.6);
    const maxDuration = Number(story.voice?.maxDuration ?? 40);
    if (!Number.isFinite(continuousTailHold) || continuousTailHold < 0.3 || continuousTailHold > 0.8) {
      throw new Error("voice.tailHold must be 0.3–0.8 seconds in continuous mode");
    }
    if (!Number.isFinite(maxDuration) || maxDuration < 24 || maxDuration > 40) {
      throw new Error("voice.maxDuration must be 24–40 seconds in continuous mode");
    }
    const lastBoundary = wordBoundaries.at(-1);
    const lastSpeechEnd = Number(lastBoundary?.offsetSeconds) + Number(lastBoundary?.durationSeconds);
    if (!Number.isFinite(lastSpeechEnd) || lastSpeechEnd <= 0 || lastSpeechEnd > rawDuration + 0.08) {
      throw new Error("continuous narration has an invalid final word boundary");
    }
    totalDuration = round(Math.max(24, Math.ceil((lastSpeechEnd + continuousTailHold) * 30) / 30));
    if (totalDuration > maxDuration || totalDuration > 40) {
      throw new Error(`continuous narration requires ${totalDuration}s, above the ${maxDuration}s maximum; shorten the script or adjust TTS rate`);
    }
    continuousTiming = deriveContinuousTiming(beats, wordBoundaries, silences, totalDuration);
    await writeFile(continuousSubtitles, buildContinuousSrt(continuousTiming));
  }

  const processedBeats = [];
  const manifestBeats = [];
  const exactVisualKeys = new Set();
  let cursor = 0;
  for (let index = 0; index < beats.length; index += 1) {
    const beat = beats[index];
    const input = resolveInput(beat.asset, storyDir);
    await ensureFile(input, `asset for ${beat.id}`);
    const inputProbe = probe(input);
    const inputVideo = inputProbe.streams?.find((stream) => stream.codec_type === "video");
    if (!inputVideo) throw new Error(`asset for ${beat.id} has no decodable visual stream`);
    const inputDuration = Number(inputProbe.format?.duration || 0);
    const extension = path.extname(input).toLowerCase();
    const isVideo = inputDuration > 0.2 && ![".png", ".jpg", ".jpeg", ".webp", ".gif"].includes(extension);
    const trimIn = round(Number(beat.trimIn || 0));
    const duration = voiceDelivery === "continuous"
      ? round(continuousTiming[index].end - continuousTiming[index].start)
      : round(Number(beat.duration));
    const sourceHash = await sha256(input);
    const visualKey = `${sourceHash}:${isVideo ? trimIn : 0}:${duration}`;
    if (exactVisualKeys.has(visualKey)) throw new Error(`beat ${beat.id} repeats the exact same visual range`);
    exactVisualKeys.add(visualKey);

    let copiedName;
    let pixelHash = null;
    if (isVideo) {
      if (trimIn < 0 || trimIn + duration > inputDuration + 0.05) throw new Error(`beat ${beat.id} trim range exceeds source duration ${inputDuration.toFixed(3)}s`);
      copiedName = `beat-${String(index + 1).padStart(2, "0")}.mp4`;
      run(
        "ffmpeg",
        [
          "-hide_banner", "-loglevel", "error", "-y", "-ss", String(trimIn), "-i", input, "-t", String(duration),
          "-an", "-vf", "fps=30,scale=trunc(iw/2)*2:trunc(ih/2)*2", "-c:v", "libx264", "-preset", "medium", "-crf", "18",
          "-pix_fmt", "yuv420p", "-movflags", "+faststart", path.join(mediaDir, copiedName),
        ],
        `video preparation for ${beat.id}`,
      );
    } else {
      copiedName = `beat-${String(index + 1).padStart(2, "0")}${extension || ".png"}`;
      await copyFile(input, path.join(mediaDir, copiedName));
      pixelHash = decodedPixelSha256(path.join(mediaDir, copiedName));
    }

    const start = voiceDelivery === "continuous" ? continuousTiming[index].start : round(cursor);
    const end = voiceDelivery === "continuous" ? continuousTiming[index].end : round(cursor + duration);
    cursor = end;
    const focal = beat.focalPoint || {};
    const fit = beat.fit || "contain";
    const allowCrop = beat.allowCrop === true;
    const transitionIn = normalizeTransition(beat.transitionIn ?? story.transition, {
      index,
      isVideo,
      fit,
      allowCrop,
      label: `beat ${beat.id}.transitionIn`,
    });
    processedBeats.push({
      id: beat.id,
      kind: isVideo ? "video" : "image",
      asset: `./assets/media/${copiedName}`,
      sourceId: beat.sourceId,
      speech: beat.speech,
      capsule: beat.capsule,
      blueTerm: beat.blueTerm || null,
      fit,
      allowCrop,
      transitionIn: { preset: transitionIn.preset, durationFrames: transitionIn.durationFrames },
      focalPoint: {
        x: Number.isFinite(Number(focal.x)) ? Number(focal.x) : 0.5,
        y: Number.isFinite(Number(focal.y)) ? Number(focal.y) : 0.5,
      },
      start,
      end,
    });
    const processedSha256 = await sha256(path.join(mediaDir, copiedName));
    manifestBeats.push({
      id: beat.id,
      sourceId: beat.sourceId,
      inputBasename: path.basename(input),
      inputSha256: sourceHash,
      processedPath: `./assets/media/${copiedName}`,
      copiedPath: `./assets/media/${copiedName}`,
      processedSha256,
      sha256: processedSha256,
      decodedPixelSha256: pixelHash,
      pixelSha256: pixelHash,
      kind: isVideo ? "video" : "image",
      fit,
      allowCrop,
      transitionIn: { preset: transitionIn.preset, durationFrames: transitionIn.durationFrames },
      trimIn: isVideo ? trimIn : null,
      duration,
    });
  }

  const sentenceFiles = [];
  const sentenceStarts = [];
  const timingBeats = [];
  const narrationStem = path.join(qaDir, "narration-stem.wav");
  const bgmStem = path.join(qaDir, "bgm-stem.wav");
  const duckedStem = path.join(qaDir, "bgm-ducked.wav");
  const mix = path.join(audioDir, "mix.m4a");

  if (voiceDelivery === "continuous") {
    buildContinuousNarration(continuousRaw, totalDuration, narrationStem);
    for (let index = 0; index < processedBeats.length; index += 1) {
      const beat = processedBeats[index];
      const cue = continuousTiming[index];
      const id = String(index + 1).padStart(2, "0");
      const outputWav = path.join(sentenceDir, `beat-${id}.wav`);
      run(
        "ffmpeg",
        [
          "-hide_banner", "-loglevel", "error", "-y", "-i", narrationStem,
          "-af", `atrim=start=${cue.speechStart}:end=${cue.speechEnd},asetpts=PTS-STARTPTS`,
          "-ar", "48000", "-ac", "2", "-c:a", "pcm_s16le", outputWav,
        ],
        `continuous narration audit slice for ${beat.id}`,
      );
      timingBeats.push({
        ...cue,
        sentencePath: `assets/audio/sentences/beat-${id}.wav`,
        sentenceSha256: await sha256(outputWav),
        voicePreset,
        voiceSelectionMode,
        voice: voiceName,
        provider: voiceProvider,
        rate: voiceRate,
        pitch: voicePitch,
      });
    }
  } else {
    for (let index = 0; index < processedBeats.length; index += 1) {
      const beat = processedBeats[index];
      const original = beats[index];
      const id = String(index + 1).padStart(2, "0");
      const outputRaw = path.join(sentenceDir, `beat-${id}${voiceProvider === "edge-tts" ? ".mp3" : ".aiff"}`);
      const outputWav = path.join(sentenceDir, `beat-${id}.wav`);
      const voiceFile = voiceMode === "files" ? resolveInput(original.voiceFile, storyDir) : "";
      if (voiceMode === "files") {
        if (!voiceFile) throw new Error(`beat ${beat.id} requires voiceFile in files mode`);
        await ensureFile(voiceFile, `voiceFile for ${beat.id}`);
      }
      const speechDuration = round(synthesizeSentence({
        text: beat.speech,
        provider: voiceProvider,
        voice: voiceName,
        rate: voiceRate,
        pitch: voicePitch,
        outputRaw,
        outputWav,
        voiceFile,
      }));
      if (speechDuration > beat.end - beat.start - 0.12) {
        throw new Error(`narration for ${beat.id} is ${speechDuration}s but beat allows ${(beat.end - beat.start).toFixed(3)}s`);
      }
      const speechStart = round(beat.start + 0.04);
      const speechEnd = round(speechStart + speechDuration);
      sentenceFiles.push(outputWav);
      sentenceStarts.push(speechStart);
      timingBeats.push({
        id: beat.id,
        text: beat.speech,
        start: beat.start,
        end: beat.end,
        speechStart,
        speechEnd,
        sentencePath: `assets/audio/sentences/beat-${id}.wav`,
        sentenceSha256: await sha256(outputWav),
        voicePreset,
        voiceSelectionMode,
        voice: voiceName,
        provider: voiceProvider,
        rate: voiceMode === "tts" ? voiceRate : null,
        pitch: voiceMode === "tts" ? voicePitch : null,
      });
    }
    buildNarration(sentenceFiles, sentenceStarts, totalDuration, narrationStem);
  }
  buildBgm(musicInput, totalDuration, bgmStem);
  duckAndMix(narrationStem, bgmStem, duckedStem, mix, totalDuration);

  const config = {
    schemaVersion: 1,
    mode: "narrated-news-montage",
    aspect,
    width: dimensions.width,
    height: dimensions.height,
    fps: 30,
    duration: totalDuration,
    headline: { runs: headlineRuns },
    deck,
    accent: story.accent || "#20DD80",
    brand: story.brand || "",
    beats: processedBeats,
    audio: "./assets/audio/mix.m4a",
  };

  const template = await readFile(path.join(templateDir, "index.html.tpl"), "utf8");
  const html = template
    .replaceAll("__WIDTH__", String(dimensions.width))
    .replaceAll("__HEIGHT__", String(dimensions.height))
    .replaceAll("__DURATION__", String(totalDuration));
  const timingPayload = {
    schemaVersion: 1,
    delivery: voiceDelivery,
    segmentation: voiceDelivery === "continuous" ? "edge-word-boundary" : "per-beat",
    duration: totalDuration,
    tailHold: voiceDelivery === "continuous" ? continuousTailHold : null,
    transcriptPath: voiceDelivery === "continuous" ? "assets/audio/narration.srt" : null,
    transcriptSha256: voiceDelivery === "continuous" ? await sha256(continuousSubtitles) : null,
    wordBoundariesPath: voiceDelivery === "continuous" ? "assets/audio/narration-word-boundaries.json" : null,
    wordBoundariesSha256: voiceDelivery === "continuous" ? await sha256(continuousBoundaries) : null,
    beats: timingBeats,
  };
  const timingText = `${JSON.stringify(timingPayload, null, 2)}\n`;
  const timingSha256 = createHash("sha256").update(timingText).digest("hex");
  const manifest = {
    schemaVersion: 1,
    beats: manifestBeats,
    voice: {
      mode: voiceMode,
      delivery: voiceDelivery,
      provider: voiceProvider,
      preset: voicePreset,
      selectionMode: voiceSelectionMode,
      tailHold: voiceDelivery === "continuous" ? continuousTailHold : null,
      name: voiceName,
      rate: voiceMode === "tts" ? voiceRate : null,
      pitch: voiceMode === "tts" ? voicePitch : null,
      transcriptPath: voiceDelivery === "continuous" ? "assets/audio/narration.srt" : null,
      transcriptSha256: voiceDelivery === "continuous" ? await sha256(continuousSubtitles) : null,
      wordBoundariesPath: voiceDelivery === "continuous" ? "assets/audio/narration-word-boundaries.json" : null,
      wordBoundariesSha256: voiceDelivery === "continuous" ? await sha256(continuousBoundaries) : null,
      rawNarrationPath: voiceDelivery === "continuous" ? "assets/audio/narration.mp3" : null,
      rawNarrationSha256: voiceDelivery === "continuous" ? await sha256(continuousRaw) : null,
      narrationStemSha256: await sha256(narrationStem),
    },
    narrationTiming: { path: "narration-timing.json", sha256: timingSha256 },
    music: {
      title: music.title,
      source: music.source,
      license: music.license,
      instrumentalVerified: true,
      inputBasename: path.basename(musicInput),
      inputSha256: await sha256(musicInput),
      bgmStemSha256: await sha256(bgmStem),
      duckedStemSha256: await sha256(duckedStem),
    },
    mix: { path: "assets/audio/mix.m4a", sha256: await sha256(mix) },
  };

  await Promise.all([
    writeFile(path.join(targetDir, "index.html"), html),
    writeFile(path.join(targetDir, "video.config.json"), `${JSON.stringify(config, null, 2)}\n`),
    writeFile(path.join(targetDir, "video.config.js"), `window.NARRATED_MONTAGE_CONFIG = ${JSON.stringify(config, null, 2)};\n`),
    writeFile(path.join(targetDir, "narration-timing.json"), timingText),
    writeFile(path.join(targetDir, "source-manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`),
    writeFile(path.join(targetDir, "story.json"), `${JSON.stringify(story, null, 2)}\n`),
    writeFile(
      path.join(targetDir, "index.motion.json"),
      `${JSON.stringify({
        duration: totalDuration,
        assertions: [
          { kind: "appearsBy", selector: "#headline", bySec: 0.1 },
          { kind: "staysInFrame", selector: "#headline" },
          { kind: "staysInFrame", selector: "#deck" },
          { kind: "staysInFrame", selector: "#media-stage" },
          { kind: "staysInFrame", selector: "#capsule-stage" },
        ],
      }, null, 2)}\n`,
    ),
    writeFile(
      path.join(targetDir, "video-plan.md"),
      `# Video Plan\n\n- mode: narrated-news-montage\n- duration: ${totalDuration}s\n- aspect: ${aspect}\n- beats: ${beats.length}\n- voice provider: ${voiceProvider}\n- voice delivery: ${voiceDelivery}\n- voice preset: ${voicePreset || "legacy-explicit"}\n- voice selection: ${voiceSelectionMode || "not-applicable"}\n- voice: ${voiceName}\n- public upload: false\n`,
    ),
    writeFile(path.join(targetDir, ".narrated-montage-project"), "schema=1\n"),
    copyFile(path.join(templateDir, "package.json"), path.join(targetDir, "package.json")),
    copyFile(path.join(templateDir, "hyperframes.json"), path.join(targetDir, "hyperframes.json")),
    copyFile(path.join(templateDir, "assets", "vendor", "gsap.min.js"), path.join(vendorDir, "gsap.min.js")),
    copyFile(path.join(scriptDir, "validate-project.mjs"), path.join(projectScripts, "validate-project.mjs")),
    copyFile(path.join(scriptDir, "snapshot-project.mjs"), path.join(projectScripts, "snapshot-project.mjs")),
    copyFile(path.join(scriptDir, "finalize-output.mjs"), path.join(projectScripts, "finalize-output.mjs")),
  ]);

  process.stdout.write(`project=${targetDir}\nmode=narrated-news-montage\nduration=${totalDuration}\naspect=${aspect}\nbeats=${beats.length}\nvoice_provider=${voiceProvider}\nvoice_delivery=${voiceDelivery}\nvoice_preset=${voicePreset || "legacy-explicit"}\nvoice_selection=${voiceSelectionMode || "not-applicable"}\nvoice=${voiceName}\n`);
}

main().catch((error) => {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
});
