/** Reusable microphone to transcript adapter; UI and XR decide how to trigger it. */
export type VoiceState = "idle" | "requesting" | "recording" | "transcribing";

export interface VoiceTranscription {
  text: string;
  language: string;
}

export type VoiceTranscriber = (
  audio: Blob,
  language: "en" | "sk" | "auto",
  signal: AbortSignal,
) => Promise<VoiceTranscription>;

export interface VoiceCallbacks {
  onState: (state: VoiceState) => void;
  onTranscript: (text: string) => void;
  onError: (message: string) => void;
}

export async function transcribeAudioRequest(
  audio: Blob,
  language: "en" | "sk" | "auto",
  signal: AbortSignal,
): Promise<VoiceTranscription> {
  const response = await fetch(
    `/api/v1/assistant/transcribe?language=${language}`,
    {
      method: "POST",
      headers: { "Content-Type": audio.type || "application/octet-stream" },
      body: audio,
      signal,
    },
  );
  const result = (await response.json()) as {
    text?: unknown;
    language?: unknown;
    error?: { message?: unknown };
  };
  if (!response.ok) {
    throw new Error(
      typeof result.error?.message === "string"
        ? result.error.message
        : "Speech recognition failed.",
    );
  }
  if (typeof result.text !== "string" || !result.text.trim()) {
    throw new Error("No speech detected.");
  }
  return {
    text: result.text.trim(),
    language:
      typeof result.language === "string" ? result.language : language,
  };
}

export class VoiceInput {
  private recorder?: MediaRecorder;
  private stream?: MediaStream;
  private timer?: ReturnType<typeof setTimeout>;
  private controller?: AbortController;
  private generation = 0;
  state: VoiceState = "idle";

  constructor(
    private readonly callbacks: VoiceCallbacks,
    private readonly transcribe: VoiceTranscriber = transcribeAudioRequest,
  ) {}

  private setState(state: VoiceState): void {
    this.state = state;
    this.callbacks.onState(state);
  }

  private release(): void {
    clearTimeout(this.timer);
    this.stream?.getTracks().forEach((track) => track.stop());
    this.stream = undefined;
    this.recorder = undefined;
  }

  async start(language: "en" | "sk" | "auto" = "auto"): Promise<void> {
    if (this.state !== "idle") return;
    const generation = ++this.generation;
    this.setState("requesting");
    try {
      const secureContext =
        typeof window !== "undefined" && window.isSecureContext;
      if (!secureContext || !navigator.mediaDevices?.getUserMedia) {
        throw new Error("Microphone access requires HTTPS or localhost.");
      }
      if (typeof MediaRecorder === "undefined") {
        throw new Error("Audio recording is unavailable in this browser.");
      }
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (generation !== this.generation) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      this.stream = stream;
      const mimeType = [
        "audio/webm;codecs=opus",
        "audio/ogg;codecs=opus",
        "audio/mp4",
      ].find((type) => MediaRecorder.isTypeSupported(type));
      const recorder = new MediaRecorder(
        stream,
        mimeType ? { mimeType } : undefined,
      );
      this.recorder = recorder;
      const chunks: Blob[] = [];
      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) chunks.push(event.data);
      };
      recorder.onerror = () => {
        if (generation !== this.generation) return;
        this.cancel();
        this.callbacks.onError("Recording failed. Please try again.");
      };
      recorder.onstop = () => {
        if (generation !== this.generation) return;
        const audio = new Blob(chunks, { type: recorder.mimeType });
        this.release();
        void this.transcribeAudio(audio, language, generation);
      };
      recorder.start(250);
      this.setState("recording");
      this.timer = setTimeout(() => this.stop(), 20_000);
    } catch (error) {
      if (generation !== this.generation) return;
      this.release();
      this.setState("idle");
      this.callbacks.onError(
        error instanceof Error ? error.message : "Microphone unavailable.",
      );
    }
  }

  stop(): void {
    if (this.recorder?.state === "recording") this.recorder.stop();
    clearTimeout(this.timer);
  }

  cancel(): void {
    ++this.generation;
    this.controller?.abort();
    if (this.recorder?.state === "recording") this.recorder.stop();
    this.release();
    this.setState("idle");
  }

  private async transcribeAudio(
    audio: Blob,
    language: "en" | "sk" | "auto",
    generation: number,
  ): Promise<void> {
    this.setState("transcribing");
    this.controller = new AbortController();
    const timeout = setTimeout(() => this.controller?.abort(), 90_000);
    try {
      const result = await this.transcribe(
        audio,
        language,
        this.controller.signal,
      );
      if (typeof result.text !== "string" || !result.text.trim()) {
        throw new Error("No speech detected.");
      }
      if (generation !== this.generation) return;
      this.setState("idle");
      this.callbacks.onTranscript(result.text.trim());
    } catch (error) {
      if (generation !== this.generation) return;
      this.setState("idle");
      this.callbacks.onError(
        error instanceof Error && error.name !== "AbortError"
          ? error.message
          : "Speech recognition timed out. Try a shorter phrase.",
      );
    } finally {
      clearTimeout(timeout);
    }
  }
}
