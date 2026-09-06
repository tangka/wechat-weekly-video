import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, appendFile, mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { muxPreparedAudio, prepareContinuousAudio } from './continuous-audio.mjs';

function ffmpeg(args, binary = false) {
  const result = spawnSync('ffmpeg', ['-hide_banner', '-nostdin', '-v', 'error', ...args], {
    encoding: binary ? null : 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  });
  assert.equal(result.status, 0, String(result.stderr));
  return result.stdout;
}

function packetPayloadHash(file) {
  return ffmpeg(['-i', file, '-map', '0:a:0', '-c', 'copy', '-f', 'hash', '-hash', 'sha256', '-']).trim();
}

async function temporary(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'continuous-audio-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function source(file, duration, rate = 48000) {
  ffmpeg([
    '-n',
    '-f',
    'lavfi',
    '-i',
    `sine=frequency=440:sample_rate=${rate}:duration=${duration}`,
    '-af',
    'volume=0.7',
    '-c:a',
    'pcm_f32le',
    file,
  ]);
}

function chirpSource(file, rate) {
  ffmpeg([
    '-n',
    '-f',
    'lavfi',
    '-i',
    `aevalsrc=(0.08+0.025*sin(2*PI*0.6*t))*sin(2*PI*(180*t+18*t*t)):s=${rate}:d=30`,
    '-c:a',
    'pcm_f32le',
    file,
  ]);
}

function pcm(file) {
  return ffmpeg(
    ['-i', file, '-map', '0:a:0', '-ar', '48000', '-ac', '2', '-c:a', 'pcm_f32le', '-f', 'f32le', '-'],
    true
  );
}

function windowMatch(original, prepared, sourceStart, at, expectedGain) {
  let cross = 0,
    originalPower = 0,
    preparedPower = 0;
  const offset = Math.round(at * 48000),
    start = Math.round(sourceStart * 48000);
  for (let index = offset; index < offset + 0.4 * 48000; index += 1) {
    const a = original.readFloatLE((start + index) * 8);
    const b = prepared.readFloatLE(index * 8);
    cross += a * b;
    originalPower += a * a;
    preparedPower += b * b;
  }
  const correlation = cross / Math.sqrt(originalPower * preparedPower);
  const measuredGain = cross / originalPower;
  assert.ok(correlation > 0.98, `${at}s: source-excerpt correlation ${correlation} must exceed 0.98`);
  assert.ok(
    Math.abs(measuredGain / expectedGain - 1) < 0.03,
    `${at}s: fixed gain differs by more than 3%: ${measuredGain} versus ${expectedGain}`
  );
  return { at, correlation, measuredGain };
}

function rawVideo(file, duration) {
  ffmpeg([
    '-n',
    '-f',
    'lavfi',
    '-i',
    `color=c=blue:s=128x96:r=30:d=${duration}`,
    '-f',
    'lavfi',
    '-i',
    `sine=frequency=1700:sample_rate=48000:duration=${duration}`,
    '-map',
    '0:v:0',
    '-map',
    '1:a:0',
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-b:a',
    '64k',
    file,
  ]);
}

for (const duration of [10, 11]) {
  test(`${duration}s: sample-exact preparation and mux ignore the renderer's wrong music`, async t => {
    const dir = await temporary(t);
    const input = path.join(dir, 'source.wav'),
      audio = path.join(dir, 'prepared.m4a');
    const raw = path.join(dir, 'raw.mp4'),
      output = path.join(dir, 'video.mp4');
    const start = 17.55;
    chirpSource(input, duration === 11 ? 44100 : 48000);
    rawVideo(raw, duration);
    const prepared = await prepareContinuousAudio(input, audio, start, duration);
    assert.equal(prepared.timing.effectiveSamples, duration * 48000);
    assert.equal(prepared.timing.streamSamples, duration * 48000);
    assert.equal(prepared.timing.timeBase, '1/48000');
    assert.equal(prepared.sourceStartSeconds, start);
    assert.equal(prepared.sourceEndSeconds, start + duration);
    assert.ok(prepared.timing.largestPacketSamples <= 1024);
    assert.ok(prepared.timing.decoderPaddingSamples >= 0 && prepared.timing.decoderPaddingSamples < 1024);
    assert.notEqual(packetPayloadHash(raw), packetPayloadHash(audio));
    const result = await muxPreparedAudio(raw, audio, output, duration, prepared.fileSha256);
    assert.equal(result.encodedAudioSha256, prepared.encodedAudioSha256);
    assert.equal(packetPayloadHash(output), packetPayloadHash(audio));
    assert.equal(result.timing.effectiveSamples, duration * 48000);
    assert.equal(result.durationSeconds, duration);
    assert.equal(result.videoDurationSeconds, duration);
    assert.equal(result.completeDecode, true);
    assert.equal(result.packetPayloadsIdentical, true);
    assert.ok(result.loudness.integratedLufs >= -18 && result.loudness.integratedLufs <= -12);
    assert.ok(result.loudness.truePeakDbtp <= -1);
    const decoded = ffmpeg(['-i', output, '-map', '0:a:0', '-c:a', 'pcm_f32le', '-f', 'f32le', '-'], true);
    assert.equal(decoded.length / 8, result.timing.decodedSamplesPerChannel);
    const original = pcm(input);
    const expectedGain = 10 ** (prepared.gainDb / 20);
    const matches = [0.3, duration * 0.45, duration * 0.8 + 0.05, duration - 0.6].map(at =>
      windowMatch(original, decoded, start, at, expectedGain)
    );
    t.diagnostic(`Source windows: ${JSON.stringify(matches)}`);
  });
}

test('short source is rejected before publishing a prepared output', async t => {
  const dir = await temporary(t);
  const input = path.join(dir, 'short.wav'),
    output = path.join(dir, 'prepared.m4a');
  source(input, 10);
  await assert.rejects(prepareContinuousAudio(input, output, 0.01, 10), /source is too short/);
  await assert.rejects(access(output), { code: 'ENOENT' });
});

test('prepared file mutation is rejected even when AAC payloads are unchanged', async t => {
  const dir = await temporary(t);
  const input = path.join(dir, 'source.wav'),
    audio = path.join(dir, 'prepared.m4a');
  const raw = path.join(dir, 'raw.mp4'),
    output = path.join(dir, 'video.mp4');
  source(input, 12);
  const prepared = await prepareContinuousAudio(input, audio, 0, 10);
  rawVideo(raw, 10);
  const payloadHash = packetPayloadHash(audio);
  await appendFile(audio, Buffer.from('modified-file-container'));
  assert.equal(packetPayloadHash(audio), payloadHash);
  await assert.rejects(muxPreparedAudio(raw, audio, output, 10, prepared.fileSha256), /file SHA-256 mismatch/);
  await assert.rejects(access(output), { code: 'ENOENT' });
});

test('existing prepared output is preserved', async t => {
  const dir = await temporary(t);
  const input = path.join(dir, 'source.wav'),
    output = path.join(dir, 'prepared.m4a');
  source(input, 12);
  await prepareContinuousAudio(input, output, 0, 10);
  const before = createHash('sha256')
    .update(await readFile(output))
    .digest('hex');
  await assert.rejects(prepareContinuousAudio(input, output, 1, 10), /refusing to overwrite/);
  assert.equal(
    createHash('sha256')
      .update(await readFile(output))
      .digest('hex'),
    before
  );
});
