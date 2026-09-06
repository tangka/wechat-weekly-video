#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";

function parseProject(argv) {
  const index = argv.indexOf("--project");
  return path.resolve(index >= 0 && argv[index + 1] ? argv[index + 1] : ".");
}

function clamp(value, duration) {
  return Math.max(0, Math.min(duration - 0.02, value));
}

async function main() {
  const projectDir = parseProject(process.argv.slice(2));
  const config = JSON.parse(await readFile(path.join(projectDir, "video.config.json"), "utf8"));
  const times = new Set([0.05, config.duration - 0.05]);
  if (config.schemaVersion === 2 && config.scenes) {
    for (const scene of config.scenes) for (const frame of [scene.startFrame, scene.startFrame + 3, scene.startFrame + 12, scene.startFrame + scene.durationFrames - 2]) times.add(frame / config.fps);
  } else {
  for (const start of config.timeline.imageStarts.slice(1)) {
    times.add(clamp(start - 0.1, config.duration));
    times.add(clamp(start + 0.1, config.duration));
    if (config.template === "split-overlay") {
      times.add(clamp(start + 0.15, config.duration));
      times.add(clamp(start + config.entryAnimation.duration + 0.03, config.duration));
    }
  }
  const clearStarts = config.timeline.imageClearStarts || config.timeline.imageStarts;
  clearStarts.forEach((start, index) => {
    const end = config.timeline.imageStarts[index + 1] ?? config.timeline.fadeStart;
    times.add(clamp((start + end) / 2, config.duration));
  });
  times.add(clamp(config.timeline.fadeStart - 0.05, config.duration));
  times.add(clamp(config.timeline.fadeStart + 0.2, config.duration));
  times.add(clamp(config.timeline.loopStart - 0.05, config.duration));
  times.add(clamp(config.timeline.loopStart + 0.14, config.duration));
  }

  const at = [...times].sort((a, b) => a - b).map((value) => value.toFixed(3)).join(",");
  const result = spawnSync(
    "npx",
    ["--yes", "hyperframes@0.8.17", "snapshot", projectDir, "--at", at, "--no-end"],
    { encoding: "utf8", stdio: "inherit" },
  );
  if (result.status !== 0) process.exitCode = result.status || 1;
}

main().catch((error) => {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
});
