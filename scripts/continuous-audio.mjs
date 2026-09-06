import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstat, link, mkdir, mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import path from 'node:path';

const RATE = 48000;

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function run(command, args, binary = false) {
  const result = spawnSync(command, args, {
    encoding: binary ? null : 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  assert(result.status === 0, `${command} failed: ${result.error?.message || String(result.stderr || result.stdout)}`);
  return binary ? result.stdout : `${result.stdout || ''}${result.stderr || ''}`;
}

function ffmpeg(args, binary = false) {
  return run('ffmpeg', ['-hide_banner', '-nostdin', ...args], binary);
}

function probe(file, entries, extra = []) {
  return JSON.parse(run('ffprobe', ['-v', 'error', ...extra, '-show_entries', entries, '-of', 'json', file]));
}

async function fileHash(file) {
  return createHash('sha256')
    .update(await readFile(file))
    .digest('hex');
}

function samples(seconds, label, allowZero = false) {
  const value = Number(seconds);
  const count = Math.round(value * RATE);
  assert(
    Number.isFinite(value) &&
      Number.isSafeInteger(count) &&
      (allowZero ? count >= 0 : count > 0) &&
      Math.abs(value * RATE - count) < 0.00001,
    `${label} must be ${allowZero ? 'non-negative' : 'positive'} and representable at 48000 Hz.`
  );
  return count;
}

async function regularFile(file) {
  assert((await stat(file)).isFile(), `Not a regular file: ${file}`);
}

async function absent(file) {
  try {
    await lstat(file);
  } catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }
  throw new Error(`Output already exists; refusing to overwrite: ${file}`);
}

async function stagedOutput(output, task) {
  const target = path.resolve(output);
  await absent(target);
  await mkdir(path.dirname(target), { recursive: true });
  const temporary = await mkdtemp(path.join(path.dirname(target), '.continuous-audio-'));
  try {
    const { file, qa } = await task(temporary);
    // 原子创建目标；若另一个进程已创建同名文件，保留它并失败。
    await link(file, target);
    return qa;
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

function measureLoudness(file) {
  const log = ffmpeg(['-i', file, '-map', '0:a:0', '-vn', '-af', 'loudnorm=print_format=json', '-f', 'null', '-']);
  const match = log.match(/\{\s*"input_i"[\s\S]*?\}/);
  assert(match, 'Missing audio loudness measurement.');
  const measurement = JSON.parse(match[0]);
  const loudness = { integratedLufs: Number(measurement.input_i), truePeakDbtp: Number(measurement.input_tp) };
  assert(Object.values(loudness).every(Number.isFinite), 'Audio is silent or loudness could not be measured.');
  return loudness;
}

function checkLoudness(loudness) {
  assert(
    loudness.integratedLufs >= -18 && loudness.integratedLufs <= -12,
    `Fixed-gain audio is outside -18..-12 LUFS: ${loudness.integratedLufs}. A different source excerpt is needed.`
  );
  assert(loudness.truePeakDbtp <= -1, `Audio true peak exceeds -1 dBTP: ${loudness.truePeakDbtp}.`);
}

function inspectAudio(file, expectedSamples) {
  const metadata = probe(
    file,
    'stream=codec_name,sample_rate,channels,time_base,start_pts,duration_ts:packet=pts,dts,duration,data_hash:packet_side_data=side_data_type,skip_samples,discard_padding',
    ['-select_streams', 'a', '-show_streams', '-show_packets', '-show_data_hash', 'sha256']
  );
  assert(metadata.streams?.length === 1, 'Expected exactly one prepared audio stream.');
  const stream = metadata.streams[0];
  assert(
    stream.codec_name === 'aac' &&
      Number(stream.sample_rate) === RATE &&
      stream.channels === 2 &&
      stream.time_base === '1/48000',
    'Expected stereo AAC with an integer 1/48000 time base.'
  );
  assert(
    Number(stream.start_pts) === 0 && Number(stream.duration_ts) === expectedSamples,
    `Audio must start at zero and contain exactly ${expectedSamples} effective samples; found ${stream.duration_ts}.`
  );
  const packets = metadata.packets || [];
  assert(packets.length > 0, 'Prepared audio contains no packets.');
  let previousEnd = null;
  let effectiveSamples = 0;
  let largestPacketSamples = 0;
  const signatures = packets.map((packet, index) => {
    const start = Number(packet.pts),
      dts = Number(packet.dts),
      count = Number(packet.duration);
    assert(
      Number.isSafeInteger(start) && dts === start && Number.isSafeInteger(count) && count > 0 && count <= 1024,
      `Invalid AAC packet timing at packet ${index}.`
    );
    assert(previousEnd === null || start === previousEnd, `Audio timestamp gap or overlap at sample ${start}.`);
    if (index === 0) assert(start >= -1024 && start <= 0, 'Unexpected AAC encoder delay or missing opening samples.');
    const skipped = (packet.side_data_list || []).reduce((sum, entry) => sum + Number(entry.skip_samples || 0), 0);
    assert(skipped === (index === 0 ? -start : 0), `Unexpected AAC skip samples at packet ${index}.`);
    assert(/^SHA256:[0-9a-f]{64}$/i.test(packet.data_hash || ''), 'Missing AAC packet payload hash.');
    effectiveSamples += Math.max(0, Math.min(start + count, expectedSamples) - Math.max(start, 0));
    largestPacketSamples = Math.max(largestPacketSamples, count);
    previousEnd = start + count;
    return { pts: start, dts, duration: count, payloadSha256: packet.data_hash, skipped };
  });
  assert(
    effectiveSamples === expectedSamples && previousEnd === expectedSamples,
    `Audio packet coverage is ${effectiveSamples} samples; expected ${expectedSamples}.`
  );
  const pcm = ffmpeg(
    [
      '-v',
      'error',
      '-xerror',
      '-err_detect',
      'explode',
      '-i',
      file,
      '-map',
      '0:a:0',
      '-f',
      'f32le',
      '-c:a',
      'pcm_f32le',
      '-',
    ],
    true
  );
  const decodedSamplesPerChannel = pcm.length / 4 / 2;
  assert(
    Number.isInteger(decodedSamplesPerChannel) &&
      decodedSamplesPerChannel >= expectedSamples &&
      decodedSamplesPerChannel < expectedSamples + 1024,
    'Unexpected decoded AAC sample count or padding.'
  );
  const hashOutput = ffmpeg([
    '-v',
    'error',
    '-i',
    file,
    '-map',
    '0:a:0',
    '-c',
    'copy',
    '-f',
    'hash',
    '-hash',
    'sha256',
    '-',
  ]);
  const encodedAudioSha256 = hashOutput.match(/^SHA256=([0-9a-f]{64})\s*$/i)?.[1];
  assert(encodedAudioSha256, 'Missing encoded AAC payload SHA-256.');
  return {
    encodedAudioSha256,
    signatures,
    timing: {
      sampleRate: RATE,
      timeBase: stream.time_base,
      streamSamples: Number(stream.duration_ts),
      effectiveSamples,
      packetCount: packets.length,
      largestPacketSamples,
      timestampsContinuous: true,
      decodedSamplesPerChannel,
      decoderPaddingSamples: decodedSamplesPerChannel - expectedSamples,
    },
  };
}

function videoDuration(file, duration) {
  const metadata = probe(file, 'stream=codec_type,duration,start_time:format=duration', ['-select_streams', 'v']);
  assert(metadata.streams?.length === 1, 'Expected exactly one raw video stream.');
  const video = metadata.streams[0];
  assert(
    Number(video.start_time) === 0 && Math.abs(Number(video.duration) - duration) < 0.5 / RATE,
    `Video must start at zero and last ${duration}s; found ${video.start_time}s / ${video.duration}s.`
  );
  return Number(video.duration);
}

/** 原速截取、固定增益，仅编码一次，保持 AAC 有效采样数精确。 */
export async function prepareContinuousAudio(input, output, start, duration) {
  const startSamples = samples(start, 'Audio start', true);
  const expectedSamples = samples(duration, 'Audio duration');
  await regularFile(input);
  const metadata = probe(input, 'stream=duration:format=duration', ['-select_streams', 'a:0']);
  assert(metadata.streams?.length === 1, 'BGM source has no audio stream.');
  const streamDuration = Number(metadata.streams[0].duration);
  const availableSeconds = Number.isFinite(streamDuration) ? streamDuration : Number(metadata.format?.duration);
  assert(
    Number.isFinite(availableSeconds) && availableSeconds * RATE + 0.1 >= startSamples + expectedSamples,
    'BGM source is too short for the requested continuous excerpt; looping, padding and time-stretching are disabled.'
  );
  return stagedOutput(output, async temporary => {
    const pcm = path.join(temporary, 'excerpt.wav');
    const prepared = path.join(temporary, 'prepared.m4a');
    // N 在 1/48000 整数时基内计数，避免 N/SR/TB 浮点换算产生时间戳抖动。
    const filter = `aresample=48000,aformat=channel_layouts=stereo,asettb=1/48000,atrim=start_sample=${startSamples}:end_sample=${startSamples + expectedSamples},asetpts=N`;
    ffmpeg([
      '-v',
      'error',
      '-n',
      '-i',
      input,
      '-map',
      '0:a:0',
      '-vn',
      '-af',
      filter,
      '-c:a',
      'pcm_f32le',
      '-ar',
      '48000',
      '-ac',
      '2',
      pcm,
    ]);
    const decoded = probe(pcm, 'stream=duration_ts,time_base,sample_rate', ['-select_streams', 'a:0']).streams?.[0];
    assert(
      decoded?.time_base === '1/48000' && Number(decoded.duration_ts) === expectedSamples,
      `BGM source is too short after decoding; expected ${expectedSamples} samples, found ${decoded?.duration_ts}.`
    );
    const sourceLoudness = measureLoudness(pcm);
    const gainDb = Number(Math.min(-15 - sourceLoudness.integratedLufs, -1.5 - sourceLoudness.truePeakDbtp).toFixed(6));
    ffmpeg([
      '-v',
      'error',
      '-n',
      '-i',
      pcm,
      '-map',
      '0:a:0',
      '-vn',
      '-af',
      `volume=${gainDb}dB,asettb=1/48000,asetpts=N`,
      '-c:a',
      'aac',
      '-b:a',
      '192k',
      '-ar',
      '48000',
      '-ac',
      '2',
      '-movie_timescale',
      '48000',
      '-movflags',
      '+faststart',
      prepared,
    ]);
    const audio = inspectAudio(prepared, expectedSamples);
    const loudness = measureLoudness(prepared);
    checkLoudness(loudness);
    return {
      file: prepared,
      qa: {
        mode: 'continuous-fixed-gain',
        fileSha256: await fileHash(prepared),
        encodedAudioSha256: audio.encodedAudioSha256,
        gainDb,
        sourceLoudness,
        loudness,
        timing: audio.timing,
        durationSeconds: expectedSamples / RATE,
        sourceStartSeconds: startSamples / RATE,
        sourceEndSeconds: (startSamples + expectedSamples) / RATE,
      },
    };
  });
}

/** 丢弃渲染器音轨，逐包复制独立准备好的 AAC 配乐。 */
export async function muxPreparedAudio(rawVideo, preparedAudio, output, duration, expectedFileSha256) {
  const expectedSamples = samples(duration, 'Audio duration');
  assert(/^[0-9a-f]{64}$/i.test(expectedFileSha256 || ''), 'A prepared audio file SHA-256 is required.');
  await Promise.all([regularFile(rawVideo), regularFile(preparedAudio)]);
  const preparedFileSha256 = await fileHash(preparedAudio);
  assert(
    preparedFileSha256 === expectedFileSha256.toLowerCase(),
    'Prepared audio file SHA-256 mismatch; refusing to mux.'
  );
  const prepared = inspectAudio(preparedAudio, expectedSamples);
  const videoDurationSeconds = videoDuration(rawVideo, expectedSamples / RATE);
  return stagedOutput(output, async temporary => {
    const final = path.join(temporary, 'video.mp4');
    ffmpeg([
      '-v',
      'error',
      '-n',
      '-i',
      rawVideo,
      '-i',
      preparedAudio,
      '-map',
      '0:v:0',
      '-map',
      '1:a:0',
      '-c:v',
      'copy',
      '-c:a',
      'copy',
      '-movie_timescale',
      '48000',
      '-movflags',
      '+faststart',
      final,
    ]);
    assert((await fileHash(preparedAudio)) === preparedFileSha256, 'Prepared audio changed during mux.');
    const finalAudio = inspectAudio(final, expectedSamples);
    assert(
      JSON.stringify(prepared.signatures) === JSON.stringify(finalAudio.signatures),
      'Mux changed the prepared AAC packet payloads or timestamps.'
    );
    videoDuration(final, expectedSamples / RATE);
    const metadata = probe(final, 'format=duration:stream=codec_type');
    assert(
      metadata.streams.length === 2 && metadata.streams.filter(stream => stream.codec_type === 'audio').length === 1,
      'Mux must produce exactly one video and one audio stream.'
    );
    assert(
      Math.abs(Number(metadata.format.duration) - expectedSamples / RATE) < 0.5 / RATE,
      'Mux duration differs from the requested full duration.'
    );
    ffmpeg([
      '-v',
      'error',
      '-xerror',
      '-err_detect',
      'explode',
      '-i',
      final,
      '-map',
      '0:v:0',
      '-map',
      '0:a:0',
      '-f',
      'null',
      '-',
    ]);
    const loudness = measureLoudness(final);
    checkLoudness(loudness);
    return {
      file: final,
      qa: {
        mode: 'prepared-aac-copy',
        preparedFileSha256,
        fileSha256: await fileHash(final),
        encodedAudioSha256: finalAudio.encodedAudioSha256,
        packetPayloadsIdentical: true,
        copiedWithoutProcessing: true,
        completeDecode: true,
        durationSeconds: expectedSamples / RATE,
        timing: finalAudio.timing,
        loudness,
        videoDurationSeconds,
      },
    };
  });
}
