const esc = value =>
  String(value).replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

export function sceneHtml(config) {
  const sceneMarkup = config.scenes
    .map((scene, index) => {
      const animated = scene.motion === 'all';
      const grading = animated
        ? ` data-color-grading="${esc(JSON.stringify({ effects: { blur: 1 }, adjust: { exposure: 0.25 } }))}" style="--hf-color-grading-blur:1;--hf-color-grading-exposure:0.25"`
        : '';
      const image = `<div id="${scene.id}-visual" class="visual" data-layout-allow-overflow><img id="${scene.id}-image" src="${esc(scene.image)}" alt=""${grading}></div>`;
      const content =
        scene.role === 'cover'
          ? image
          : `<div class="upper"><div class="visual-stage">${image}</div><div class="headline-shade" data-layout-ignore></div><header class="headline-lockup"><div class="accent-rule" data-layout-ignore></div><h1 id="${scene.id}-headline">${config.titleLines.map(line => `<span>${esc(line)}</span>`).join('')}</h1></header></div><div class="lower"><p id="${scene.id}-copy">${esc(scene.caption)}</p></div><div class="bottom-safe" data-layout-ignore></div>`;
      return `<section id="${scene.id}" class="clip ${scene.role}" data-start="${scene.startFrame / config.fps}" data-duration="${scene.durationFrames / config.fps}" data-track-index="${index}">${content}</section>`;
    })
    .join('\n');
  // 生成字面选择器，确保诊断工具能识别每个实际动画目标。
  const motion = config.scenes
    .filter(scene => scene.motion === 'all')
    .map(scene => {
      const start = scene.startFrame / config.fps;
      const duration = scene.durationFrames / config.fps;
      return `tl.fromTo("#${scene.id}-visual", {scale:${scene.role === 'cover' ? 1.08 : 1.12}}, {scale:1,duration:0.3,ease:"power1.out",immediateRender:false}, ${start});
tl.to("#${scene.id}-image", {"--hf-color-grading-blur":0,"--hf-color-grading-exposure":0,duration:0.3,ease:"power1.out"}, ${start});
tl.to("#${scene.id}-visual", {scale:${scene.role === 'cover' ? 1.016 : 1.025},duration:${duration - 0.3},ease:"none"}, ${start + 0.3});
${scene.role === 'source' ? `tl.fromTo("#${scene.id}-copy", {y:8,opacity:0.4}, {y:0,opacity:1,duration:0.16,ease:"power1.out",immediateRender:false}, ${start});` : ''}`;
    })
    .join('\n');
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=${config.width}, height=${config.height}"><link rel="icon" href="data:,"><script src="./assets/vendor/gsap.min.js"></script>
<style>
@font-face {font-family:"PingFang SC";src:local("PingFang SC")}
@font-face {font-family:"Microsoft YaHei";src:local("Microsoft YaHei")}
*{box-sizing:border-box;margin:0;padding:0}html,body,#root{width:${config.width}px;height:${config.height}px;overflow:hidden}body{background:#000;color:#fff;font-family:"PingFang SC","Microsoft YaHei",sans-serif}#root{position:relative}.clip{position:absolute;inset:0;background:#000;overflow:hidden}.upper{position:relative;width:100%;height:65%;overflow:hidden}.visual-stage,.visual{position:absolute;inset:0;width:100%;height:100%;overflow:hidden}.visual{transform-origin:center}.visual img{display:block;width:100%;height:100%;object-fit:contain}.headline-shade{position:absolute;inset:52% 0 0;background:linear-gradient(180deg,transparent,rgba(0,0,0,.54) 46%,rgba(0,0,0,.98));pointer-events:none}.headline-lockup{position:absolute;left:38px;right:42px;bottom:28px;display:flex;align-items:stretch;gap:18px}.accent-rule{flex:0 0 5px;background:linear-gradient(180deg,#bc76ef,#24d6e1)}h1{display:flex;flex-direction:column;min-width:0;font-size:52px;font-weight:800;line-height:1.13;letter-spacing:-.015em;text-shadow:0 2px 8px rgba(0,0,0,.6)}h1 span{display:block;overflow-wrap:anywhere}.lower{height:15%;padding:16px 40px;border-top:1px solid #303035;background:#000}.lower p{color:#c99bee;font-size:36px;font-weight:500;line-height:1.32;white-space:pre-line;overflow-wrap:anywhere}.bottom-safe{height:20%;background:#000}
</style></head><body><div id="root" data-composition-id="main" data-start="0" data-width="${config.width}" data-height="${config.height}" data-duration="${config.duration}">
${sceneMarkup}
<audio id="bgm" src="${esc(config.bgm)}" data-start="0" data-duration="${config.duration}" data-track-index="10" data-volume="1"></audio>
</div><script>window.__timelines=window.__timelines||{};const tl=gsap.timeline({paused:true});tl.set("#bgm", {volume:1}, 0);
${motion}
window.__timelines.main=tl;</script></body></html>\n`;
}

export function sceneAssertions(config) {
  return {
    duration: config.duration,
    assertions: config.scenes
      .filter(scene => scene.role === 'source')
      .flatMap(scene => [
        { kind: 'appearsBy', selector: `#${scene.id}-copy`, bySec: scene.startFrame / config.fps + 0.3 },
        { kind: 'staysInFrame', selector: `#${scene.id}-headline` },
        { kind: 'staysInFrame', selector: `#${scene.id}-copy` },
      ]),
  };
}
