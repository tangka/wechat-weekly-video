#!/usr/bin/env node

import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { access, copyFile, mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const skillDir = path.dirname(scriptDir);
const templateDir = path.join(skillDir, "assets", "project-template");

function usage() {
  return `Usage:
  node create-project.mjs --out <dir> --title-line <text> [--title-line <text>]
    --image <file> --image <file> [--image <file>]
    --source-id <url-or-media-id> --source-id <url-or-media-id> [--source-id <url-or-media-id>]
    --bgm <instrumental-audio>
    --bgm-title <track-title> --bgm-source <url-or-catalog-id> --bgm-license <license-name>
    [--bullet <text>] [--bullet <text>] [--bullet <text>]
    [--brand <name>] [--source-line <text>] [--kicker <text>]
    [--duration <6-12>] [--aspect 3:4] [--accent <#RRGGBB>]
`;
}

function parseArgs(argv) {
  const repeatable = new Set(["title-line", "image", "source-id", "bullet"]);
  const result = {};
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === "--help" || token === "-h") return { help: true };
    if (!token.startsWith("--")) throw new Error(`Unexpected argument: ${token}`);
    const key = token.slice(2);
    const value = argv[index + 1];
    if (!value || value.startsWith("--")) throw new Error(`Missing value for --${key}`);
    index += 1;
    if (repeatable.has(key)) {
      result[key] = [...(result[key] || []), value];
    } else {
      if (key in result) throw new Error(`Duplicate argument: --${key}`);
      result[key] = value;
    }
  }
  return result;
}

function textLength(value) {
  return Array.from(value || "").length;
}

function round(value) {
  return Number(value.toFixed(3));
}

async function ensureRegularFile(filePath, label) {
  const info = await stat(filePath);
  if (!info.isFile()) throw new Error(`${label} is not a regular file: ${filePath}`);
}

async function sha256(filePath) {
  const body = await readFile(filePath);
  return createHash("sha256").update(body).digest("hex");
}

function decodedPixelSha256(filePath) {
  const result = spawnSync(
    "ffmpeg",
    ["-hide_banner", "-loglevel", "error", "-i", filePath, "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgba", "pipe:1"],
    { encoding: null, maxBuffer: 128 * 1024 * 1024 },
  );
  if (result.status !== 0) throw new Error(`Pixel decode failed for ${filePath}:\n${String(result.stderr || "")}`);
  return createHash("sha256").update(result.stdout).digest("hex");
}

