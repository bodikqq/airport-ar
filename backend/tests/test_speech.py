from io import BytesIO
from types import SimpleNamespace
import wave

import numpy as np
import pytest
from fastapi.testclient import TestClient

import app.main as main
from app import speech


def wav(seconds=1):
    output = BytesIO()
    with wave.open(output, "wb") as audio:
        audio.setnchannels(1)
        audio.setsampwidth(2)
        audio.setframerate(16000)
        audio.writeframes(np.zeros(int(seconds * 16000), dtype=np.int16).tobytes())
    return output.getvalue()


def test_decode_and_duration_limit():
    assert speech.decode_audio(wav()).shape == (16000,)
    with pytest.raises(speech.SpeechError, match="30 seconds"):
        speech.decode_audio(wav(31))
    with pytest.raises(speech.SpeechError, match="decoded"):
        speech.decode_audio(b"not an audio file")


def test_auto_detect_and_empty_speech(monkeypatch):
    def fake_transcribe(audio, **kwargs):
        assert kwargs['language'] is None
        assert kwargs['task'] == 'transcribe'
        return iter([SimpleNamespace(text=" Kde je kaviareň? ")]), SimpleNamespace(language='sk')
    monkeypatch.setattr(speech, 'load_model', lambda: SimpleNamespace(transcribe=fake_transcribe))
    assert speech.transcribe(wav(), 'auto') == {'text': 'Kde je kaviareň?', 'language': 'sk'}
    monkeypatch.setattr(speech, 'load_model', lambda: SimpleNamespace(
        transcribe=lambda *a, **k: (iter([]), SimpleNamespace(language='en'))))
    with pytest.raises(speech.SpeechError, match="No speech"):
        speech.transcribe(wav(), 'auto')


def test_endpoint_and_failures(monkeypatch):
    client = TestClient(main.app)
    monkeypatch.setattr(main, 'transcribe', lambda audio, language: {'text': 'Hello', 'language': 'en'})
    result = client.post('/api/v1/assistant/transcribe', content=wav())
    assert result.status_code == 200
    assert result.json()['text'] == 'Hello'
    assert client.post('/api/v1/assistant/transcribe', content=b'x' * (speech.MAX_AUDIO_BYTES + 1)).status_code == 413
    monkeypatch.setattr(main, 'transcribe', speech.transcribe)
    assert client.post('/api/v1/assistant/transcribe?language=invalid', content=wav()).status_code == 422


def test_busy_does_not_run_model():
    speech._lock.acquire()
    try:
        with pytest.raises(speech.SpeechError, match="busy"):
            speech.transcribe(wav(), 'en')
    finally:
        speech._lock.release()
