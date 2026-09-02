# QA contract

Approve only when all automated checks pass and the full video is watched at normal speed.

## Automated

- exactly one H.264 video stream and one AAC mixed audio stream;
- 1080×1440 or 1080×1920 at 30fps;
- configured duration and output duration differ by no more than 0.15 seconds;
- 24–40 seconds and 8–14 sentence beats;
- narration and BGM stems both exist, decode, and have non-trivial RMS energy;
- final integrated loudness between -17 and -13 LUFS, true peak no higher than -1 dBFS;
- no subtitle stream and no black segment over 0.5 seconds;
- every asset has provenance and a SHA-256 entry;
- pill, title, deck, and source band remain in frame at every sampled transition;
- every source defaults to complete `contain` display; any `cover` source has explicit `allowCrop: true` provenance;
- every transition has manifest parity; video and first beats use `cut`, while `contain-settle` stays within 4–10 frames and only affects complete `contain` images;
- no beat has speech/timing mismatch.
- continuous delivery has ordered word-boundary coverage for every complete beat sentence, captured in the same synthesis stream as the audio, with byte-recorded boundary metadata, transcript, and raw-narration SHA-256 provenance;
- the continuous narration stem preserves the last word plus the configured 0.3–0.8 second tail hold; codec/container padding after that window is excluded from truncation decisions. There is no interior silence of 0.65 seconds or more between the first and last spoken word;
- semantic beat boundaries come from aligned word timestamps, never from counting silence gaps; the recorded voice preset must resolve to the voice stored in the manifest;

## Visual review

- no player chrome is baked into the composition;
- direct source media is large and readable, with no card-inside-card treatment;
- title and deck remain fixed while source media and pill text change by sentence;
- inspect each still transition at its exact boundary, midpoint, and final frame; the image must visibly settle from 96% to 100% without a blank, overlap, opacity fade, or cropped edge;
- pill stays one line and never covers the evidence subject;
- lower region remains quiet for Channels overlays;
- every screenshot is complete; if a contained screenshot is too small to read, keep the full-view beat and add a separate, explicitly sourced detail beat rather than cropping the only view;
- the cover communicates the headline without relying on post description.

## Audio review

- narration is intelligible on phone speakers;
- narration is one continuous read unless separate clips were explicitly requested; every sentence is complete, with no first-pause truncation or forced per-shot time compression;
- BGM is instrumental, low, and audibly ducks under speech;
- there are no clipped syllables, harsh sentence joins, long accidental gaps, lyrics, or reused reference audio;
- the final sentence resolves cleanly; no loop jump is required.
