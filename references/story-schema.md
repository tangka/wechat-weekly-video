# Story schema

Pass one JSON file to `create-project.mjs`.

```json
{
  "schemaVersion": 1,
  "aspect": "3:4",
  "headline": {
    "runs": [
      { "text": "Claude发布物理世界的" },
      { "text": "MCP", "accent": true }
    ]
  },
  "deck": [
    "网友直呼：物理AI的Claude Code时刻",
    "实验室、机器人、工厂都要被Agent接管"
  ],
  "voice": {
    "mode": "tts",
    "delivery": "continuous",
    "provider": "edge-tts",
    "preset": "mandarin-sunshine-male",
    "selectionMode": "skill-selected",
    "tailHold": 0.6,
    "maxDuration": 30
  },
  "music": {
    "file": "/absolute/instrumental.mp3",
    "title": "Track title",
    "source": "catalog URL or ID",
    "license": "license name",
    "instrumentalVerified": true
  },
  "transition": {
    "preset": "contain-settle",
    "durationFrames": 8
  },
  "beats": [
    {
      "id": "b01",
      "asset": "/absolute/source.png",
      "sourceId": "official-url-or-post-id",
      "speech": "一觉醒来，Anthropic发布了物理世界的MCP。",
      "capsule": "Anthropic发布物理世界的MCP",
      "duration": 2.8,
      "fit": "contain",
      "focalPoint": { "x": 0.5, "y": 0.5 }
    },
    {
      "id": "b02",
      "asset": "/absolute/source.mp4",
      "sourceId": "official-video-id",
      "trimIn": 4.2,
      "speech": "它可以直接连接实验设备。",
      "capsule": "可以连接实验设备",
      "duration": 2.4,
      "fit": "contain"
    }
  ]
}
```

Rules:

- `aspect` is `3:4` by default or `9:16` when explicitly requested.
- `headline.runs` contains 1–3 runs and at most one accent run. Combined length must fit one or two lines.
- `deck` contains one or two fixed lines.
- `voice.mode` is `tts` or `files`. For TTS, the skill chooses and records one `voice.preset`: `mandarin-sunshine-male`, `mandarin-lively-female`, `liaoning-humorous-female`, or `shaanxi-bright-female`. Technology, business, and factual news default to `mandarin-sunshine-male`; lighter product or service stories may use `mandarin-lively-female`; regional presets require a genuine subject, language, or comic-tone fit and are never randomized. A user-selected preset has priority. `files` requires `voiceFile` on every beat.
- Do not write `preset: auto`: the chosen preset must be stable in the story. If neither `preset` nor the legacy advanced `name` override is present, generation falls back to `mandarin-sunshine-male`. A preset is a fixed voice/rate/pitch combination and cannot be combined with `name`, `rate`, or `pitch`. Use the legacy advanced `name` path only when an explicitly requested custom combination is necessary.
- `voice.delivery` is `continuous` or `per-beat`. Edge TTS defaults to `continuous`: all beat sentences are synthesized in one request, word-boundary timestamps captured from that same stream must cover them exactly in order, and those timestamps drive visual cuts and the generated SRT. Silence detection remains a long-gap QA check and never supplies semantic boundaries. Use `per-beat` only for supplied separate clips or an explicitly segmented read.
- In continuous mode every `speech` value must be one complete sentence ending in `。！？!?…`. `tailHold` is 0.3–0.8 seconds and defaults to 0.6. `maxDuration` is 24–40 seconds; set it to 30 for a sub-30-second deliverable.
- `beats` contains 8–14 ordered entries. IDs are unique. `speech`, `capsule`, `asset`, and `sourceId` are required.
- In `per-beat` mode, `duration` is required at 1.4–5.5 seconds and total duration is 24–40 seconds; speech must finish at least 0.12 seconds before the beat ends. In `continuous` mode, declared beat durations are ignored: each derived sentence window must still land within 1.4–5.5 seconds and the whole video remains 24–40 seconds.
- Image assets are copied as-is after decode validation. Video assets are trimmed, converted to H.264/yuv420p/30fps, and stripped of audio.
- `trimIn` defaults to zero. The requested range must be within the source duration.
- `fit` defaults to `contain`, so the complete source remains visible. `cover` is allowed only with `allowCrop: true`; use it only when the user explicitly accepts cropping.
- `focalPoint.x/y` are 0–1 and default to 0.5.
- `transition` supplies a project-level transition default; `transitionIn` overrides one beat. Supported presets are `cut` and `contain-settle`.
- Video beats and the first beat always resolve to `cut`. Later image beats default to `contain-settle` when no transition is declared: scale `0.96 → 1` over 8 frames with no opacity or translation. This preserves the complete `contain` image while replacing the native movement a video clip would have supplied.
- `contain-settle` accepts 4–10 frames and requires `fit: contain` with `allowCrop: false`. `cut` uses zero frames.
- `blueTerm` is optional: `{ "text": "...", "subtext": "..." }`. It is not added unless requested.
- `music` metadata and `instrumentalVerified: true` are mandatory.
