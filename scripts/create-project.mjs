#!/usr/bin/env node

import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { access, copyFile, mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { resolveBgmArgs } from "./bgm-presets.mjs";
import { loadBriefArgs, scenesFor } from "./scene-contract.mjs";
import { sceneHtml, sceneAssertions } from "./scene-template.mjs";
import { prepareContinuousAudio } from "./continuous-audio.mjs";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const skillDir = path.dirname(scriptDir);
const templateDir = path.join(skillDir, "assets", "project-template");

function usage() {
  return `Usage:
  node create-project.mjs --out <new-dir> --brief <split-overlay-brief.json>

  node create-project.mjs --out <dir> --title-line <text> [--title-line <text>]
    --image <file> --image <file> [--image <file>]
    --source-id <url-or-media-id> --source-id <url-or-media-id> [--source-id <url-or-media-id>]
    --bgm <instrumental-audio>
    --bgm-title <track-title> --bgm-source <url-or-catalog-id> --bgm-license <license-name>
    [--bullet <text>] [--bullet <text>] [--bullet <text>]
    [--brand <name>] [--source-line <text>] [--kicker <text>]
    [--duration <6-12>] [--aspect 3:4] [--accent <#RRGGBB>]
    [--template standard]
    [--bgm-preset romanticism-reference instead of the manual BGM arguments]

  split-overlay uses --brief only. See references/split-overlay.md for the scene schema.
  Its BGM is one continuous original-speed excerpt; the source must cover start + duration.
`;
}

function parseArgs(argv) {
  const repeatable = new Set(["title-line", "image", "source-id", "bullet"]);
  const allowed = new Set([...repeatable, "out", "brief", "bgm", "bgm-title", "bgm-source", "bgm-license", "brand", "source-line", "kicker", "duration", "aspect", "accent", "template", "body", "bgm-preset", "bgm-start"]);
  const result = {};
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === "--help" || token === "-h") return { help: true };
    if (!token.startsWith("--")) throw new Error(`Unexpected argument: ${token}`);
    const key = token.slice(2);
    if (!allowed.has(key)) throw new Error(`Unknown argument: --${key}`);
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

function audioDuration(input) {
  const metadata = JSON.parse(run(
    "ffprobe",
    ["-v", "error", "-select_streams", "a:0", "-show_entries", "stream=duration:format=duration", "-of", "json", input],
    "BGM duration probe",
  ));
  if (!metadata.streams?.length) throw new Error("BGM source has no audio stream.");
  const streamDuration = Number(metadata.streams[0].duration);
  const duration = Number.isFinite(streamDuration) ? streamDuration : Number(metadata.format?.duration);
  if (!Number.isFinite(duration) || duration <= 0) throw new Error("BGM source duration could not be determined.");
  return duration;
}

async function main() {
  const parsed = parseArgs(process.argv.slice(2));
  if (parsed.help) {
    process.stdout.write(usage());
    return;
  }
  const args = await resolveBgmArgs(await loadBriefArgs(parsed), skillDir);

  const templateName = args.template || "standard";
  if (!["standard", "split-overlay"].includes(templateName)) throw new Error(`Unsupported template: ${templateName}`);
  const splitOverlay = templateName === "split-overlay";
  if (splitOverlay && !args.sceneBrief) throw new Error("New split-overlay projects require --brief <brief.json>; see references/split-overlay.md");
  const targetDir = args.out ? path.resolve(args.out) : "";
  const titleLines = args["title-line"] || [];
  const images = args.image || [];
  const sourceIds = args["source-id"] || [];
  const bullets = args.bullet || [];
  const bgm = args.bgm ? path.resolve(args.bgm) : "";
  const duration = Number(args.duration || (splitOverlay ? 10 : 8));
  const bgmStart = Number(args["bgm-start"] ?? 0);
  const aspect = args.aspect || "3:4";
  const accent = args.accent || "#21E6D5";

  if (!targetDir || !bgm) throw new Error(`--out and --bgm are required.\n${usage()}`);
  if (titleLines.length < 1 || titleLines.length > (splitOverlay ? 3 : 2)) {
    throw new Error(splitOverlay ? "Provide one to three --title-line values." : "Provide one or two --title-line values.");
  }
  if (images.length < 2 || images.length > (splitOverlay ? 5 : 3)) {
    throw new Error(splitOverlay ? "Provide two to five --image values." : "Provide two or three --image values.");
  }
  if (splitOverlay && bullets.length > 0) throw new Error("split-overlay uses --body instead of --bullet.");
  if (!splitOverlay && args.body !== undefined) throw new Error("--body is only supported with --template split-overlay.");
  if (!splitOverlay && args["bgm-start"] !== undefined) throw new Error("--bgm-start is only supported with --template split-overlay.");
  if (splitOverlay && (!Number.isFinite(bgmStart) || bgmStart < 0)) throw new Error("--bgm-start must be a non-negative number of seconds.");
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
  if (args.sceneBrief?.cover) await ensureRegularFile(args.sceneBrief.cover.image, "Cover");

  const bgmSourceDuration = splitOverlay ? audioDuration(bgm) : null;
  if (splitOverlay && bgmStart + duration > bgmSourceDuration + 1 / 48000) {
    throw new Error(`BGM source is too short: ${bgmSourceDuration.toFixed(3)}s available, but the continuous excerpt needs ${bgmStart}s + ${duration}s. Provide a longer source or an earlier --bgm-start; audio will not be looped, padded, or time-stretched.`);
  }
  const bgmPlayback = splitOverlay ? {
    mode: "continuous",
    sourceStartSeconds: bgmStart,
    sourceEndSeconds: bgmStart + duration,
    sourceDurationSeconds: bgmSourceDuration,
    durationSeconds: duration,
    playbackRate: 1,
    volume: 1,
  } : null;
  const dimensions = dimensionsFor(aspect);
  const preliminaryScenes = args.sceneBrief ? scenesFor(args.sceneBrief, images, args.sceneBrief.cover?.image) : null;
  const timeline = preliminaryScenes ? {
    imageStarts: preliminaryScenes.filter((scene) => scene.role === "source").map((scene) => scene.startFrame / 30),
    imageClearStarts: preliminaryScenes.filter((scene) => scene.role === "source").map((scene) => (scene.startFrame + (scene.motion === "all" ? 9 : 0)) / 30),
    end: duration,
  } : timelineFor(duration, images.length);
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
  let cover;
  if (args.sceneBrief?.cover) {
    const coverPath = `assets/source/cover${path.extname(args.sceneBrief.cover.image).toLowerCase()}`;
    await copyFile(args.sceneBrief.cover.image, path.join(targetDir, coverPath));
    cover = { image: `./${coverPath}`, sha256: await sha256(path.join(targetDir, coverPath)) };
  }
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
  const preparedBgmName = splitOverlay ? "background-continuous.m4a" : "background-loop.m4a";
  const loopBgm = path.join(bgmDir, preparedBgmName);
  if (args.sceneBrief) await prepareContinuousAudio(originalBgm, loopBgm, bgmStart, duration);
  else createLoopBgm(originalBgm, loopBgm, duration, timeline);

  const config = {
    schemaVersion: args.sceneBrief ? 2 : 1,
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
    bgm: `./assets/bgm/${preparedBgmName}`,
    brand: args.brand || "WeChat Video",
    sourceLine: args["source-line"] || "",
    kicker: args.kicker || "SIGNAL UPDATE",
    accent,
    timeline,
    ...(splitOverlay ? { template: templateName, bgmPlayback } : {}),
    ...(args.bgmPresetMetadata ? { bgmPreset: args.bgmPresetMetadata.id } : {}),
    ...(args.sceneBrief ? {
      briefSha256: createHash("sha256").update(JSON.stringify(args.sceneBrief)).digest("hex"),
      scenes: scenesFor(args.sceneBrief, copiedImages, cover?.image),
      ...(cover ? { cover } : {}),
      captionMode: args.sceneBrief.captionMode ?? "per-scene",
    } : {}),
  };

  const template = await readFile(path.join(templateDir, "index.html.tpl"), "utf8");
  const indexHtml = args.sceneBrief ? sceneHtml(config) : template
    .replaceAll("__WIDTH__", String(dimensions.width))
    .replaceAll("__HEIGHT__", String(dimensions.height))
    .replaceAll("__DURATION__", String(duration))
    .replaceAll("__BGM_PATH__", config.bgm)
    .replaceAll("__SOURCE_IMAGES__", "");

  await Promise.all([
    writeFile(path.join(targetDir, "index.html"), indexHtml),
    writeFile(path.join(targetDir, "video.config.json"), `${JSON.stringify(config, null, 2)}\n`),
    writeFile(path.join(targetDir, "video.config.js"), `window.SILENT_SIGNAL_CONFIG = ${JSON.stringify(config, null, 2)};\n`),
    writeFile(
      path.join(targetDir, "index.motion.json"),
      `${JSON.stringify(
        args.sceneBrief ? sceneAssertions(config) : {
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
            ...(args.bgmPresetMetadata || {}),
            title: args["bgm-title"],
            source: args["bgm-source"],
            license: args["bgm-license"],
            inputBasename: path.basename(bgm),
            originalSha256: await sha256(originalBgm),
            ...(splitOverlay ? {
              preparedSha256: await sha256(loopBgm),
              playback: bgmPlayback,
            } : { loopSha256: await sha256(loopBgm) }),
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
    writeFile(path.join(targetDir, ".silent-signal-project"), `schema=${config.schemaVersion}\n`),
    copyFile(path.join(templateDir, "package.json"), path.join(targetDir, "package.json")),
    copyFile(path.join(templateDir, "hyperframes.json"), path.join(targetDir, "hyperframes.json")),
    copyFile(path.join(templateDir, "assets", "vendor", "gsap.min.js"), path.join(vendorDir, "gsap.min.js")),
    copyFile(path.join(scriptDir, "validate-project.mjs"), path.join(projectScripts, "validate-project.mjs")),
    copyFile(path.join(scriptDir, "finalize-output.mjs"), path.join(projectScripts, "finalize-output.mjs")),
    copyFile(path.join(scriptDir, "snapshot-project.mjs"), path.join(projectScripts, "snapshot-project.mjs")),
    copyFile(path.join(scriptDir, "scene-contract.mjs"), path.join(projectScripts, "scene-contract.mjs")),
    copyFile(path.join(scriptDir, "scene-template.mjs"), path.join(projectScripts, "scene-template.mjs")),
  ]);

  if (args.sceneBrief) {
    await writeFile(path.join(targetDir, "production-brief.json"), `${JSON.stringify(args.sceneBrief, null, 2)}\n`);
    for (const filename of ["scene-contract.mjs", "scene-template.mjs", "scene-output-qa.mjs", "continuous-audio.mjs", "verify-delivery.mjs"]) {
      await copyFile(path.join(scriptDir, filename), path.join(projectScripts, filename));
    }
    const packagePath = path.join(targetDir, "package.json");
    const packageJson = JSON.parse(await readFile(packagePath, "utf8"));
    packageJson.scripts.render = "npm run check && npm run render:raw && npm run finalize";
    packageJson.scripts.delivery = "node scripts/verify-delivery.mjs --project .";
    await writeFile(packagePath, `${JSON.stringify(packageJson, null, 2)}\n`);
  }

  process.stdout.write(`project=${targetDir}\nmode=bgm-only\nduration=${duration}\naspect=${aspect}\nsources=${images.length}\n`);
}

main().catch((error) => {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
});
