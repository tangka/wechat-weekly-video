import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';

const FPS = 30;
const text = value => typeof value === 'string' && value.trim().length > 0;
const chars = value => Array.from(value || '').length;

function keys(value, allowed, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label} must be an object`);
  for (const key of Object.keys(value)) if (!allowed.includes(key)) throw new Error(`Unknown ${label} field: ${key}`);
}

// 只保存当前制作需要的字段；明确的静态画面或统一正文不被默认动画覆盖。
export function validateBrief(brief) {
  keys(
    brief,
    [
      'version',
      'template',
      'userInstructions',
      'titleLines',
      'duration',
      'brand',
      'cover',
      'sources',
      'bgm',
      'captionMode',
      'body',
      'motion',
    ],
    'brief'
  );
  if (brief.version !== 1 || brief.template !== 'split-overlay')
    throw new Error('brief requires version 1 and template split-overlay');
  if (!Array.isArray(brief.userInstructions) || !brief.userInstructions.length || !brief.userInstructions.every(text))
    throw new Error("Preserve the user's current instructions in userInstructions");
  if (
    !Array.isArray(brief.titleLines) ||
    brief.titleLines.length < 1 ||
    brief.titleLines.length > 3 ||
    brief.titleLines.some(line => !text(line) || chars(line) > 18)
  )
    throw new Error('Provide 1–3 title lines, each at most 18 characters');
  const duration = brief.duration ?? 10;
  if (
    !Number.isFinite(duration) ||
    duration < 6 ||
    duration > 12 ||
    Math.abs(duration * FPS - Math.round(duration * FPS)) > 1e-6
  )
    throw new Error('duration must be 6–12 seconds on a 30fps frame boundary');
  const mode = brief.captionMode ?? 'per-scene';
  if (!['per-scene', 'global'].includes(mode)) throw new Error('captionMode must be per-scene or global');
  if (mode === 'global' ? !text(brief.body) || chars(brief.body) > 110 : brief.body !== undefined)
    throw new Error('global requires body (1–110 characters); per-scene forbids a global body');
  if (![undefined, 'all', 'static'].includes(brief.motion)) throw new Error('motion must be all or static');
  if (brief.cover !== undefined) {
    keys(brief.cover, ['image', 'duration', 'motion'], 'cover');
    if (!text(brief.cover.image)) throw new Error('cover.image is required');
    const coverDuration = brief.cover.duration ?? 1;
    if (
      !Number.isFinite(coverDuration) ||
      coverDuration < 0.6 ||
      coverDuration > 2 ||
      Math.abs(coverDuration * FPS - Math.round(coverDuration * FPS)) > 1e-6
    )
      throw new Error('cover.duration must be 0.6–2 seconds on a frame boundary');
    if (![undefined, 'all', 'static'].includes(brief.cover.motion))
      throw new Error('cover.motion must be all or static');
  }
  if (!Array.isArray(brief.sources) || brief.sources.length < 2 || brief.sources.length > 5)
    throw new Error('Provide 2–5 different source images');
  const ids = new Set();
  for (const source of brief.sources) {
    keys(source, ['image', 'sourceId', 'caption', 'evidence', 'motion'], 'source');
    if (!text(source.image) || !text(source.sourceId) || ids.has(source.sourceId))
      throw new Error('Each source needs an image and unique sourceId');
    ids.add(source.sourceId);
    if (!text(source.evidence)) throw new Error(`Source ${source.sourceId} needs evidence for caption review`);
    if (
      mode === 'per-scene' &&
      (!text(source.caption) || chars(source.caption) > 60 || source.caption.split('\n').length > 2)
    )
      throw new Error(`Source ${source.sourceId} needs a caption (1–60 characters, at most 2 lines)`);
    if (mode === 'global' && source.caption !== undefined)
      throw new Error('global body and per-source captions cannot be mixed');
    if (![undefined, 'all', 'static'].includes(source.motion)) throw new Error('source.motion must be all or static');
  }
  keys(brief.bgm, ['file', 'title', 'source', 'license', 'start'], 'bgm');
  if (![brief.bgm.file, brief.bgm.title, brief.bgm.source, brief.bgm.license].every(text))
    throw new Error('bgm needs file, title, source and license');
  if (!Number.isFinite(brief.bgm.start ?? 0) || (brief.bgm.start ?? 0) < 0)
    throw new Error('bgm.start must be non-negative');
  return brief;
}

export function scenesFor(brief, images, coverImage) {
  validateBrief(brief);
  const frames = Math.round((brief.duration ?? 10) * FPS);
  const coverFrames = brief.cover ? Math.round((brief.cover.duration ?? 1) * FPS) : 0;
  const sourceFrames = frames - coverFrames;
  const scenes = [];
  if (brief.cover)
    scenes.push({
      id: 'cover',
      role: 'cover',
      image: coverImage,
      caption: '',
      evidence: '用户选定的封面',
      startFrame: 0,
      durationFrames: coverFrames,
      motion: brief.cover.motion ?? brief.motion ?? 'all',
    });
  brief.sources.forEach((source, index) => {
    const startFrame = coverFrames + Math.round((index * sourceFrames) / brief.sources.length);
    const endFrame = coverFrames + Math.round(((index + 1) * sourceFrames) / brief.sources.length);
    const motion = source.motion ?? brief.motion ?? 'all';
    if (endFrame - startFrame - (motion === 'all' ? 9 : 0) < 45)
      throw new Error(
        'Source clear hold is below 1.5 seconds; reduce sources or increase duration (including the cover)'
      );
    scenes.push({
      id: `scene-${String(index + 1).padStart(2, '0')}`,
      role: 'source',
      image: images[index],
      sourceId: source.sourceId,
      caption: brief.captionMode === 'global' ? brief.body : source.caption,
      evidence: source.evidence,
      startFrame,
      durationFrames: endFrame - startFrame,
      motion,
    });
  });
  return scenes;
}

export async function loadBriefArgs(args) {
  if (!args.brief) return args;
  if (Object.keys(args).some(key => !['brief', 'out'].includes(key)))
    throw new Error('Use --brief with --out only; edit the brief instead of conflicting command-line overrides');
  const filename = path.resolve(args.brief);
  const brief = validateBrief(JSON.parse(await readFile(filename, 'utf8')));
  const resolve = file => path.resolve(path.dirname(filename), file);
  brief.sources = brief.sources.map(source => ({ ...source, image: resolve(source.image) }));
  brief.bgm.file = resolve(brief.bgm.file);
  if (brief.cover) brief.cover.image = resolve(brief.cover.image);
  // 在输出目录产生之前计算时长，防止半成品目录掩盖缺失要求。
  scenesFor(
    brief,
    brief.sources.map(source => source.image),
    brief.cover?.image
  );
  return {
    out: args.out,
    template: 'split-overlay',
    sceneBrief: brief,
    'title-line': brief.titleLines,
    image: brief.sources.map(source => source.image),
    'source-id': brief.sources.map(source => source.sourceId),
    bgm: brief.bgm.file,
    'bgm-title': brief.bgm.title,
    'bgm-source': brief.bgm.source,
    'bgm-license': brief.bgm.license,
    'bgm-start': brief.bgm.start ?? 0,
    duration: brief.duration ?? 10,
    brand: brief.brand,
  };
}

// 图片和正文共享同一个定时section；审阅证据与渲染文件变更均需重新核对。
export function validateSceneContract(config, brief, manifest, html, expectedHtml) {
  const errors = [];
  try {
    if (config.briefSha256 !== createHash('sha256').update(JSON.stringify(brief)).digest('hex'))
      errors.push('Production brief changed; regenerate the project and repeat review');
    const expected = scenesFor(brief, config.images, config.cover?.image);
    if (JSON.stringify(config.scenes) !== JSON.stringify(expected))
      errors.push('Scene timing/source/caption/motion differs from production brief');
    if (
      config.duration !== (brief.duration ?? 10) ||
      JSON.stringify(config.titleLines) !== JSON.stringify(brief.titleLines)
    )
      errors.push('Title or duration differs from production brief');
    if (Boolean(config.cover) !== Boolean(brief.cover))
      errors.push('Requested cover is missing or an unrequested cover was inserted');
    if (
      manifest.bgm?.title !== brief.bgm.title ||
      manifest.bgm?.source !== brief.bgm.source ||
      manifest.bgm?.license !== brief.bgm.license ||
      config.bgmPlayback?.sourceStartSeconds !== (brief.bgm.start ?? 0)
    )
      errors.push('BGM differs from production brief');
    brief.sources.forEach((source, i) => {
      if (manifest.images?.[i]?.sourceId !== source.sourceId)
        errors.push(`Source provenance differs from brief at ${i + 1}`);
    });
    if (html !== expectedHtml)
      errors.push('Composition differs from the scene contract; regenerate from the brief before rendering');
  } catch (error) {
    errors.push(error.message);
  }
  return errors;
}
