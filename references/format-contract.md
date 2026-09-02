# Format contract

## Clean composition

The reference is a player recording. Reproduce only its creator-authored layer:

- dark black-teal textured background;
- fixed white headline with one mint-green keyword;
- one or two fixed white deck lines;
- one full-width, unframed source-media band;
- one centered white pill caption driven by the current spoken sentence;
- a quiet lower region.

Never recreate the iOS status bar, Channels tabs, search/avatar controls, author row, description, reactions, comments, progress bar, or bullet-screen controls.

## Relative geometry

Maintain separate native layouts; never render one ratio and pad or crop it into the other:

- 3:4: header begins near 7%, source band begins near 26% and is about 608px high, pill begins near 71%, and the bottom 20% stays quiet.
- 9:16: header begins near 16.7%, source band begins near 30.4% and is about 608px high, pill begins near 64.7%, and the bottom 30% stays quiet.

The source band is full-width and approximately 16:9 in both layouts. This makes evidence large while keeping the pill below it rather than covering it.

Source media defaults to `contain`: every edge of the original image or clip must remain visible. Do not crop screenshots, posts, charts, documents, or UI evidence. `cover` is permitted only when the story explicitly sets `allowCrop: true`; otherwise project creation and validation stop.

## Typography and color

- background: `#02090B` to `#001B1D` with restrained teal haze;
- text: `#F7FAFA`;
- accent: `#20DD80` by default;
- headline: bundled/local Heiti SC medium, approximately 64–72px at 1080px width;
- deck: 30–34px, medium weight;
- pill: white, black text, 32–36px, 16–20px vertical and 24–30px horizontal padding, one line only;
- pill width follows text and must stay inside 92% of canvas width.

## Timing

- Use 8–14 linear beats across 24–40 seconds.
- Speech and pill changes share exact beat boundaries.
- Source-media changes normally share those boundaries; a repeated source is allowed only for a genuinely different trim or crop.
- Source changes are atomic hard cuts with no blank frame. Video clips supply their own movement. A later static image uses the crop-safe `contain-settle` fallback by default: it enters at 96% scale and reaches 100% over 8 frames, without opacity, translation, overlap, or cropping. An explicit per-beat `cut` may disable the fallback.
- Do not loop. Hold the final beat for at least 0.6 seconds after its speech ends.
