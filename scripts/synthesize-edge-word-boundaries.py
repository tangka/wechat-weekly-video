#!/usr/bin/env python3
"""Synthesize one continuous narration and preserve word-boundary timing."""

from __future__ import annotations

import argparse
import asyncio
import hashlib
import json
from pathlib import Path

import edge_tts


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--text", required=True)
    parser.add_argument("--voice", required=True)
    parser.add_argument("--rate", required=True)
    parser.add_argument("--pitch", required=True)
    parser.add_argument("--media", required=True)
    parser.add_argument("--boundaries", required=True)
    return parser.parse_args()


async def synthesize(args: argparse.Namespace) -> None:
    media_path = Path(args.media).resolve()
    boundaries_path = Path(args.boundaries).resolve()
    media_path.parent.mkdir(parents=True, exist_ok=True)
    boundaries_path.parent.mkdir(parents=True, exist_ok=True)

    audio_chunks: list[bytes] = []
    boundaries: list[dict[str, object]] = []
    communicate = edge_tts.Communicate(
        args.text,
        args.voice,
        rate=args.rate,
        pitch=args.pitch,
        boundary="WordBoundary",
    )
    async for item in communicate.stream():
        if item["type"] == "audio":
            audio_chunks.append(item["data"])
        elif item["type"] == "WordBoundary":
            boundaries.append(
                {
                    "text": item["text"],
                    "offsetSeconds": round(item["offset"] / 10_000_000, 6),
                    "durationSeconds": round(item["duration"] / 10_000_000, 6),
                }
            )

    audio = b"".join(audio_chunks)
    if not audio:
        raise RuntimeError("continuous narration returned no audio")
    if not boundaries:
        raise RuntimeError("continuous narration returned no word boundaries")

    media_tmp = media_path.with_suffix(f"{media_path.suffix}.tmp")
    boundaries_tmp = boundaries_path.with_suffix(f"{boundaries_path.suffix}.tmp")
    media_tmp.write_bytes(audio)
    boundaries_tmp.write_text(
        json.dumps(
            {
                "schemaVersion": 1,
                "textSha256": hashlib.sha256(args.text.encode("utf-8")).hexdigest(),
                "boundaries": boundaries,
            },
            ensure_ascii=False,
            indent=2,
        )
        + "\n",
        encoding="utf-8",
    )
    media_tmp.replace(media_path)
    boundaries_tmp.replace(boundaries_path)


def main() -> None:
    asyncio.run(synthesize(parse_args()))


if __name__ == "__main__":
    main()
