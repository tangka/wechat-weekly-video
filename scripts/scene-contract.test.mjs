import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { validateBrief, scenesFor, validateSceneContract } from './scene-contract.mjs';
import { sceneHtml } from './scene-template.mjs';
import { reviewErrors } from './verify-delivery.mjs';

const base = () => ({
  version: 1,
  template: 'split-overlay',
  userInstructions: ['每屏动画，逐图文字，封面1秒'],
  titleLines: ['真实素材'],
  duration: 10,
  cover: { image: 'cover.png' },
  sources: [
    { image: 'a.png', sourceId: 'a', caption: '图甲的说明', evidence: '甲图标题' },
    { image: 'b.png', sourceId: 'b', caption: '图乙的说明', evidence: '乙图标题' },
  ],
  bgm: { file: 'music.m4a', title: '曲名', source: '来源', license: 'test-only' },
});
const configFor = brief => ({
  schemaVersion: 2,
  briefSha256: createHash('sha256').update(JSON.stringify(brief)).digest('hex'),
  template: 'split-overlay',
  width: 1080,
  height: 1440,
  fps: 30,
  duration: brief.duration,
  titleLines: brief.titleLines,
  bgm: './music.m4a',
  bgmPlayback: { sourceStartSeconds: 0 },
  images: ['a.png', 'b.png'],
  ...(brief.cover ? { cover: { image: 'cover.png' } } : {}),
  scenes: scenesFor(brief, ['a.png', 'b.png'], 'cover.png'),
});
const manifestFor = brief => ({ images: brief.sources, bgm: brief.bgm });

test('first-pass scenes bind image, copy, motion and optional cover', () => {
  const brief = base(),
    config = configFor(brief),
    html = sceneHtml(config);
  assert.deepEqual(
    config.scenes.map(scene => [scene.role, scene.startFrame, scene.durationFrames, scene.motion]),
    [
      ['cover', 0, 30, 'all'],
      ['source', 30, 135, 'all'],
      ['source', 165, 135, 'all'],
    ]
  );
  assert.equal(config.scenes[0].caption, '');
  assert.ok(!html.match(/<section id="cover"[\s\S]*?<\/section>/)[0].includes('class="lower"'));
  assert.ok(html.match(/<section id="scene-01"[\s\S]*?<\/section>/)[0].includes('图甲的说明'));
  assert.deepEqual(validateSceneContract(config, brief, manifestFor(brief), html, sceneHtml(config)), []);
});

for (const [name, mutate] of [
  ['missing caption', brief => delete brief.sources[1].caption],
  ['missing evidence', brief => delete brief.sources[0].evidence],
  [
    'duplicate source',
    brief => {
      brief.sources[1].sourceId = 'a';
    },
  ],
  [
    'unknown cover field',
    brief => {
      brief.cover.animation = 'yes';
    },
  ],
  [
    'cover with body',
    brief => {
      brief.cover.caption = 'extra';
    },
  ],
  [
    'mixed captions',
    brief => {
      brief.body = '全局';
    },
  ],
  [
    'invalid motion',
    brief => {
      brief.motion = 'animated';
    },
  ],
  [
    'unknown root field',
    brief => {
      brief.watermark = 'logo';
    },
  ],
  [
    'missing user intent',
    brief => {
      brief.userInstructions = [];
    },
  ],
])
  test(`reject ${name}`, () => {
    const brief = base();
    mutate(brief);
    assert.throws(() => validateBrief(brief));
  });

test('cover budget counts in total; no-cover starts immediately; explicit static/global works', () => {
  const brief = base();
  brief.duration = 6;
  brief.sources.push({ image: 'c.png', sourceId: 'c', caption: '第三张', evidence: '丙图' });
  assert.throws(() => scenesFor(brief, ['a', 'b', 'c'], 'cover'), /1.5/);
  delete brief.cover;
  assert.equal(scenesFor(brief, ['a', 'b', 'c'])[0].startFrame, 0);
  brief.captionMode = 'global';
  brief.body = '用户明确统一正文';
  brief.motion = 'static';
  brief.sources.forEach(source => {
    delete source.caption;
  });
  assert.ok(
    scenesFor(brief, ['a', 'b', 'c']).every(scene => scene.caption === brief.body && scene.motion === 'static')
  );
});

test('wrong caption/source, missing cover, removed animation and edited HTML fail', () => {
  const brief = base(),
    original = configFor(brief);
  for (const mutate of [
    config => {
      config.scenes[1].caption = '图乙的说明';
    },
    config => {
      config.scenes[1].image = 'b.png';
    },
    config => config.scenes.shift(),
    config => {
      config.scenes[0].motion = 'static';
    },
  ]) {
    const config = structuredClone(original);
    mutate(config);
    assert.ok(validateSceneContract(config, brief, manifestFor(brief), sceneHtml(config), sceneHtml(config)).length);
  }
  assert.ok(
    validateSceneContract(
      original,
      brief,
      manifestFor(brief),
      sceneHtml(original).replace('图甲的说明', 'wrong'),
      sceneHtml(original)
    ).length
  );
});

test('delivery refuses stale, partial and fabricated-ready machine-only reports', () => {
  const config = configFor(base());
  const configSha256 = createHash('sha256').update(JSON.stringify(config)).digest('hex');
  const scenes = config.scenes.map(scene => ({
    ...scene,
    sourceSha256: `${scene.id}-hash`,
    captionMatches: true,
    readable: true,
    visualMotionMatches: true,
    note: '测试夹具：非真实人工审阅',
  }));
  const machine = { ok: true, outputSha256: 'video-hash', configSha256, scenes };
  const review = {
    outputSha256: 'video-hash',
    configSha256,
    status: 'passed',
    reviewer: 'test-fixture',
    reviewedAt: '2026-09-06T00:00:00Z',
    scenes,
    playback: { completed: true, normalSpeedPlays: 4, note: 'fixture' },
    listening: { status: 'passed', continuityAndVolume: 'passed', voiceContent: 'instrumental', notes: 'fixture' },
  };
  assert.deepEqual(reviewErrors(config, machine, review, 'video-hash'), []);
  assert.ok(reviewErrors(config, machine, review, 'another-video').length);
  assert.ok(reviewErrors(config, machine, { ...review, scenes: scenes.slice(1) }, 'video-hash').length);
  assert.ok(reviewErrors(config, machine, { ...review, playback: { completed: false } }, 'video-hash').length);
  assert.ok(reviewErrors(config, machine, { ...review, listening: {} }, 'video-hash').length);
});
