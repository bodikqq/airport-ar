"""Local EN/SK speech-to-text; audio is processed in memory and not archived."""
from __future__ import annotations

from io import BytesIO
import os
from pathlib import Path
import threading

import numpy as np

MAX_AUDIO_BYTES = 5 * 1024 * 1024
MAX_AUDIO_SECONDS = 30
SAMPLE_RATE = 16000
_model = None
_lock = threading.Lock()


class SpeechError(ValueError):
    pass


def load_model():
    global _model
    if _model is None:
        from faster_whisper import WhisperModel

        cache = Path(__file__).resolve().parents[1] / ".cache" / "whisper"
        _model = WhisperModel(
            os.getenv("AEROLENS_STT_MODEL", "small"),
            device="cpu", compute_type="int8", cpu_threads=4,
            download_root=str(cache),
        )
    return _model


def decode_audio(payload: bytes) -> np.ndarray:
    import av

    chunks = []
    count = 0
    try:
        with av.open(BytesIO(payload)) as container:
            resampler = av.AudioResampler(format="s16", layout="mono", rate=SAMPLE_RATE)
            for frame in container.decode(audio=0):
                for output in resampler.resample(frame):
                    values = output.to_ndarray().flatten()
                    count += values.size
                    if count > MAX_AUDIO_SECONDS * SAMPLE_RATE:
                        raise SpeechError("Recordings must be 30 seconds or shorter.")
                    chunks.append(values)
            for output in resampler.resample(None):
                values = output.to_ndarray().flatten()
                count += values.size
                if count > MAX_AUDIO_SECONDS * SAMPLE_RATE:
                    raise SpeechError("Recordings must be 30 seconds or shorter.")
                chunks.append(values)
    except SpeechError:
        raise
    except Exception as exc:
        raise SpeechError("The audio could not be decoded. Record a new phrase.") from exc
    if count < SAMPLE_RATE // 4:
        raise SpeechError("Recording is too short. Please speak a complete phrase.")
    return np.concatenate(chunks).astype(np.float32) / 32768.0


def transcribe(payload: bytes, language: str) -> dict:
    if language not in {"en", "sk", "auto"}:
        raise SpeechError("Choose English, Slovak, or automatic language detection.")
    if not payload or len(payload) > MAX_AUDIO_BYTES:
        raise SpeechError("Audio must be nonempty and no larger than 5 MB.")
    audio = decode_audio(payload)
    # Bound concurrent CPU work and protect lazy model initialization.
    if not _lock.acquire(blocking=False):
        raise SpeechError("Speech recognition is busy. Please try again shortly.")
    try:
        segments, info = load_model().transcribe(
            audio, language=None if language == "auto" else language,
            task="transcribe", beam_size=3, vad_filter=True,
            condition_on_previous_text=False,
        )
        text = " ".join(segment.text.strip() for segment in segments).strip()
        if not text:
            raise SpeechError("No speech detected. Please try again.")
        if info.language not in {"en", "sk"}:
            raise SpeechError("Please speak English or Slovak and record again.")
        return {"text": text, "language": info.language}
    finally:
        _lock.release()
