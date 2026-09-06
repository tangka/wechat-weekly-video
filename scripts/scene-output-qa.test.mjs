import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { validateSceneOutput } from './scene-output-qa.mjs';

const exec = promisify(execFile);
let root;
const clips = {};

function config(motion = 'all') {
  return {
    schemaVersion: 2, width: 120, height: 160, fps: 30,
    scenes: [{ id: 'first-source', role: 'source', image: 'source.png', sourceId: 'fixture-source-1',
      caption: ['Fixture title', 'Fixture score'], evidence: { statement: 'test evidence', source: 'fixture-source-1' },
      startFrame: 0, durationFrames: 60, motion }],
  };
}

async function project(name) {
  const dir = path.join(root, name);
  await mkdir(dir);
  await writeFile(path.join(dir, 'source.png'), await readFile(path.join(root, 'source.png')));
  return dir;
}

async function fixture(name, lum, frames = 60) {
  const file = path.join(root, `${name}.mp4`);
  await exec('ffmpeg', ['-hide_banner', '-v', 'error', '-y', '-f', 'lavfi', '-i', `color=c=gray:s=120x160:r=30:d=${frames / 30}`,
    '-vf', `geq=lum='${lum}':cb=128:cr=128`, '-an', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '16', '-pix_fmt', 'yuv420p', file]);
  clips[name] = file;
}

before(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'scene-output-qa-test-'));
  await exec('ffmpeg', ['-hide_banner', '-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=gray:s=120x160', '-frames:v', '1', path.join(root, 'source.png')]);
  await fixture('moving', 'if(between(X,mod(N*2,80)+10,mod(N*2,80)+25)*between(Y,20,65),230,60)');
  await fixture('static', '80');
  await fixture('captions-only', 'if(gte(Y,110),mod(X+N*8,200)+30,80)');
  await fixture('entrance-only', 'if(between(X,min(N,12)*2+10,min(N,12)*2+25)*between(Y,20,65),230,60)');
  await fixture('single-black-frame', 'if(eq(N,20),0,80)');
  await fixture('two-jumps', 'if(between(X,if(lt(N,10),10,if(lt(N,57),35,65)),if(lt(N,10),25,if(lt(N,57),50,80)))*between(Y,20,65),230,60)');
  await fixture('short-cover', 'if(between(X,N*2+10,N*2+25)*between(Y,20,65),230,60)', 18);
  await fixture('two-scene-static', '80', 90);
  await fixture('short-static-source', '80', 45);
  clips['moving-with-audio'] = path.join(root, 'moving-with-audio.mp4');
  await exec('ffmpeg', ['-hide_banner', '-v', 'error', '-y', '-i', clips.moving, '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2',
    '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'copy', '-c:a', 'aac', clips['moving-with-audio']]);
});

after(async () => {
  if (root) await rm(root, { recursive: true, force: true });
});

test('real upper-picture motion passes and all decoded frame timestamps are checked', async () => {
  const dir = await project('motion-pass');
  const report = await validateSceneOutput(dir, clips.moving, config());
  assert.equal(report.machineChecks.status, 'passed');
  assert.equal(report.ok, true);
  assert.equal(report.machineChecks.frameTimestamps.verified, 60);
  assert.equal(report.machineChecks.completeDecode, true);
  assert.equal(report.configSha256, createHash('sha256').update(JSON.stringify(config())).digest('hex'));
  assert.equal(report.machineChecks.blackFrames.allFramesScanned, 60);
  assert.deepEqual(report.scenes[0].samples.map(sample => sample.frame), [3, 12, 58]);
  assert.ok(report.scenes[0].adjacentComparisons.every(pair => pair.upperPicture.motionDetected));
  assert.equal(report.scenes[0].clearStageMotion.decodedFrames, 51);
  assert.equal(report.scenes[0].clearStageMotion.failedWindows, 0);
  assert.equal(report.scenes[0].clearStageMotion.thresholds.normalizedMeanAbsoluteDifference, 0.0005);
  assert.deepEqual(report.scenes[0].clearStageMotion.lastTwoFramesIncluded, [58, 59]);
  for (const sample of report.scenes[0].samples) assert.ok((await readFile(sample.file)).length > 0);
});

