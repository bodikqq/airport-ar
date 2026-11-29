# Voice input

Click the microphone beside Send, allow browser microphone access, and speak English or Slovak. Click it again to finish; recording also stops after 20 seconds. The backend detects the language automatically, transcribes the recording, and the web client submits the text through the existing assistant flow. Escape cancels recording or transcription.

Run the usual backend and web development servers. Install `backend/requirements.txt` in the backend virtual environment first. The backend uses local `faster-whisper` with the multilingual `small` model on CPU. The first recognition downloads model files to the ignored `backend/.cache/whisper` directory. Later requests reuse the model. Set `AEROLENS_STT_MODEL` to change the model.

`POST /api/v1/assistant/transcribe` accepts raw audio bytes with their audio Content-Type. The optional `language` query parameter defaults to `auto`; `en` and `sk` are also supported. A successful response contains `text` and `language`. Audio is processed in memory, with limits of 5 MB and 30 seconds; only one recognition runs at a time. Short or noisy recordings can produce incorrect language detection.

The browser needs HTTPS or localhost and MediaRecorder support. The DOM-free `VoiceInput` in `shared/src/core/voice-input.ts` exposes reusable `start`, `stop`, and `cancel` controls; `web/src/voice.ts` re-exports it for the web page. An XR interface can inject its own transcription transport and trigger the same flow later. Headset microphone permissions and recording still need device testing.

Validation: backend speech tests cover decoding, limits, automatic language selection, contention, and the endpoint. Web tests cover permission cancellation, recording/transcription, and permission denial. A synthetic English WAV was transcribed through the running endpoint with automatic language detection; physical microphone and Slovak speech require manual testing.
