#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const presets = [
  "mandarin-sunshine-male",
  "mandarin-lively-female",
  "liaoning-humorous-female",
  "shaanxi-bright-female",
];

function parseArgs(argv) {
  const storyAt = argv.indexOf("--story");
  if (storyAt < 0 || !argv[storyAt + 1]) throw new Error("Usage: node scripts/test-voice-presets.mjs --story /absolute/story.json [--keep]");
  return { story: path.resolve(argv[storyAt + 1]), keep: argv.includes("--keep") };
}

function run(command, args, cwd, label) {
  const result = spawnSync(command, args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 128 * 1024 * 1024,
  });
  if (result.status !== 0) throw new Error(`${label} failed:\n${result.stderr || result.stdout || "unknown error"}`);
  return result.stdout;
}

function runExpectFailure(command, args, cwd, expected, label) {
  const result = spawnSync(command, args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 128 * 1024 * 1024,
  });
  const output = `${result.stderr || ""}${result.stdout || ""}`;
  if (result.status === 0 || !output.includes(expected)) {
    throw new Error(`${label} did not fail with the expected guard:\n${output || "no output"}`);
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const sourceStory = JSON.parse(await readFile(args.story, "utf8"));
  const sourceStoryDir = path.dirname(args.story);
  if (sourceStory.music?.file && !path.isAbsolute(sourceStory.music.file)) {
    sourceStory.music.file = path.resolve(sourceStoryDir, sourceStory.music.file);
  }
  for (const beat of sourceStory.beats || []) {
    if (beat.asset && !path.isAbsolute(beat.asset)) beat.asset = path.resolve(sourceStoryDir, beat.asset);
    if (beat.voiceFile && !path.isAbsolute(beat.voiceFile)) beat.voiceFile = path.resolve(sourceStoryDir, beat.voiceFile);
  }
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "wechat-narrated-voices-"));
  try {
    for (const preset of presets) {
      const story = structuredClone(sourceStory);
      story.voice = {
        ...story.voice,
        preset,
        selectionMode: "skill-regression",
      };
      delete story.voice.name;
      delete story.voice.rate;
      delete story.voice.pitch;
      const storyPath = path.join(tempDir, `${preset}.json`);
      const projectDir = path.join(tempDir, preset);
      await writeFile(storyPath, `${JSON.stringify(story, null, 2)}\n`);
      run(process.execPath, [path.join(scriptDir, "create-project.mjs"), "--story", storyPath, "--out", projectDir], scriptDir, `create ${preset}`);
      run("npm", ["run", "validate"], projectDir, `validate ${preset}`);
      const [manifest, timing] = await Promise.all([
        readFile(path.join(projectDir, "source-manifest.json"), "utf8").then(JSON.parse),
        readFile(path.join(projectDir, "narration-timing.json"), "utf8").then(JSON.parse),
      ]);
      if (manifest.voice?.preset !== preset) throw new Error(`${preset} manifest recorded the wrong preset`);
      if (timing.segmentation !== "edge-word-boundary") throw new Error(`${preset} used the wrong segmentation`);
      if (timing.beats?.length !== story.beats?.length) throw new Error(`${preset} produced the wrong beat count`);
      process.stdout.write(`${preset}\tduration=${timing.duration}\tbeats=${timing.beats.length}\tstatus=pass\n`);
    }
    for (const negative of [
      {
        label: "unknown-preset",
        expected: "voice.preset must be one of",
        mutate: (story) => { story.voice.preset = "unknown-preset"; },
      },
      {
        label: "preset-rate-conflict",
        expected: "voice.preset cannot be combined",
        mutate: (story) => { story.voice.preset = "mandarin-sunshine-male"; story.voice.rate = "+9%"; },
      },
    ]) {
      const story = structuredClone(sourceStory);
      story.voice = { ...story.voice };
      delete story.voice.name;
      delete story.voice.rate;
      delete story.voice.pitch;
      negative.mutate(story);
      const storyPath = path.join(tempDir, `${negative.label}.json`);
      const projectDir = path.join(tempDir, negative.label);
      await writeFile(storyPath, `${JSON.stringify(story, null, 2)}\n`);
      runExpectFailure(
        process.execPath,
        [path.join(scriptDir, "create-project.mjs"), "--story", storyPath, "--out", projectDir],
        scriptDir,
        negative.expected,
        negative.label,
      );
      process.stdout.write(`${negative.label}\tstatus=pass\n`);
    }
    if (args.keep) process.stdout.write(`artifacts=${tempDir}\n`);
  } finally {
    if (!args.keep) await rm(tempDir, { recursive: true, force: true });
  }
}

main().catch((error) => {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
});
