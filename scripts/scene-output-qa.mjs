import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const DEFAULT_LIMITS = { normalizedMeanAbsoluteDifference: 0.0015, changedPixelFraction: 0.01, pixelDelta: 4 };
// 短窗仅检测停滞：平均灰度差至少0.1275（归一化为0.0005），且至少0.2%的像素变化≥2级。
// 窗口最长0.4秒；全段运动强度另查。阈值固定，不能由选题配置降低。
const CLEAR_WINDOW_LIMITS = { normalizedMeanAbsoluteDifference: 0.0005, changedPixelFraction: 0.002, pixelDelta: 2 };

function requireValue(value, message) {
  if (!value) throw new Error(message);
}

async function command(binary, args, bytes = false) {
  return exec(binary, args, { encoding: bytes ? 'buffer' : 'utf8', maxBuffer: 64 * 1024 * 1024 });
}

async function ffmpeg(args, bytes = false) {
  return command('ffmpeg', ['-hide_banner', '-nostdin', ...args], bytes);
}

async function probe(file, entries, extra = []) {
  const { stdout } = await command('ffprobe', ['-v', 'error', ...extra, '-show_entries', entries, '-of', 'json', file]);
  return JSON.parse(stdout);
}

async function fileHash(file) {
  return createHash('sha256').update(await readFile(file)).digest('hex');
}

function fraction(value) {
  const [a, b = 1] = String(value).split('/').map(Number);
  return a / b;
}

