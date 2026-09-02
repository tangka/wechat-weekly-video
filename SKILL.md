---
name: wechat-narrated-news-montage
description: Create 24–40 second narrated WeChat Channels news montages from verified real images or video clips. Use when the user wants the fixed-headline, full-width source montage, sentence-synced white pill captions, Chinese voiceover, and ducked instrumental-BGM style shown in a reference video. Default to native 3:4 for Channels; support 9:16 when explicitly requested. Do not use for silent 6–12 second signal loops, talking-head recuts, or publishing.
---

# WeChat Narrated News Montage

Build the clean creator video, not a recording of the WeChat player. Never burn iOS status bars, Channels navigation, author rows, engagement buttons, descriptions, comments, or progress controls into the output.

## Workflow

1. Inspect the reference and source media with `media-use`. Separate creator content from player chrome.
2. Verify every factual visual and record a stable `sourceId`. Use direct real source images or clips; do not generate fake product, experiment, social-post, or UI evidence.
3. Write `story.json` following [story-schema.md](references/story-schema.md). Keep one complete, punctuated sentence per `speech + capsule + visual` tuple. Use continuous delivery unless the user explicitly supplies separate voice clips. Choose and record one final `voice.preset` from the four maintained presets below; the skill makes this choice unless the user explicitly selects a voice.
4. Create a fresh project:

   `node scripts/create-project.mjs --story /absolute/story.json --out /absolute/output-project`

5. Run `npm run check` and `npm run snapshot` inside the project. Inspect every beat midpoint and transition. Fix overflow, unreadable evidence, or unsafe placement before rendering.
6. Render only when the user has asked for a finished video: `npm run render`.
7. Read `qa/report.json` and inspect `output/cover.png`, `qa/contact-sheet.jpg`, and the full `output/video.mp4`. Report an artifact as rendered only after these checks pass. Publishing is a separate action and is never implied.

## Hard Contract

- Default canvas: 1080×1440, 30fps, 24–40 seconds. Allow 1080×1920 only when requested.
- Keep the fixed headline/deck, source band, and pill captions within the geometry in [format-contract.md](references/format-contract.md).
- Require 8–14 beats. Each beat must have one complete sentence ending in punctuation, a single-line white pill caption, a real visual, and a source ID. In continuous mode, real subtitle timestamps determine visual durations; do not force speech into arbitrary equal-length shots.
- Generate one continuous TTS narration by default. The maintained presets are `mandarin-sunshine-male` (试听 3), `mandarin-lively-female` (试听 5), `liaoning-humorous-female` (试听 7), and `shaanxi-bright-female` (试听 8). Choose `mandarin-sunshine-male` for technology, business, or factual news; choose `mandarin-lively-female` for a lighter product, human-interest, or service reminder; use either regional preset only when the subject, quoted language, or intended comic energy genuinely supports that accent. Never rotate regional accents randomly. An explicit user choice overrides this policy.
- Record the resolved preset in `story.json`; do not leave `auto` as a value. Preserve `voice.name` only as a legacy advanced override, and fail closed if `voice.preset` and `voice.name` are both present. If neither is present, deterministically fall back to `mandarin-sunshine-male`.
- Set `voice.delivery` to `continuous`; use `per-beat` only for separately supplied, verified voice clips or an explicit segmented-read request. For continuous delivery, align each complete beat sentence from word-boundary timestamps captured in the same synthesis stream as the audio. Never infer semantic cuts by requiring a fixed number of silence gaps. Keep the 0.65-second interior-silence rule only as a quality failure. Never compress separate sentences into shot windows, remove silence with a stop-at-first-pause filter, or silently substitute another voice. Preserve the raw narration, word-boundary metadata, SRT transcript, `qa/narration-stem.wav`, per-sentence audit slices, and `qa/bgm-stem.wav`.
- Show every source in full by default with `contain`. Cropping requires `fit: cover` and explicit `allowCrop: true`; missing authorization fails closed.
- Duck instrumental BGM under speech, mix to one final audio stream, normalize near -15 LUFS, and keep true peak at or below -1.5 dBFS.
- Match the reference's motion source: video beats use one-frame hard cuts and keep their native motion. Static image beats after the opener automatically use the crop-safe `contain-settle` fallback (scale `0.96 → 1` over 8 frames, no opacity or translation) so a still-only montage does not freeze. An explicit `transitionIn: { "preset": "cut" }` may disable it. Do not add generic crossfades, slides, card frames, browser shells, fake device chrome, or decorative panels around evidence.
- A blue slanted banner is not a default template element. Use it only when the story explicitly requests one; otherwise treat such a banner in source footage as baked source content.
- Keep the lower region visually quiet for Channels overlays: at least the bottom 20% on native 3:4 and the bottom 30% on 9:16.
- Preserve source provenance with file SHA-256, decoded-image hash where applicable, video trim ranges, and stable source IDs.
- Fail closed on missing narration, incomplete sentence text, transcript coverage mismatch, any interior narration silence of 0.65 seconds or more, timing/count mismatch, loss of the final spoken word or configured tail hold, repeated fake sources, unlicensed BGM, silent stems, layout overflow, black frames, or wrong dimensions. Ignore codec/container padding after the intended narration window when deciding truncation.

Read [qa-contract.md](references/qa-contract.md) before approving a result.
