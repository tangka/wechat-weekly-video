<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=__WIDTH__, height=__HEIGHT__" />
    <link rel="icon" href="data:," />
    <script src="./assets/vendor/gsap.min.js"></script>
    <script src="./video.config.js"></script>
    <style>
      @font-face { font-family: "PingFang SC"; src: local("PingFang SC"); }
      @font-face { font-family: "Microsoft YaHei"; src: local("Microsoft YaHei"); }
      * { box-sizing: border-box; margin: 0; padding: 0; }
      html, body, #root { width: __WIDTH__px; height: __HEIGHT__px; overflow: hidden; }
      html, body { background: #000; }
      body { color: #fff; font-family: "PingFang SC", "Microsoft YaHei", sans-serif; }
      #root { position: relative; }
      #page { position: absolute; inset: 0; background: #000; overflow: hidden; }
      .upper { position: relative; width: 100%; height: 65%; overflow: hidden; }
      #visual-stage { position: absolute; inset: 0; width: 100%; height: 100%; overflow: hidden; background: #000; }
      .visual-layer { position: absolute; inset: 0; opacity: 0; }
      .visual-layer:first-child { opacity: 1; }
      .visual-layer img { display: block; width: 100%; height: 100%; object-fit: contain; transform-origin: center; }
      .headline-shade { position: absolute; inset: 52% 0 0; background: linear-gradient(180deg, transparent, rgba(0,0,0,.54) 46%, rgba(0,0,0,.98)); pointer-events: none; }
      .headline-lockup { position: absolute; left: 38px; right: 42px; bottom: 28px; display: flex; align-items: stretch; gap: 18px; }
      .accent-rule { flex: 0 0 5px; background: linear-gradient(180deg, #bc76ef, #24d6e1); }
      #headline { display: flex; flex-direction: column; min-width: 0; font-size: 52px; font-weight: 800; line-height: 1.13; letter-spacing: -.015em; text-shadow: 0 2px 8px rgba(0,0,0,.6); }
      .headline-line { display: block; white-space: normal; overflow-wrap: anywhere; }
      .lower { height: 15%; padding: 16px 40px; border-top: 1px solid #303035; background: #000; }
      #body-copy { color: #c99bee; font-size: 34px; font-weight: 500; line-height: 1.32; letter-spacing: 0; overflow-wrap: anywhere; }
      .bottom-safe { height: 20%; background: #000; }
    </style>
  </head>
  <body>
    <div id="root" data-composition-id="main" data-start="0" data-width="__WIDTH__" data-height="__HEIGHT__" data-duration="__DURATION__">
      <section id="page" class="clip" data-start="0" data-duration="__DURATION__">
        <div class="upper">
          <div id="visual-stage">__SOURCE_IMAGES__</div>
          <div class="headline-shade" data-layout-ignore></div>
          <header class="headline-lockup">
            <div class="accent-rule" data-layout-ignore></div>
            <h1 id="headline"></h1>
          </header>
        </div>
        <div class="lower"><p id="body-copy"></p></div>
        <div class="bottom-safe" data-layout-ignore></div>
      </section>
      <audio id="bgm" src="__BGM_PATH__" data-start="0" data-duration="__DURATION__" data-track-index="10" data-volume="1"></audio>
    </div>
    <script>
      window.__timelines = window.__timelines || {};
      const config = window.SILENT_SIGNAL_CONFIG;
      if (!config || config.template !== "split-overlay") throw new Error("split-overlay config is missing");
      const headline = document.getElementById("headline");
      config.titleLines.forEach((text) => {
        const line = document.createElement("span");
        line.className = "headline-line";
        line.textContent = text;
        headline.appendChild(line);
      });
      document.getElementById("body-copy").textContent = config.body;

      const tl = gsap.timeline({ paused: true });
      const layers = config.images.map((_image, index) => `#visual-${String(index + 1).padStart(2, "0")}`);
      const entrance = config.entryAnimation;
      tl.set("#bgm", { volume: 1 }, 0);
      config.timeline.imageStarts.slice(1).forEach((start, index) => {
        const image = `#source-${String(index + 2).padStart(2, "0")}`;
        tl.set(layers[index], { opacity: 0 }, start);
        tl.set(layers[index + 1], { opacity: 1 }, start);
        tl.fromTo(image,
          { scale: entrance.scale },
          { scale: 1, duration: entrance.duration, ease: "power1.out", immediateRender: false },
          start,
        );
        tl.to(image, {
          "--hf-color-grading-blur": 0,
          "--hf-color-grading-exposure": 0,
          duration: entrance.duration,
          ease: "power1.out",
        }, start);
      });
      tl.to("#page", { opacity: 0.1, duration: 0.36, ease: "power2.in" }, config.timeline.fadeStart);
      tl.set(layers, { opacity: 0 }, config.timeline.loopStart - 0.02);
      tl.set(layers[0], { opacity: 1 }, config.timeline.loopStart - 0.02);
      tl.to("#page", { opacity: 1, duration: 0.12, ease: "power2.out" }, config.timeline.loopStart);
      window.__timelines.main = tl;
    </script>
  </body>
</html>