test('report retains scene provenance and creates only a pending manual review template', async () => {
  const dir = await project('manual-review');
  const report = await validateSceneOutput(dir, clips.moving, config());
  const scene = report.scenes[0];
  assert.equal(scene.sourceId, 'fixture-source-1');
  assert.deepEqual(scene.caption, config().scenes[0].caption);
  assert.deepEqual(scene.evidence, config().scenes[0].evidence);
  assert.equal(scene.imagePath, path.join(dir, 'source.png'));
  assert.match(scene.sourceSha256, /^[a-f0-9]{64}$/);
  assert.equal(report.manualReview.status, 'pending');
  assert.equal(report.manualReview.automaticallyApproved, false);
  const template = JSON.parse(await readFile(report.manualReview.templatePath, 'utf8'));
  assert.equal(template.status, 'pending');
  assert.equal(template.scenes[0].evidenceSupportsCopy, 'pending');
  assert.equal(template.scenes[0].sourceSha256, scene.sourceSha256);
  assert.equal(template.scenes[0].captionMatches, null);
  assert.equal(template.scenes[0].readable, null);
  assert.equal(template.scenes[0].visualMotionMatches, null);
  assert.equal(template.playback.completed, false);
  assert.equal(template.listening.status, 'pending');
  assert.equal(template.reviewer, null);
  assert.equal(template.outputSha256, report.outputSha256);
});

test('caption-only changes cannot satisfy either upper-picture motion phase', async () => {
  const dir = await project('captions-fail');
  await assert.rejects(validateSceneOutput(dir, clips['captions-only'], config()), error => {
    const pairs = error.report.scenes[0].adjacentComparisons;
    assert.ok(pairs.every(pair => pair.fullFrame.motionDetected));
    assert.ok(pairs.every(pair => !pair.upperPicture.motionDetected));
    assert.equal(error.report.machineChecks.failures.filter(item => item.code === 'missing_picture_motion').length, 2);
    return true;
  });
  const report = JSON.parse(await readFile(path.join(dir, 'qa/scene-output-qa.json'), 'utf8'));
  assert.equal(report.machineChecks.status, 'failed');
  assert.equal(report.manualReview.status, 'pending');
});

test('entrance movement alone does not satisfy sustained push', async () => {
  const dir = await project('entrance-fail');
  await assert.rejects(validateSceneOutput(dir, clips['entrance-only'], config()), error => {
    const pairs = error.report.scenes[0].adjacentComparisons;
    assert.equal(pairs[0].upperPicture.motionDetected, true);
    assert.equal(pairs[1].upperPicture.motionDetected, false);
    assert.match(error.message, /sustained-push/);
    return true;
  });
});

test('two jumps at frame 10 and 57 cannot impersonate sustained picture motion', async () => {
  await assert.rejects(validateSceneOutput(await project('two-jumps-fail'), clips['two-jumps'], config()), error => {
    const scene = error.report.scenes[0];
    assert.ok(scene.adjacentComparisons.every(pair => pair.upperPicture.motionDetected));
    assert.ok(scene.clearStageMotion.failedWindows > 0);
    assert.ok(scene.clearStageMotion.windows.some(window => window.fromFrame >= 10 && window.toFrame <= 56 && !window.motionDetected));
    assert.ok(error.report.machineChecks.failures.some(item => item.code === 'interrupted_picture_motion'));
    return true;
  });
});

test('minimum 18-frame moving cover has a valid clear-stage window including both final frames', async () => {
  const input = config();
  Object.assign(input.scenes[0], { id: 'cover', role: 'cover', sourceId: null, caption: null, evidence: null, durationFrames: 18 });
  const report = await validateSceneOutput(await project('short-cover-pass'), clips['short-cover'], input);
  const stage = report.scenes[0].clearStageMotion;
  assert.equal(report.ok, true);
  assert.equal(stage.startFrame, 9);
  assert.equal(stage.decodedFrames, 9);
  assert.equal(stage.failedWindows, 0);
  assert.deepEqual(stage.windows.map(window => window.toFrame), [16, 17]);
});

test('ROI trimming never pads the clear interval with duplicated leading frames in an audiovisual input', async () => {
  const report = await validateSceneOutput(await project('audio-present'), clips['moving-with-audio'], config());
  assert.equal(report.scenes[0].clearStageMotion.decodedFrames, 51);
  assert.equal(report.scenes[0].clearStageMotion.windows.at(-1).toFrame, 59);
});

test('explicit static source supports the production minimum of 45 frames', async () => {
  const input = config('static');
  input.scenes[0].durationFrames = 45;
  const report = await validateSceneOutput(await project('short-static-source'), clips['short-static-source'], input);
  assert.equal(report.ok, true);
  assert.equal(report.expected.frames, 45);
});

