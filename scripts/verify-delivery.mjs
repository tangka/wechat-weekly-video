import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const hash = body => createHash('sha256').update(body).digest('hex');
const nonempty = value => typeof value === 'string' && value.trim().length > 0;

export function reviewErrors(config, machine, review, outputHash) {
  const errors = [];
  const configHash = hash(JSON.stringify(config));
  if (!machine.ok || machine.outputSha256 !== outputHash || machine.configSha256 !== configHash)
    errors.push('Machine QA is missing, failed or stale');
  if (review.outputSha256 !== outputHash || review.configSha256 !== configHash)
    errors.push('Review belongs to a different video or config');
  if (review.status !== 'passed' || !nonempty(review.reviewer) || !Number.isFinite(Date.parse(review.reviewedAt)))
    errors.push('Review identity, timestamp and passed status are required');
  if (
    !Array.isArray(review.scenes) ||
    review.scenes.length !== config.scenes.length ||
    new Set(review.scenes.map(scene => scene.id)).size !== config.scenes.length
  )
    errors.push('Review must cover every scene exactly once');
  for (const scene of config.scenes) {
    const item = review.scenes?.find(value => value.id === scene.id);
    const proof = machine.scenes?.find(value => value.id === scene.id);
    if (
      !item ||
      !proof ||
      item.sourceSha256 !== proof.sourceSha256 ||
      item.caption !== scene.caption ||
      (item.sourceId ?? null) !== (scene.sourceId ?? null)
    )
      errors.push(`Stale source or caption review: ${scene.id}`);
    if (
      item?.captionMatches !== true ||
      item?.readable !== true ||
      item?.visualMotionMatches !== true ||
      !nonempty(item?.note)
    )
      errors.push(`Visual review incomplete: ${scene.id}`);
  }
  if (
    review.playback?.completed !== true ||
    review.playback?.normalSpeedPlays < 4 ||
    !Number.isInteger(review.playback?.normalSpeedPlays) ||
    !nonempty(review.playback?.note)
  )
    errors.push('Four completed normal-speed plays and an observation note are required');
  if (
    review.listening?.status !== 'passed' ||
    review.listening?.continuityAndVolume !== 'passed' ||
    review.listening?.voiceContent !== 'instrumental' ||
    !nonempty(review.listening?.notes)
  )
    errors.push('Continuous instrumental BGM listening review is incomplete');
  return errors;
}

async function main() {
  const index = process.argv.indexOf('--project');
  const project = path.resolve(index >= 0 ? process.argv[index + 1] : '.');
  const read = async file => JSON.parse(await readFile(path.join(project, file), 'utf8'));
  const validation = spawnSync(
    process.execPath,
    [path.join(project, 'scripts/validate-project.mjs'), '--project', project],
    { encoding: 'utf8' }
  );
  if (validation.status !== 0)
    throw new Error(`Project changed or failed validation: ${validation.stdout}${validation.stderr}`);
  const config = await read('video.config.json');
  const report = await read('qa/report.json');
  const machine = await read('qa/scene-output-qa.json');
  const review = await read('qa/scene-review.json');
  const outputHash = hash(await readFile(path.join(project, 'output/video.mp4')));
  const errors = reviewErrors(config, machine, review, outputHash);
  for (const scene of config.scenes) {
    const sourceHash = hash(await readFile(path.resolve(project, scene.image)));
    if (machine.scenes?.find(item => item.id === scene.id)?.sourceSha256 !== sourceHash)
      errors.push(`Source changed since rendered QA: ${scene.id}`);
  }
  if (!report.ok || report.sceneQuality?.outputSha256 !== outputHash)
    errors.push('Final audio/video checks are missing or stale');
  const result = {
    ready: errors.length === 0,
    errors,
    outputSha256: outputHash,
    verifiedAt: new Date().toISOString(),
    publicUpload: false,
  };
  await writeFile(path.join(project, 'qa/delivery.json'), `${JSON.stringify(result, null, 2)}\n`);
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  if (errors.length) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href)
  main().catch(error => {
    process.stderr.write(`Delivery not ready: ${error.message}\n`);
    process.exitCode = 1;
  });
