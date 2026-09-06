export const SPLIT_OVERLAY_ANIMATION = Object.freeze({
  type: "blur-zoom",
  duration: 0.3,
  scale: 1.18,
  blur: 1,
  exposure: 0.25,
  opener: "clear",
});

function round(value) {
  return Number(value.toFixed(3));
}

// 入场结束后才开始计算清晰停留；首图和回环无需入场，避免循环接缝跳变。
export function splitOverlayTimelineFor(duration, imageCount) {
  if (!Number.isFinite(duration) || duration < 6 || duration > 12) {
    throw new Error("split-overlay duration must be between 6 and 12 seconds.");
  }
  if (!Number.isInteger(imageCount) || imageCount < 2 || imageCount > 5) {
    throw new Error("split-overlay requires two to five source images.");
  }
  const fadeStart = round(duration * 0.8);
  const loopStart = round(duration * 0.91);
  const entrance = SPLIT_OVERLAY_ANIMATION.duration;
  const clearHold = (fadeStart - entrance * (imageCount - 1)) / imageCount;
  if (clearHold < 1.5) {
    throw new Error(
      `split-overlay duration is too short for ${imageCount} sources: allow 0.3s per new entrance and at least 1.5s fully clear per image. Increase --duration or use fewer sources.`,
    );
  }
  const imageStarts = Array.from(
    { length: imageCount },
    (_, index) => round(index * clearHold + Math.max(0, index - 1) * entrance),
  );
  const imageClearStarts = imageStarts.map((start, index) => round(start + (index === 0 ? 0 : entrance)));
  const imageEnds = [...imageStarts.slice(1), fadeStart];
  if (imageClearStarts.some((start, index) => imageEnds[index] - start < 1.5 - 0.001)) {
    throw new Error("split-overlay rounded timeline does not retain 1.5s of clear source visibility.");
  }
  return { imageStarts, imageClearStarts, fadeStart, loopStart };
}

function attribute(value) {
  return String(value).replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");
}

// 真实 img 保留在静态 HTML，供 HyperFrames 的原生媒体处理与抽帧识别。
export function renderSplitOverlayImages(images) {
  const grading = {
    effects: { blur: SPLIT_OVERLAY_ANIMATION.blur },
    adjust: { exposure: SPLIT_OVERLAY_ANIMATION.exposure },
  };
  return images.map((image, index) => {
    const suffix = String(index + 1).padStart(2, "0");
    const treatment = index === 0 ? "" :
      ` data-color-grading="${attribute(JSON.stringify(grading))}" style="--hf-color-grading-blur:${SPLIT_OVERLAY_ANIMATION.blur};--hf-color-grading-exposure:${SPLIT_OVERLAY_ANIMATION.exposure}"`;
    return `<div id="visual-${suffix}" class="visual-layer"><img id="source-${suffix}" src="${attribute(image)}" alt=""${treatment} /></div>`;
  }).join("\n");
}