async function ensureEmptyTarget(targetDir) {
  try {
    await access(targetDir);
    const info = await stat(targetDir);
    if (!info.isDirectory()) throw new Error(`Output exists and is not a directory: ${targetDir}`);
    const entries = await readdir(targetDir);
    if (entries.length > 0) throw new Error(`Output directory is not empty: ${targetDir}`);
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
}

function dimensionsFor(aspect) {
  if (aspect === "3:4") return { width: 1080, height: 1440 };
  throw new Error(`Unsupported aspect: ${aspect}. wechat-silent-signal-video only accepts 3:4 (1080x1440).`);
}

function timelineFor(duration, imageCount) {
  const fadeStart = round(duration * 0.8);
  const loopStart = round(duration * 0.91);
  if (imageCount === 2) {
    return {
      imageStarts: [0, round(Math.max(1.5, fadeStart * 0.37))],
      fadeStart,
      loopStart,
    };
  }

  let secondStart = round(Math.max(1.5, fadeStart * 0.235));
  let thirdStart = round(Math.max(secondStart + 1.5, fadeStart * 0.5625));
  if (fadeStart - thirdStart < 1.5) thirdStart = round(fadeStart - 1.5);
  if (thirdStart - secondStart < 1.5) secondStart = round(thirdStart - 1.5);
  if (secondStart < 1.5) {
    throw new Error("Duration is too short to keep three source images readable for 1.5 seconds each.");
  }
  return { imageStarts: [0, secondStart, thirdStart], fadeStart, loopStart };
}

function run(command, args, label) {
  const result = spawnSync(command, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  if (result.status !== 0) {
    throw new Error(`${label} failed:\n${result.stderr || result.stdout}`);
  }
  return result.stdout;
}

function createLoopBgm(input, output, duration, timeline) {
  const fadeDuration = Math.min(0.22, Math.max(0.12, timeline.loopStart - timeline.fadeStart));
  const mainEnd = round(timeline.fadeStart + fadeDuration);
  const gapDuration = round(Math.max(0.05, timeline.loopStart - mainEnd));
  const repeatDuration = round(duration - timeline.loopStart);
  const filter = [
    `[0:a]atrim=0:${mainEnd},asetpts=PTS-STARTPTS,aformat=sample_rates=48000:channel_layouts=stereo,afade=t=out:st=${timeline.fadeStart}:d=${fadeDuration}[main]`,
    `anullsrc=r=48000:cl=stereo,atrim=0:${gapDuration}[gap]`,
    `[0:a]atrim=0:${repeatDuration},asetpts=PTS-STARTPTS,aformat=sample_rates=48000:channel_layouts=stereo,afade=t=in:st=0:d=0.06[repeat]`,
    `[main][gap][repeat]concat=n=3:v=0:a=1,atrim=0:${duration},asetpts=PTS-STARTPTS[a]`,
  ].join(";");

  run(
    "ffmpeg",
    [
      "-hide_banner",
      "-loglevel",
      "error",
      "-y",
      "-stream_loop",
      "-1",
      "-i",
      input,
      "-filter_complex",
      filter,
      "-map",
      "[a]",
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
      output,
    ],
    "BGM loop preparation",
  );
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    process.stdout.write(usage());
    return;
  }

  const targetDir = args.out ? path.resolve(args.out) : "";
  const titleLines = args["title-line"] || [];
  const images = args.image || [];
  const sourceIds = args["source-id"] || [];
  const bullets = args.bullet || [];
  const bgm = args.bgm ? path.resolve(args.bgm) : "";
  const duration = Number(args.duration || 8);
  const aspect = args.aspect || "3:4";
  const accent = args.accent || "#21E6D5";

  if (!targetDir || !bgm) throw new Error(`--out and --bgm are required.\n${usage()}`);
  if (titleLines.length < 1 || titleLines.length > 2) throw new Error("Provide one or two --title-line values.");
  if (images.length < 2 || images.length > 3) throw new Error("Provide two or three --image values.");
  if (sourceIds.length !== images.length) throw new Error("Provide exactly one --source-id for each --image, in the same order.");
  if (new Set(sourceIds).size !== sourceIds.length) throw new Error("Each --source-id must identify a distinct source asset.");
  if (!args["bgm-title"] || !args["bgm-source"] || !args["bgm-license"]) {
    throw new Error("--bgm-title, --bgm-source, and --bgm-license are required for music provenance.");
  }
  if (bullets.length > 3) throw new Error("Provide no more than three --bullet values.");
  if (!Number.isFinite(duration) || duration < 6 || duration > 12) throw new Error("--duration must be between 6 and 12 seconds.");
  if (!/^#[0-9a-f]{6}$/i.test(accent)) throw new Error("--accent must be a six-digit hex color.");
  titleLines.forEach((line) => {
    if (textLength(line) > 18) throw new Error(`Title line is too long (${textLength(line)} > 18): ${line}`);
  });
  bullets.forEach((bullet) => {
    if (textLength(bullet) > 30) throw new Error(`Bullet is too long (${textLength(bullet)} > 30): ${bullet}`);
  });

  await ensureEmptyTarget(targetDir);
  await ensureRegularFile(bgm, "BGM");
  for (const image of images) await ensureRegularFile(path.resolve(image), "Source image");

  const dimensions = dimensionsFor(aspect);
  const timeline = timelineFor(duration, images.length);
  const assetDir = path.join(targetDir, "assets");
  const sourceDir = path.join(assetDir, "source");
  const bgmDir = path.join(assetDir, "bgm");
  const vendorDir = path.join(assetDir, "vendor");
  const projectScripts = path.join(targetDir, "scripts");
  await Promise.all([
    mkdir(sourceDir, { recursive: true }),
    mkdir(bgmDir, { recursive: true }),
    mkdir(vendorDir, { recursive: true }),
    mkdir(projectScripts, { recursive: true }),
    mkdir(path.join(targetDir, "renders"), { recursive: true }),
    mkdir(path.join(targetDir, "output"), { recursive: true }),
    mkdir(path.join(targetDir, "qa"), { recursive: true }),
  ]);

  const copiedImages = [];
  const manifestImages = [];
  for (let index = 0; index < images.length; index += 1) {
    const input = path.resolve(images[index]);
    const extension = path.extname(input).toLowerCase() || ".png";
    const copiedName = `source-${String(index + 1).padStart(2, "0")}${extension}`;
    const copiedPath = path.join(sourceDir, copiedName);
    await copyFile(input, copiedPath);
    copiedImages.push(`./assets/source/${copiedName}`);
    manifestImages.push({
      inputBasename: path.basename(input),
      sourceId: sourceIds[index],
      copiedPath: `assets/source/${copiedName}`,
      sha256: await sha256(copiedPath),
      pixelSha256: decodedPixelSha256(copiedPath),
    });
  }

  const originalBgmExtension = path.extname(bgm).toLowerCase() || ".audio";
  const originalBgm = path.join(bgmDir, `original${originalBgmExtension}`);
  await copyFile(bgm, originalBgm);
  const loopBgm = path.join(bgmDir, "background-loop.m4a");
  createLoopBgm(originalBgm, loopBgm, duration, timeline);

  const config = {
    schemaVersion: 1,
    mode: "bgm-only",
    duration,
    fps: 30,
    width: dimensions.width,
    height: dimensions.height,
    aspect,
    titleLines,
    accentLineIndex: titleLines.length === 2 ? 1 : 0,
    bullets,
    images: copiedImages,
    bgm: "./assets/bgm/background-loop.m4a",
    brand: args.brand || "WeChat Video",
    sourceLine: args["source-line"] || "",
    kicker: args.kicker || "SIGNAL UPDATE",
    accent,
    timeline,
  };

  const template = await readFile(path.join(templateDir, "index.html.tpl"), "utf8");
  const indexHtml = template
    .replaceAll("__WIDTH__", String(dimensions.width))
    .replaceAll("__HEIGHT__", String(dimensions.height))
    .replaceAll("__DURATION__", String(duration));

  await Promise.all([
    writeFile(path.join(targetDir, "index.html"), indexHtml),
    writeFile(path.join(targetDir, "video.config.json"), `${JSON.stringify(config, null, 2)}\n`),
    writeFile(path.join(targetDir, "video.config.js"), `window.SILENT_SIGNAL_CONFIG = ${JSON.stringify(config, null, 2)};\n`),
    writeFile(
      path.join(targetDir, "index.motion.json"),
      `${JSON.stringify(
        {
          duration,
          assertions: [
            { kind: "appearsBy", selector: "#headline", bySec: 0.1 },
            { kind: "staysInFrame", selector: "#headline" },
            { kind: "staysInFrame", selector: "#visual-stage" },
          ],
        },
        null,
        2,
      )}\n`,
    ),
    writeFile(
      path.join(targetDir, "source-manifest.json"),
      `${JSON.stringify(
        {
          schemaVersion: 2,
          images: manifestImages,
          bgm: {
            title: args["bgm-title"],
            source: args["bgm-source"],
            license: args["bgm-license"],
            inputBasename: path.basename(bgm),
            originalSha256: await sha256(originalBgm),
            loopSha256: await sha256(loopBgm),
          },
        },
        null,
        2,
      )}\n`,
    ),
    writeFile(
      path.join(targetDir, "video-plan.md"),
      `# Video Plan\n\n- mode: bgm-only\n- duration: ${duration}s\n- aspect: ${aspect}\n- title: ${titleLines.join(" / ")}\n- sources: ${images.length}\n- public upload: false\n`,
    ),
    writeFile(path.join(targetDir, ".silent-signal-project"), "schema=1\n"),
    copyFile(path.join(templateDir, "package.json"), path.join(targetDir, "package.json")),
    copyFile(path.join(templateDir, "hyperframes.json"), path.join(targetDir, "hyperframes.json")),
    copyFile(path.join(templateDir, "assets", "vendor", "gsap.min.js"), path.join(vendorDir, "gsap.min.js")),
    copyFile(path.join(scriptDir, "validate-project.mjs"), path.join(projectScripts, "validate-project.mjs")),
    copyFile(path.join(scriptDir, "finalize-output.mjs"), path.join(projectScripts, "finalize-output.mjs")),
    copyFile(path.join(scriptDir, "snapshot-project.mjs"), path.join(projectScripts, "snapshot-project.mjs")),
  ]);

  process.stdout.write(`project=${targetDir}\nmode=bgm-only\nduration=${duration}\naspect=${aspect}\nsources=${images.length}\n`);
}

main().catch((error) => {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
});
