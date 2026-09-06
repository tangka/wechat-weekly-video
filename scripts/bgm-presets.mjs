import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";

// 只有显式指定 preset 时才读取参考配乐；不改变既有项目的默认音乐。
export async function resolveBgmArgs(args, skillDir) {
  const presetId = args["bgm-preset"];
  if (!presetId) return args;
  for (const key of ["bgm", "bgm-title", "bgm-source", "bgm-license"]) {
    if (args[key]) throw new Error(`--bgm-preset cannot be combined with --${key}`);
  }
  const directory = path.join(skillDir, "assets", "bgm");
  const catalog = JSON.parse(await readFile(path.join(directory, "catalog.json"), "utf8"));
  if (!Object.hasOwn(catalog.presets || {}, presetId)) throw new Error(`Unknown BGM preset: ${presetId}`);
  const preset = catalog.presets[presetId];
  const file = path.resolve(directory, preset.file);
  if (!file.startsWith(`${directory}${path.sep}`)) throw new Error("BGM preset escapes the asset directory");
  const digest = createHash("sha256").update(await readFile(file)).digest("hex");
  if (digest !== preset.sha256) throw new Error(`BGM preset hash mismatch: ${presetId}`);
  return {
    ...args,
    bgm: file,
    "bgm-title": preset.title,
    "bgm-source": preset.source,
    "bgm-license": preset.license,
    bgmPresetMetadata: {
      id: presetId,
      rightsStatus: preset.rightsStatus,
      vocalReview: preset.vocalReview,
      referenceSha256: preset.referenceSha256,
      sourceDurationSeconds: preset.durationSeconds,
    },
  };
}