test('static source fails all-motion but passes an explicit static exception', async () => {
  await assert.rejects(validateSceneOutput(await project('static-fail'), clips.static, config()), /no upper-picture motion/);
  const report = await validateSceneOutput(await project('static-pass'), clips.static, config('static'));
  assert.equal(report.machineChecks.status, 'passed');
  assert.ok(report.scenes[0].adjacentComparisons.every(pair => pair.requirement === 'explicit-static-exception'));
});

test('single black frame outside all sample points is detected by the full-video scan', async () => {
  await assert.rejects(validateSceneOutput(await project('black-fail'), clips['single-black-frame'], config('static')), error => {
    assert.ok(error.report.machineChecks.failures.some(item => item.code === 'black_frames'));
    assert.equal(error.report.machineChecks.blackFrames.allFramesScanned, 60);
    assert.ok(error.report.machineChecks.blackFrames.starts.some(time => Math.abs(time - 20 / 30) < 0.00001));
    assert.deepEqual(error.report.scenes[0].samples.map(sample => sample.frame), [3, 12, 58]);
    return true;
  });
});

test('duration and sample windows derive from every configured scene, not a fixed runtime', async () => {
  const input = config('static');
  input.scenes = [{ ...input.scenes[0], id: 'intro', role: 'cover', sourceId: null, caption: null, evidence: null, durationFrames: 30 },
    { ...input.scenes[0], id: 'second', startFrame: 30, durationFrames: 60 }];
  const report = await validateSceneOutput(await project('two-scenes'), clips['two-scene-static'], input);
  assert.equal(report.expected.duration, 3);
  assert.equal(report.expected.frames, 90);
  assert.deepEqual(report.scenes.map(scene => scene.samples.map(sample => sample.frame)), [[3, 12, 28], [33, 42, 88]]);
});

test('wrong output frame count fails and leaves machine failure separate from pending review', async () => {
  const input = config('static');
  input.scenes[0].durationFrames = 90;
  await assert.rejects(validateSceneOutput(await project('wrong-duration'), clips.static, input), error => {
    assert.equal(error.report.machineChecks.status, 'failed');
    assert.equal(error.report.manualReview.status, 'pending');
    assert.match(error.message, /duration|frames/);
    return true;
  });
});

test('invalid schema, missing motion, scene gaps and text-overlapping ROI are rejected', async () => {
  const dir = await project('invalid-contracts');
  await assert.rejects(validateSceneOutput(dir, clips.static, { ...config(), schemaVersion: 1 }), /schemaVersion=2/);
  const absentMotion = config();
  delete absentMotion.scenes[0].motion;
  await assert.rejects(validateSceneOutput(dir, clips.static, absentMotion), /motion mode/);
  const gap = config();
  gap.scenes[0].startFrame = 1;
  await assert.rejects(validateSceneOutput(dir, clips.static, gap), /contiguous/);
  const overlap = config();
  overlap.sceneOutputQa = { roi: { x: 0, y: 110, width: 100, height: 30 } };
  await assert.rejects(validateSceneOutput(dir, clips.static, overlap), /exclude title and caption/);
  const thresholds = config();
  thresholds.sceneOutputQa = { motionThresholds: { normalizedMeanAbsoluteDifference: 0.0000001 } };
  await assert.rejects(validateSceneOutput(dir, clips.static, thresholds), /cannot be overridden/);
  thresholds.sceneOutputQa = { rollingThresholds: { normalizedMeanAbsoluteDifference: 0.0000001 } };
  await assert.rejects(validateSceneOutput(dir, clips.static, thresholds), /cannot be overridden/);
  const shortCover = config();
  Object.assign(shortCover.scenes[0], { role: 'cover', durationFrames: 15 });
  await assert.rejects(validateSceneOutput(dir, clips.static, shortCover), /at least 18 frames/);
  const shortSource = config();
  shortSource.scenes[0].durationFrames = 53;
  await assert.rejects(validateSceneOutput(dir, clips.static, shortSource), /at least 54 frames/);
});

test('corrupt output cannot pass decode validation or acquire a passed manual review', async () => {
  const dir = await project('corrupt');
  const file = path.join(dir, 'bad.mp4');
  await writeFile(file, Buffer.from('invalid media fixture'));
  await assert.rejects(validateSceneOutput(dir, file, config('static')), error => {
    assert.equal(error.name, 'SceneOutputValidationError');
    assert.equal(error.report.machineChecks.completeDecode, false);
    assert.equal(error.report.machineChecks.status, 'failed');
    assert.equal(error.report.manualReview.status, 'pending');
    return true;
  });
});
