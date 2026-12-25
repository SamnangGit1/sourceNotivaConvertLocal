"""Shared local Whisper model and audio transcription helpers."""

import sys
import time
import os
from pathlib import Path

from faster_whisper import WhisperModel

BACKEND_DIR = Path(__file__).resolve().parents[1]
MODEL_HOME = Path(os.environ.get("NOTIVA_STT_MODEL_HOME", BACKEND_DIR / ".models" / "faster-whisper"))
_MODEL = None
_MODEL_STATUS = None


def get_model() -> WhisperModel:
    global _MODEL, _MODEL_STATUS
    if _MODEL is None:
        started = time.perf_counter()
        model_size = os.environ.get("NOTIVA_STT_MODEL", "small")
        model_path = Path(model_size)
        cached = model_path.exists() or any(
            (MODEL_HOME / f"models--Systran--faster-whisper-{model_size}" / "snapshots").glob("*/model.bin")
        )
        print(f"step=model_load_start model={model_size} cache={'hit' if cached else 'miss'} device=cpu compute_type=int8", file=sys.stderr, flush=True)
        _MODEL = WhisperModel(model_size, device="cpu", compute_type="int8", download_root=str(MODEL_HOME))
        _MODEL_STATUS = {"model": model_size, "cache": "hit" if cached else "miss", "device": "cpu", "computeType": "int8"}
        print(f"step=model_load duration_ms={int((time.perf_counter() - started) * 1000)} model={model_size} cache={_MODEL_STATUS['cache']}", file=sys.stderr, flush=True)
    return _MODEL


def get_model_status() -> dict[str, str]:
    get_model()
    assert _MODEL_STATUS is not None
    return _MODEL_STATUS


def decode_audio_chunks(audio_path: str, chunk_seconds: int = 30, overlap_seconds: float = 1.5):
    """Yield mono 16 kHz float audio windows, retaining a short overlap."""
    import av
    import numpy as np

    chunk_size = chunk_seconds * 16000
    overlap_size = int(overlap_seconds * 16000)
    pending = np.empty(0, dtype=np.float32)
    total_samples = 0
    with av.open(audio_path) as container:
        stream = next((stream for stream in container.streams if stream.type == "audio"), None)
        if stream is None:
            raise ValueError("No audio track found in the uploaded recording")
        resampler = av.AudioResampler(format="fltp", layout="mono", rate=16000)
        for frame in container.decode(stream):
            for converted in resampler.resample(frame):
                samples = converted.to_ndarray().reshape(-1).astype(np.float32, copy=False)
                total_samples += len(samples)
                pending = np.concatenate((pending, samples))
                while len(pending) >= chunk_size:
                    yield pending[:chunk_size]
                    pending = pending[chunk_size - overlap_size:]
        for converted in resampler.resample(None):
            samples = converted.to_ndarray().reshape(-1).astype(np.float32, copy=False)
            total_samples += len(samples)
            pending = np.concatenate((pending, samples))
    if total_samples == 0:
        raise ValueError("The uploaded recording contains no readable audio")
    if len(pending) > overlap_size:
        yield pending


def _join_chunk_text(previous: str, current: str) -> str:
    """Remove repeated words spoken in the overlap between adjacent chunks."""
    left = previous.split()
    right = current.split()
    normalized = lambda word: "".join(char.casefold() for char in word if char.isalnum())
    overlap = 0
    for size in range(min(12, len(left), len(right)), 0, -1):
        if [normalized(word) for word in left[-size:]] == [normalized(word) for word in right[:size]]:
            overlap = size
            break
    return " ".join([*left, *right[overlap:]]).strip()

def transcribe(audio_path: str, lang: str | None) -> dict:
    step_started = time.perf_counter()
    prompt = "\u179f\u17bc\u1798\u179f\u179a\u179f\u17c1\u179a\u1787\u17b6\u17a2\u1780\u17d2\u179f\u179a\u1781\u17d2\u1798\u17c2\u179a\u17d4" if lang == "km" else None
    text = ""
    detected_language = lang or ""
    audio_duration = 0.0
    chunk_count = 0
    chunks = iter(decode_audio_chunks(audio_path))
    while True:
        decode_started = time.perf_counter()
        try:
            audio = next(chunks)
        except StopIteration:
            break
        print(f"step=audio_decode duration_ms={int((time.perf_counter() - decode_started) * 1000)}", file=sys.stderr, flush=True)
        audio_duration += len(audio) / 16000
        inference_started = time.perf_counter()
        segments, info = get_model().transcribe(
            audio,
            language=lang,
            beam_size=3,
            vad_filter=True,
            initial_prompt=prompt,
            condition_on_previous_text=False,
            task="transcribe",
        )
        chunk_text = " ".join(segment.text.strip() for segment in segments).strip()
        print(f"step=transcription duration_ms={int((time.perf_counter() - inference_started) * 1000)} chunk={chunk_count + 1}", file=sys.stderr, flush=True)
        text = _join_chunk_text(text, chunk_text)
        detected_language = info.language or detected_language
        chunk_count += 1
    print(f"step=transcribe chunks={chunk_count} duration_ms={int((time.perf_counter() - step_started) * 1000)}", file=sys.stderr, flush=True)
    return {"text": text, "language": detected_language, "duration": max(0, audio_duration - 1.5 * max(0, chunk_count - 1))}
