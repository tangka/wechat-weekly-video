<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=__WIDTH__, height=__HEIGHT__" />
    <link rel="icon" href="data:," />
    <script src="./assets/vendor/gsap.min.js"></script>
    <script src="./video.config.js"></script>
    <style>
      :root {
        --bg: #050d19;
        --panel: #071426;
        --text: #f6fbff;
        --muted: #a9b6c8;
        --accent: #21e6d5;
        --safe-x: 72px;
      }

      * {
        box-sizing: border-box;
        margin: 0;
        padding: 0;
      }

      html,
      body {
        width: __WIDTH__px;
        height: __HEIGHT__px;
        overflow: hidden;
        background: #01050a;
      }

      body {
        color: var(--text);
        font-family: sans-serif;
      }

      #root {
        position: relative;
        width: __WIDTH__px;
        height: __HEIGHT__px;
        overflow: hidden;
      }

      #page {
        position: absolute;
        inset: 0;
        overflow: hidden;
        background:
          radial-gradient(circle at 50% 36%, rgba(31, 83, 120, 0.32), transparent 44%),
          linear-gradient(180deg, #071426 0%, #050d19 58%, #030913 100%);
      }

      .texture {
        position: absolute;
        inset: 0;
        opacity: 0.12;
        background-image:
          linear-gradient(rgba(255, 255, 255, 0.04) 1px, transparent 1px),
          linear-gradient(90deg, rgba(255, 255, 255, 0.025) 1px, transparent 1px);
        background-size: 54px 54px;
      }

      .content {
        position: absolute;
        inset: 0;
        display: grid;
        grid-template-rows: 22% 40% 24% 14%;
        padding: 7.2% var(--safe-x) 12.5%;
      }

      .header {
        position: relative;
        display: flex;
        flex-direction: column;
        justify-content: center;
        min-width: 0;
      }

      .kicker {
        margin-bottom: 14px;
        color: var(--muted);
        font-size: 24px;
        font-weight: 700;
        letter-spacing: 0.16em;
        text-transform: uppercase;
      }

      #headline {
        display: flex;
        flex-direction: column;
        gap: 4px;
        max-width: 930px;
        font-size: 74px;
        font-weight: 900;
        line-height: 1.08;
        letter-spacing: -0.035em;
      }

      .headline-line {
        display: block;
        width: 100%;
        white-space: normal;
        overflow-wrap: anywhere;
      }

      .headline-line.is-accent {
        color: var(--accent);
      }

      .accent-rule {
        width: 240px;
        height: 7px;
        margin-top: 18px;
        border-radius: 999px;
        background: linear-gradient(90deg, var(--accent), #56a2ff 74%, transparent);
      }

      .visual-stage {
        position: relative;
        width: calc(100% + 2 * var(--safe-x));
        height: 100%;
        margin-left: calc(-1 * var(--safe-x));
        overflow: hidden;
        background: rgba(2, 8, 16, 0.32);
      }

      .visual-layer {
        position: absolute;
        inset: 0;
        display: flex;
        align-items: center;
        justify-content: center;
        opacity: 0;
      }

      .visual-layer:first-child {
        opacity: 1;
      }

      .visual-layer img {
        display: block;
        width: 100%;
        height: 100%;
        object-fit: contain;
      }

      .facts {
        display: flex;
        flex-direction: column;
        justify-content: center;
        gap: 18px;
        padding-top: 22px;
      }

      .fact {
        display: grid;
        grid-template-columns: 16px 1fr;
        align-items: start;
        gap: 18px;
        color: #eef5fb;
        font-size: 34px;
        font-weight: 700;
        line-height: 1.35;
      }

      .fact-dot {
        display: block;
        width: 12px;
        height: 12px;
        margin-top: 15px;
        border-radius: 999px;
        background: var(--accent);
        box-shadow: 0 0 22px rgba(33, 230, 213, 0.48);
      }

      .footer {
        display: flex;
        flex-direction: column;
        justify-content: end;
        gap: 12px;
        color: var(--muted);
      }

      #source-line {
        max-width: 900px;
        font-size: 23px;
        line-height: 1.35;
      }

      .brand-row {
        display: flex;
        align-items: center;
        gap: 14px;
        color: #dce9f5;
        font-size: 25px;
        font-weight: 800;
      }

      .brand-dot {
        width: 10px;
        height: 10px;
        border-radius: 999px;
        background: var(--accent);
      }

      @media (max-height: 1500px) {
        .content {
          grid-template-rows: 24% 38% 25% 13%;
          padding-top: 5.5%;
          padding-bottom: 9.5%;
        }

        #headline {
          font-size: 68px;
        }

        .fact {
          font-size: 30px;
        }
      }
    </style>
  </head>
  <body>
    <div
      id="root"
      data-composition-id="main"
      data-start="0"
      data-width="__WIDTH__"
      data-height="__HEIGHT__"
      data-duration="__DURATION__"
    >
      <section id="page" class="clip" data-start="0" data-duration="__DURATION__">
        <div class="texture" data-layout-ignore></div>
        <div class="content">
          <header class="header">
            <div id="kicker" class="kicker"></div>
            <div id="headline"></div>
            <div class="accent-rule" data-layout-ignore></div>
          </header>
          <div id="visual-stage" class="visual-stage"></div>
          <div id="facts" class="facts"></div>
          <footer class="footer" data-layout-allow-caption-zone>
            <div id="source-line"></div>
            <div class="brand-row"><span class="brand-dot"></span><span id="brand"></span></div>
          </footer>
        </div>
      </section>
      <audio
        id="bgm"
        src="./assets/bgm/background-loop.m4a"
        data-start="0"
        data-duration="__DURATION__"
        data-track-index="10"
        data-volume="1"
      ></audio>
    </div>
    <script>
      window.__timelines = window.__timelines || {};
      const config = window.SILENT_SIGNAL_CONFIG;
      if (!config) throw new Error("video.config.js is missing");

      document.documentElement.style.setProperty("--accent", config.accent || "#21e6d5");
      document.getElementById("kicker").textContent = config.kicker || "SIGNAL UPDATE";
      document.getElementById("source-line").textContent = config.sourceLine || "";
      document.getElementById("brand").textContent = config.brand || "WeChat Video";

      const headline = document.getElementById("headline");
      config.titleLines.forEach((line, index) => {
        const node = document.createElement("span");
        node.className = "headline-line" + (index === config.accentLineIndex ? " is-accent" : "");
        node.textContent = line;
        headline.appendChild(node);
      });

      const stage = document.getElementById("visual-stage");
      config.images.forEach((image, index) => {
        const layer = document.createElement("div");
        layer.className = "visual-layer";
        layer.id = `visual-${String(index + 1).padStart(2, "0")}`;
        const img = document.createElement("img");
        img.src = image;
        img.alt = "";
        layer.appendChild(img);
        stage.appendChild(layer);
      });

      const facts = document.getElementById("facts");
      config.bullets.forEach((text) => {
        const row = document.createElement("div");
        row.className = "fact";
        const dot = document.createElement("span");
        dot.className = "fact-dot";
        dot.setAttribute("data-layout-ignore", "");
        const body = document.createElement("span");
        body.textContent = text;
        row.appendChild(dot);
        row.appendChild(body);
        facts.appendChild(row);
      });

      const tl = gsap.timeline({ paused: true, defaults: { ease: "power1.inOut" } });
      const layers = config.images.map((_image, index) => `#visual-${String(index + 1).padStart(2, "0")}`);
      tl.set("#bgm", { volume: 0.72 }, 0);

      config.timeline.imageStarts.slice(1).forEach((start, index) => {
        const previous = layers[index];
        const next = layers[index + 1];
        tl.to(previous, { opacity: 0, duration: 0.16, overwrite: "auto" }, Math.max(0, start - 0.08));
        tl.to(next, { opacity: 1, duration: 0.16, overwrite: "auto" }, Math.max(0, start - 0.08));
      });

      tl.to("#page", { opacity: 0.1, duration: 0.36, ease: "power2.in", overwrite: "auto" }, config.timeline.fadeStart);
      tl.to("#bgm", { volume: 0.02, duration: 0.22, ease: "power2.in", overwrite: "auto" }, config.timeline.fadeStart);
      tl.set(layers, { opacity: 0 }, config.timeline.loopStart - 0.02);
      tl.set(layers[0], { opacity: 1 }, config.timeline.loopStart - 0.02);
      tl.to("#page", { opacity: 1, duration: 0.12, ease: "power2.out", overwrite: "auto" }, config.timeline.loopStart);
      tl.to("#bgm", { volume: 0.72, duration: 0.08, ease: "power2.out", overwrite: "auto" }, config.timeline.loopStart);

      window.__timelines.main = tl;
    </script>
  </body>
</html>
