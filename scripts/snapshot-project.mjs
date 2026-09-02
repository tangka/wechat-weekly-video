#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";

function parseArgs(argv) {
  const projectAt = argv.indexOf("--project");
  return { projectDir: path.resolve(projectAt >= 0 && argv[projectAt + 1] ? argv[projectAt + 1] : ".") };
}

function clamp(value, duration) {
  return Math.max(0, Math.min(duration - 0.02, value));
}

function key(value) {
  return Number(value).toFixed(3);
}

async function main() {
  const { projectDir } = parseArgs(process.argv.slice(2));
  const validation = spawnSync(process.execPath, [path.join(projectDir, "scripts", "validate-project.mjs"), "--project", projectDir], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 64 * 1024 * 1024,
  });
  if (validation.status !== 0) {
    throw new Error(`project validation failed before snapshots:\n${validation.stderr || validation.stdout || "unknown error"}`);
  }
  const config = JSON.parse(await readFile(path.join(projectDir, "video.config.json"), "utf8"));
  const timing = JSON.parse(await readFile(path.join(projectDir, "narration-timing.json"), "utf8"));
  const duration = Number(config.duration);
  const fps = Number(config.fps || 30);
  const beats = Array.isArray(config.beats) ? config.beats : [];
  const timingItems = Array.isArray(timing.items) ? timing.items : Array.isArray(timing.beats) ? timing.beats : [];
  if (!Number.isFinite(duration) || duration <= 0) throw new Error("video.config.json has an invalid duration");
  if (beats.length < 1) throw new Error("video.config.json has no beats");
  if (timingItems.length !== beats.length) {
    throw new Error(`narration timing count ${timingItems.length} does not match beat count ${beats.length}`);
  }

  const samples = new Map();
  const add = (at, reason, beatId = null) => {
    const time = clamp(Number(at), duration);
    const id = key(time);
    const existing = samples.get(id);
    if (existing) {
      existing.reasons.push(reason);
      if (beatId && !existing.beatIds.includes(beatId)) existing.beatIds.push(beatId);
      return;
    }
    samples.set(id, { at: Number(id), reasons: [reason], beatIds: beatId ? [beatId] : [] });
  };

  add(0.05, "first-frame");
  add(duration - 0.05, "last-frame", beats.at(-1)?.id || null);

  beats.forEach((beat, index) => {
    const start = Number(beat.start);
    const end = Number(beat.end);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
      throw new Error(`beat ${beat.id || index + 1} has invalid start/end`);
    }
    add((start + end) / 2, "beat-midpoint", beat.id || String(index + 1));
    if (index > 0) {
      add(start - 0.12, "boundary-before", beat.id || String(index + 1));
      add(start, "boundary-exact", beat.id || String(index + 1));
      if (beat.transitionIn?.preset === "contain-settle") {
        const transitionFrames = Number(beat.transitionIn.durationFrames);
        add(start + transitionFrames / fps / 2, "transition-midpoint", beat.id || String(index + 1));
        add(start + transitionFrames / fps, "transition-end", beat.id || String(index + 1));
      } else {
        add(start + 0.35, "boundary-after", beat.id || String(index + 1));
      }
    }
  });

  const plan = [...samples.values()].sort((first, second) => first.at - second.at);
  const qaDir = path.join(projectDir, "qa");
  await mkdir(qaDir, { recursive: true });
  await writeFile(
    path.join(qaDir, "snapshot-plan.json"),
    `${JSON.stringify({ duration, beatCount: beats.length, samples: plan }, null, 2)}\n`,
  );

  const result = spawnSync(
    "npx",
    ["--yes", "hyperframes@0.8.17", "snapshot", projectDir, "--at", plan.map((item) => item.at.toFixed(3)).join(","), "--no-end"],
    { encoding: "utf8", stdio: "inherit" },
  );
  if (result.status !== 0) {
    process.exitCode = result.status || 1;
    return;
  }
  const frames = (await readdir(path.join(projectDir, "snapshots"))).filter((name) => /^frame-\d+-at-.*\.png$/i.test(name));
  if (frames.length < plan.length) throw new Error(`expected at least ${plan.length} snapshot frames, found ${frames.length}`);
}

main().catch((error) => {
  process.stderr.write(`${error.stack || error.message}\n`);
  process.exitCode = 1;
});
