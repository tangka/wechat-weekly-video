<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=__WIDTH__, height=__HEIGHT__" />
    <link rel="icon" href="data:," />
    <script src="./assets/vendor/gsap.min.js"></script>
    <script src="./video.config.js"></script>
    <style>
      @font-face {
        font-family: "Heiti SC";
        src: local("STHeitiSC-Medium"), local("Heiti SC Medium");
        font-style: normal;
        font-weight: 500;
        font-display: block;
      }

      :root {
        --bg: #02090b;
        --text: #f7fafa;
        --accent: #20dd80;
        --width: __WIDTH__px;
        --height: __HEIGHT__px;
      }

      * { box-sizing: border-box; margin: 0; padding: 0; }
      html, body { width: var(--width); height: var(--height); overflow: hidden; background: var(--bg); }
      body { color: var(--text); font-family: "Heiti SC", sans-serif; }

      #root {
        position: relative;
        width: var(--width);
        height: var(--height);
        overflow: hidden;
        background:
          radial-gradient(circle at 50% 50%, rgba(0, 61, 58, 0.28), transparent 47%),
          linear-gradient(180deg, #02080b 0%, #031315 56%, #02090b 100%);
      }

      .haze {
        position: absolute;
        inset: 0;
        opacity: 0.14;
        background-image:
          repeating-linear-gradient(166deg, transparent 0 40px, rgba(25, 120, 112, 0.10) 41px 43px, transparent 44px 84px);
        filter: blur(1px);
      }

      .header {
        position: absolute;
        left: 8.1%;
        right: 7.7%;
        top: 7.2%;
        z-index: 10;
      }

      #headline {
        display: flex;
        flex-wrap: wrap;
        align-items: baseline;
        column-gap: 0.12em;
        color: var(--text);
        font-size: 68px;
        font-weight: 500;
        line-height: 1.08;
        letter-spacing: -0.045em;
      }

      .headline-run.accent { color: var(--accent); }

      #deck {
        display: flex;
        flex-direction: column;
        gap: 7px;
        margin-top: 20px;
        font-size: 31px;
        font-weight: 500;
        line-height: 1.24;
        letter-spacing: -0.018em;
      }

      #media-stage {
        position: absolute;
        top: 26%;
        left: 0;
        width: 100%;
        height: 608px;
        overflow: hidden;
        background: rgba(0, 7, 10, 0.68);
        z-index: 4;
      }

      .beat-layer {
        position: absolute;
        inset: 0;
        display: flex;
        align-items: center;
        justify-content: center;
        opacity: 0;
        overflow: hidden;
      }

      .beat-layer:first-child { opacity: 1; }
      .media-motion {
        width: 100%;
        height: 100%;
        display: flex;
        align-items: center;
        justify-content: center;
        transform-origin: 50% 50%;
        will-change: transform;
      }
      .media-motion img, .media-motion video {
        width: 100%;
        height: 100%;
        max-width: 100%;
        max-height: 100%;
        display: block;
        object-fit: contain;
        object-position: center center;
      }
      .beat-layer.fit-cover .media-motion img, .beat-layer.fit-cover .media-motion video { object-fit: cover; }
      .beat-layer.fit-contain .media-motion img, .beat-layer.fit-contain .media-motion video { object-fit: contain; }

      .blue-term {
        position: absolute;
        left: 9.5%;
        bottom: 8%;
        max-width: 76%;
        padding: 15px 28px 17px;
        color: white;
        background: linear-gradient(110deg, #1466ff 0%, #28a5ff 72%, #31d5e4 100%);
        clip-path: polygon(5% 0, 100% 0, 95% 100%, 0 100%);
        transform: rotate(-2.2deg);
        text-shadow: 0 2px 8px rgba(0, 0, 0, 0.28);
      }

      .blue-term-main { font-size: 34px; font-weight: 500; line-height: 1.08; }
      .blue-term-sub { margin-top: 5px; font-size: 24px; font-weight: 500; line-height: 1.12; }

      #capsule-stage {
        position: absolute;
        top: 71%;
        left: 4%;
        right: 4%;
        height: 4.2%;
        display: flex;
        align-items: start;
        justify-content: center;
        z-index: 12;
      }

      .capsule {
        position: absolute;
        left: 50%;
        transform: translateX(-50%);
        max-width: 100%;
        padding: 12px 25px 13px;
        border-radius: 12px;
        color: #101313;
        background: #fff;
        box-shadow: 0 8px 28px rgba(0, 0, 0, 0.24);
        font-size: 34px;
        font-weight: 500;
        line-height: 1.16;
        white-space: nowrap;
        opacity: 0;
      }

      .capsule:first-child { opacity: 1; }

      #root.aspect-9x16 .header { top: 16.7%; }
      #root.aspect-9x16 #media-stage { top: 30.4%; height: 608px; }
      #root.aspect-9x16 #capsule-stage { top: 64.7%; }
    </style>
  </head>
  <body>
    <main id="root" data-composition-id="main" data-start="0" data-width="__WIDTH__" data-height="__HEIGHT__" data-duration="__DURATION__">
      <div class="haze" data-layout-ignore></div>
      <header class="header">
        <div id="headline"></div>
        <div id="deck"></div>
      </header>
      <section id="media-stage"></section>
      <section id="capsule-stage" data-layout-allow-caption-zone></section>
      <audio id="mix" src="./assets/audio/mix.m4a" data-start="0" data-duration="__DURATION__" data-track-index="100" data-volume="1"></audio>
    </main>

    <script>
      const config = window.NARRATED_MONTAGE_CONFIG;
      const root = document.getElementById("root");
      const headline = document.getElementById("headline");
      const deck = document.getElementById("deck");
      const mediaStage = document.getElementById("media-stage");
      const capsuleStage = document.getElementById("capsule-stage");

      root.classList.add(config.aspect === "9:16" ? "aspect-9x16" : "aspect-3x4");
      root.style.setProperty("--accent", config.accent || "#20DD80");
      for (const run of config.headline.runs) {
        const span = document.createElement("span");
        span.className = `headline-run${run.accent ? " accent" : ""}`;
        span.textContent = run.text;
        headline.appendChild(span);
      }

      for (const line of config.deck) {
        const row = document.createElement("div");
        row.textContent = line;
        deck.appendChild(row);
      }

      const layers = [];
      const mediaMotions = [];
      const capsules = [];
      for (const beat of config.beats) {
        const layer = document.createElement("div");
        const fit = beat.fit || "contain";
        if (fit === "cover" && beat.allowCrop !== true) {
          throw new Error(`beat ${beat.id} requires allowCrop=true when fit=cover`);
        }
        layer.className = `beat-layer fit-${fit}`;
        layer.dataset.beatId = beat.id;

        const media = document.createElement(beat.kind === "video" ? "video" : "img");
        media.src = beat.asset;
        media.style.objectPosition = `${(beat.focalPoint?.x ?? 0.5) * 100}% ${(beat.focalPoint?.y ?? 0.5) * 100}%`;
        if (beat.kind === "video") {
          media.muted = true;
          media.playsInline = true;
          media.preload = "auto";
          media.setAttribute("data-start", String(beat.start));
          media.setAttribute("data-duration", String(beat.end - beat.start));
          media.setAttribute("data-track-index", String(10 + layers.length));
        }
        const mediaMotion = document.createElement("div");
        mediaMotion.className = "media-motion";
        mediaMotion.appendChild(media);
        layer.appendChild(mediaMotion);

        if (beat.blueTerm) {
          const term = document.createElement("div");
          term.className = "blue-term";
          const main = document.createElement("div");
          main.className = "blue-term-main";
          main.textContent = beat.blueTerm.text;
          term.appendChild(main);
          if (beat.blueTerm.subtext) {
            const sub = document.createElement("div");
            sub.className = "blue-term-sub";
            sub.textContent = beat.blueTerm.subtext;
            term.appendChild(sub);
          }
          layer.appendChild(term);
        }

        const capsule = document.createElement("div");
        capsule.className = "capsule";
        capsule.dataset.beatId = beat.id;
        capsule.textContent = beat.capsule;
        mediaStage.appendChild(layer);
        capsuleStage.appendChild(capsule);
        layers.push(layer);
        mediaMotions.push(mediaMotion);
        capsules.push(capsule);
      }

      const fps = Number(config.fps || 30);
      const timeline = gsap.timeline({ paused: true });
      timeline
        .set(layers, { opacity: 0 }, 0)
        .set(capsules, { opacity: 0 }, 0)
        .set(mediaMotions, { scale: 1, transformOrigin: "50% 50%" }, 0)
        .set(layers[0], { opacity: 1 }, 0)
        .set(capsules[0], { opacity: 1 }, 0);

      config.beats.forEach((beat, index) => {
        if (index === 0) return;
        const at = Number(beat.start);
        const transition = beat.transitionIn || { preset: "cut", durationFrames: 0 };

        // The visual and pill swap atomically. There is never a blank transition frame.
        timeline
          .set(layers[index], { opacity: 1 }, at)
          .set(layers[index - 1], { opacity: 0 }, at)
          .set(capsules[index], { opacity: 1 }, at)
          .set(capsules[index - 1], { opacity: 0 }, at);

        // Reference footage hard-cuts between moving clips. Static evidence gets a
        // crop-safe eight-frame settle so it retains that motion without a crossfade.
        if (transition.preset === "contain-settle" && beat.kind === "image") {
          timeline.fromTo(
            mediaMotions[index],
            { scale: 0.96 },
            {
              scale: 1,
              duration: Number(transition.durationFrames) / fps,
              ease: "power2.out",
              immediateRender: false,
            },
            at,
          );
        }
      });

      window.__timelines = window.__timelines || {};
      window.__timelines.main = timeline;
      window.__HF_READY = true;
    </script>
  </body>
</html>
