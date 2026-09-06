import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const skill = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const fixture = mkdtempSync(path.join(os.tmpdir(), 'silent-standard-regression-'));
const generator = path.join(skill, 'scripts/create-project.mjs');

function run(command, args) {
  const result = spawnSync(command, args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  if (result.error) throw result.error;
  return result;
}
function ffmpeg(args) {
  const result = run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args]);
  assert.equal(result.status, 0, result.stderr);
}
for (const color of ['red', 'blue'])
  ffmpeg(['-f', 'lavfi', '-i', `color=c=${color}:s=640x640`, '-frames:v', '1', path.join(fixture, `${color}.png`)]);
ffmpeg([
  '-f',
  'lavfi',
  '-i',
  'aevalsrc=0.08*sin(2*PI*(220*t+13*t*t)):s=48000:d=8',
  '-c:a',
  'pcm_s16le',
  path.join(fixture, 'track.wav'),
]);

function create(name, entrypoint = generator, extra = []) {
  const target = path.join(fixture, name);
  const result = run(process.execPath, [
    entrypoint,
    '--out',
    target,
    '--title-line',
    '旧模板回归',
    '--image',
    path.join(fixture, 'red.png'),
    '--source-id',
    'fixture:red',
    '--image',
    path.join(fixture, 'blue.png'),
    '--source-id',
    'fixture:blue',
    '--bgm',
    path.join(fixture, 'track.wav'),
    '--bgm-title',
    'Synthetic chirp',
    '--bgm-source',
    'test-fixture',
    '--bgm-license',
    'test-only',
    '--duration',
    '8',
    '--bullet',
    '旧模板保持不变',
    ...extra,
  ]);
  return { ...result, target };
}

test(
  'standard generated HTML, config, manifest and loop audio stay byte-identical',
  { skip: !process.env.SILENT_SIGNAL_BASELINE_SKILL },
  () => {
    const baseline = path.resolve(process.env.SILENT_SIGNAL_BASELINE_SKILL);
    const before = create('before', path.join(baseline, 'scripts/create-project.mjs'));
    const after = create('after');
    assert.equal(before.status, 0, before.stderr);
    assert.equal(after.status, 0, after.stderr);
    for (const relative of [
      'index.html',
      'video.config.json',
      'video.config.js',
      'source-manifest.json',
      'assets/bgm/background-loop.m4a',
    ])
      assert.deepEqual(
        readFileSync(path.join(after.target, relative)),
        readFileSync(path.join(before.target, relative)),
        relative
      );
    const validation = run(process.execPath, [
      path.join(after.target, 'scripts/validate-project.mjs'),
      '--project',
      after.target,
    ]);
    assert.equal(validation.status, 0, validation.stdout + validation.stderr);
    const oldFinalize = readFileSync(path.join(baseline, 'scripts/finalize-output.mjs'), 'utf8');
    const newFinalize = readFileSync(path.join(skill, 'scripts/finalize-output.mjs'), 'utf8');
    const normalizationStart = '  if (!continuousAudio) run(';
    const originalNormalization = oldFinalize.slice(
      oldFinalize.indexOf(normalizationStart),
      oldFinalize.indexOf('\n  const metadata = probe(output);')
    );
    assert.ok(newFinalize.includes(originalNormalization.trim()), 'standard loudnorm command changed');
  }
);

test('unknown, split-only and wrong-aspect arguments fail before output creation', () => {
  for (const [name, flags] of [
    ['unknown', ['--cover', 'missing.png']],
    ['misspelled', ['--duraton', '10']],
    ['split-body', ['--body', 'wrong branch']],
    ['wrong-aspect', ['--aspect', '9:16']],
    ['legacy-split', ['--template', 'split-overlay', '--body', 'missing scenes']],
  ]) {
    const result = create(name, generator, flags);
    assert.notEqual(result.status, 0, name);
    assert.equal(existsSync(result.target), false, name);
  }
});
console.log(`fixtures=${fixture}`);