function buildPlan(projectDir, config) {
  requireValue(config?.schemaVersion === 2, 'scene output QA requires config.schemaVersion=2');
  const { width, height, fps } = config;
  requireValue(Number.isInteger(width) && width > 0 && Number.isInteger(height) && height > 0, 'config.width and config.height must be positive integers');
  requireValue(fps === 30, 'scene output QA requires config.fps=30');
  requireValue(Array.isArray(config.scenes) && config.scenes.length > 0, 'config.scenes must not be empty');
  const options = config.sceneOutputQa ?? {};
  const roi = options.roi ?? {
    x: Math.round(width / 15), y: Math.round(height / 15),
    width: Math.round(width * 13 / 15), height: Math.round(height * 13 / 30),
  };
  const titleTop = options.titleTop ?? Math.floor(height * 0.54);
  const captionTop = options.captionTop ?? Math.floor(height * 0.65);
  for (const key of ['x', 'y', 'width', 'height']) requireValue(Number.isInteger(roi[key]), `ROI ${key} must be an integer`);
  requireValue(roi.x >= 0 && roi.y >= 0 && roi.width > 0 && roi.height > 0
    && roi.x + roi.width <= width && roi.y + roi.height <= height, 'ROI must lie inside the picture');
  requireValue(Number.isFinite(titleTop) && Number.isFinite(captionTop)
    && titleTop > 0 && captionTop > 0 && titleTop <= height && captionTop <= height
    && roi.y + roi.height <= Math.min(titleTop, captionTop), 'Upper-picture ROI must exclude title and caption regions');
  const thumbnailWidth = options.thumbnailWidth ?? Math.min(width, 360);
  requireValue(Number.isInteger(thumbnailWidth) && thumbnailWidth > 0 && thumbnailWidth <= width, 'Invalid QA thumbnail width');
  const thumbnail = { width: thumbnailWidth, height: Math.round(height * thumbnailWidth / width) };
  requireValue(options.motionThresholds === undefined && options.rollingThresholds === undefined,
    'Motion thresholds are fixed by the template and cannot be overridden');
  const limits = { ...DEFAULT_LIMITS };
  const ids = new Set();
  let totalFrames = 0;
  const scenes = config.scenes.map(scene => {
    requireValue(typeof scene.id === 'string' && /^[a-zA-Z0-9_-]+$/.test(scene.id) && !ids.has(scene.id), 'Scene IDs must be unique safe filenames');
    ids.add(scene.id);
    requireValue(['cover', 'source'].includes(scene.role), `Invalid role for ${scene.id}`);
    requireValue(['all', 'static'].includes(scene.motion), `Explicit motion mode required for ${scene.id}`);
    const minimumFrames = Math.ceil(fps * (scene.role === 'cover' ? 0.6 : scene.motion === 'all' ? 1.8 : 1.5));
    requireValue(Number.isInteger(scene.startFrame) && scene.startFrame === totalFrames
      && Number.isInteger(scene.durationFrames) && scene.durationFrames >= minimumFrames,
    `Scenes must be contiguous; ${scene.role} ${scene.id} requires at least ${minimumFrames} frames`);
    requireValue(typeof scene.image === 'string' && scene.image.length > 0 && !/^[a-z]+:\/\//i.test(scene.image), `Local image required for ${scene.id}`);
    requireValue(scene.role === 'cover' || typeof scene.sourceId === 'string' && scene.sourceId.length > 0, `sourceId required for ${scene.id}`);
    requireValue(Object.hasOwn(scene, 'caption') && Object.hasOwn(scene, 'evidence'), `caption and evidence fields required for ${scene.id}`);
    totalFrames += scene.durationFrames;
    return {
      ...scene, imagePath: path.resolve(projectDir, scene.image),
      sampleFrames: [scene.startFrame + 3, scene.startFrame + 12, totalFrames - 2],
    };
  });
  if (config.duration !== undefined) requireValue(Math.abs(config.duration - totalFrames / fps) < 0.00001, 'config.duration disagrees with scene frames');
  return { width, height, fps, totalFrames, duration: totalFrames / fps, roi, titleTop, captionTop, thumbnail, limits, scenes };
}

function roiBounds(plan) {
  const { thumbnail, roi, width, height } = plan;
  const x = Math.ceil(roi.x * thumbnail.width / width);
  const y = Math.ceil(roi.y * thumbnail.height / height);
  const right = Math.floor((roi.x + roi.width) * thumbnail.width / width);
  const bottom = Math.floor((roi.y + roi.height) * thumbnail.height / height);
  requireValue(right - x >= 4 && bottom - y >= 4, 'QA ROI is too small after thumbnail scaling');
  return { x, y, right, bottom, width: right - x, height: bottom - y };
}

function pixelsInRoi(frame, plan) {
  const { thumbnail } = plan;
  requireValue(frame.length === thumbnail.width * thumbnail.height, 'Unexpected decoded thumbnail size');
  const { x, y, right, bottom } = roiBounds(plan);
  const region = Buffer.alloc((right - x) * (bottom - y));
  for (let row = y; row < bottom; row += 1) {
    frame.copy(region, (row - y) * (right - x), row * thumbnail.width + x, row * thumbnail.width + right);
  }
  return region;
}

function difference(a, b, limits) {
  requireValue(a.length === b.length && a.length > 0, 'Mismatched image buffers');
  let sum = 0;
  let changed = 0;
  for (let i = 0; i < a.length; i += 1) {
    const delta = Math.abs(a[i] - b[i]);
    sum += delta;
    if (delta >= limits.pixelDelta) changed += 1;
  }
  const metrics = { normalizedMeanAbsoluteDifference: sum / a.length / 255, changedPixelFraction: changed / a.length };
  return { ...metrics, motionDetected: metrics.normalizedMeanAbsoluteDifference >= limits.normalizedMeanAbsoluteDifference
    && metrics.changedPixelFraction >= limits.changedPixelFraction };
}

async function clearStageMotion(output, scene, plan) {
  const startFrame = scene.startFrame + Math.round(0.3 * plan.fps);
  const endFrame = scene.startFrame + scene.durationFrames;
  const frameCount = endFrame - startFrame;
  const bounds = roiBounds(plan);
  const filter = `trim=start_frame=${startFrame}:end_frame=${endFrame},setpts=PTS-STARTPTS,scale=${plan.thumbnail.width}:${plan.thumbnail.height}:flags=area,format=gray,crop=${bounds.width}:${bounds.height}:${bounds.x}:${bounds.y}`;
  const { stdout } = await ffmpeg(['-v', 'error', '-i', output, '-an', '-vf', filter, '-fps_mode', 'passthrough', '-f', 'rawvideo', '-'], true);
  const frameBytes = bounds.width * bounds.height;
  requireValue(stdout.length === frameCount * frameBytes, `Incomplete clear-stage ROI decode for ${scene.id}`);
  // 每帧起一个滑窗；短封面缩短窗口，但最后两帧仍分别作为窗口终点。
  const span = Math.min(Math.round(0.4 * plan.fps), frameCount - 2);
  requireValue(span >= Math.round(0.2 * plan.fps), `Clear-stage motion window is too short for ${scene.id}`);
  const windows = [];
  for (let offset = 0; offset + span < frameCount; offset += 1) {
    const a = stdout.subarray(offset * frameBytes, (offset + 1) * frameBytes);
    const b = stdout.subarray((offset + span) * frameBytes, (offset + span + 1) * frameBytes);
    windows.push({ fromFrame: startFrame + offset, toFrame: startFrame + offset + span, ...difference(a, b, CLEAR_WINDOW_LIMITS) });
  }
  return {
    startFrame, endFrameExclusive: endFrame, decodedFrames: frameCount, windowSpanFrames: span,
    windowDurationSeconds: span / plan.fps, thresholds: { ...CLEAR_WINDOW_LIMITS },
    lastTwoFramesIncluded: [endFrame - 2, endFrame - 1],
    requirement: scene.motion === 'all' ? 'required' : 'explicit-static-exception',
    failedWindows: windows.filter(window => !window.motionDetected).length, windows,
  };
}

function reviewTemplate(report) {
  return {
    schemaVersion: 1, status: 'pending', reviewer: null, reviewedAt: null,
    output: report.output, outputSha256: report.outputSha256 ?? null, configSha256: report.configSha256,
    machineReport: report.reportPath,
    scenes: report.scenes.map(scene => ({
      id: scene.id, role: scene.role, sourceId: scene.sourceId, sourceSha256: scene.sourceSha256 ?? null, caption: scene.caption,
      evidence: scene.evidence, image: scene.image, imagePath: scene.imagePath,
      frames: scene.samples.map(sample => sample.file),
      captionMatches: null, readable: null, visualMotionMatches: null, note: '',
      sourceAndCaptionMatch: 'pending', evidenceSupportsCopy: 'pending', framingAndOverlays: 'pending',
    })),
    playback: { completed: false, note: '' },
    listening: { status: 'pending', continuityAndVolume: 'pending', voiceContent: 'pending', notes: '' },
    note: 'Machine checks do not establish source identity, factual correctness, readable framing, music rights or a completed listening review.',
  };
}

/** 仅解码验收，不渲染、不封装、不处理音轨，也不把人工审阅标为完成。 */
export async function validateSceneOutput(projectDir, output, config) {
  projectDir = path.resolve(projectDir);
  const plan = buildPlan(projectDir, config);
  output = path.resolve(projectDir, output);
  const qaDir = path.join(projectDir, 'qa');
  const frameDir = path.join(qaDir, 'scenes');
  await mkdir(frameDir, { recursive: true });
  const reportPath = path.join(qaDir, 'scene-output-qa.json');
  const templatePath = path.join(qaDir, 'scene-review.template.json');
  const report = {
    schemaVersion: 1, configSchemaVersion: 2, ok: false, generatedAt: new Date().toISOString(), output, reportPath,
    configSha256: createHash('sha256').update(JSON.stringify(config)).digest('hex'),
    expected: { width: plan.width, height: plan.height, fps: plan.fps, frames: plan.totalFrames, duration: plan.duration },
    machineChecks: { status: 'running', failures: [], completeDecode: false },
    motionPolicy: { roi: plan.roi, titleTop: plan.titleTop, captionTop: plan.captionTop, thumbnail: plan.thumbnail,
      thresholds: plan.limits, thresholdsOverridable: false, captionPixelsExcluded: true,
      sampleOffsets: [3, 12, -2], clearStartSeconds: 0.3, rollingWindowSeconds: 0.4,
      rollingThresholds: { ...CLEAR_WINDOW_LIMITS }, rollingPurpose: 'Detect long static intervals; full-span strength checks remain separate.' },
    scenes: plan.scenes.map(scene => ({
      id: scene.id, role: scene.role, image: scene.image, imagePath: scene.imagePath, sourceId: scene.sourceId ?? null,
      caption: scene.caption, evidence: scene.evidence, startFrame: scene.startFrame, durationFrames: scene.durationFrames,
      motion: scene.motion, samples: [], adjacentComparisons: [],
    })),
    manualReview: { status: 'pending', required: true, templatePath,
      visualSemantics: 'pending', listening: 'pending', automaticallyApproved: false },
  };
  const fail = (code, message) => report.machineChecks.failures.push({ code, message });
  try {
    report.outputSha256 = await fileHash(output);
    const metadata = await probe(output, 'format=duration:stream=codec_type,width,height,r_frame_rate,time_base,duration,start_time');
    const videos = metadata.streams.filter(stream => stream.codec_type === 'video');
    requireValue(videos.length === 1, 'Expected exactly one video stream');
    const video = videos[0];
    requireValue(video.width === plan.width && video.height === plan.height && fraction(video.r_frame_rate) === plan.fps, 'Output dimensions or fps disagree with config');
    const tolerance = Math.max(0.00001, fraction(video.time_base) / 2 + 0.000001);
    requireValue(Math.abs(Number(video.duration) - plan.duration) <= tolerance
      && Math.abs(Number(video.start_time)) <= tolerance, 'Output video duration or start timestamp disagrees with scene frames');
    const frames = (await probe(output, 'frame=best_effort_timestamp_time', ['-select_streams', 'v:0', '-show_frames'])).frames ?? [];
    requireValue(frames.length === plan.totalFrames, `Expected ${plan.totalFrames} decoded frames; found ${frames.length}`);
    const badFrames = frames.flatMap((frame, i) => Math.abs(Number(frame.best_effort_timestamp_time) - i / plan.fps) <= tolerance ? [] : [i]);
    requireValue(badFrames.length === 0, `Non-contiguous video PTS at frame(s): ${badFrames.slice(0, 10).join(', ')}`);
    report.machineChecks.frameTimestamps = { verified: frames.length, toleranceSeconds: tolerance, first: 0, last: (frames.length - 1) / plan.fps };
    await ffmpeg(['-v', 'error', '-xerror', '-err_detect', 'explode', '-i', output, '-map', '0:v:0', '-map', '0:a?', '-f', 'null', '-']);
    report.machineChecks.completeDecode = true;
    const minimumBlackDuration = 0.5 / plan.fps;
    const { stderr: blackLog } = await ffmpeg(['-i', output, '-an', '-vf', `blackdetect=d=${minimumBlackDuration}:pix_th=0.03:pic_th=0.98`, '-f', 'null', '-']);
    const blackStarts = [...blackLog.matchAll(/black_start:([\d.]+)/g)].map(match => Number(match[1]));
    report.machineChecks.blackFrames = { allFramesScanned: frames.length, minimumDurationSeconds: minimumBlackDuration, starts: blackStarts };
    if (blackStarts.length) fail('black_frames', `Black frame interval(s) at ${blackStarts.join(', ')} seconds`);

    for (const [index, scene] of plan.scenes.entries()) {
      const sceneReport = report.scenes[index];
      sceneReport.sourceSha256 = await fileHash(scene.imagePath);
      const samples = [];
      for (const [sampleIndex, frame] of scene.sampleFrames.entries()) {
        const file = path.join(frameDir, `${String(index).padStart(2, '0')}-${scene.id}-${sampleIndex + 1}-frame-${String(frame).padStart(4, '0')}.png`);
        await ffmpeg(['-v', 'error', '-y', '-i', output, '-vf', `select=eq(n\\,${frame})`, '-frames:v', '1', file]);
        const { stdout: gray } = await ffmpeg(['-v', 'error', '-i', file, '-vf', `scale=${plan.thumbnail.width}:${plan.thumbnail.height}:flags=area,format=gray`, '-frames:v', '1', '-f', 'rawvideo', '-'], true);
        samples.push({ frame, time: frame / plan.fps, file, gray, roi: pixelsInRoi(gray, plan) });
      }
      sceneReport.samples = samples.map(({ frame, time, file }) => ({ frame, time, file }));
      sceneReport.adjacentComparisons = samples.slice(1).map((sample, pairIndex) => {
        const previous = samples[pairIndex];
        const upperPicture = difference(previous.roi, sample.roi, plan.limits);
        const phase = pairIndex === 0 ? 'entrance-to-clear' : 'sustained-push';
        if (scene.motion === 'all' && !upperPicture.motionDetected) fail('missing_picture_motion', `${scene.id}: no upper-picture motion during ${phase}`);
        return { fromFrame: previous.frame, toFrame: sample.frame, phase,
          fullFrame: difference(previous.gray, sample.gray, plan.limits), upperPicture,
          requirement: scene.motion === 'all' ? 'required' : 'explicit-static-exception' };
      });
      sceneReport.clearStageMotion = await clearStageMotion(output, scene, plan);
      if (scene.motion === 'all' && sceneReport.clearStageMotion.failedWindows) {
        fail('interrupted_picture_motion', `${scene.id}: upper picture stayed static in ${sceneReport.clearStageMotion.failedWindows}/${sceneReport.clearStageMotion.windows.length} clear-stage windows`);
      }
    }
  } catch (error) {
    fail('validation_error', error.message);
  }
  report.machineChecks.status = report.machineChecks.failures.length ? 'failed' : 'passed';
  report.ok = report.machineChecks.status === 'passed';
  await writeFile(reportPath, JSON.stringify(report, null, 2) + '\n');
  // 只更新待填模板，不覆盖已完成的人工审阅文件。
  await writeFile(templatePath, JSON.stringify(reviewTemplate(report), null, 2) + '\n');
  if (report.machineChecks.status === 'failed') {
    const error = new Error(report.machineChecks.failures.map(item => item.message).join('\n'));
    error.name = 'SceneOutputValidationError';
    error.report = report;
    throw error;
  }
  return report;
}
