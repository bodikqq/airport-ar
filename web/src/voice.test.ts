import { afterEach, expect, it, vi } from "vitest";
import { VoiceInput } from "./voice";

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

function callbacks() {
  return { onState: vi.fn(), onTranscript: vi.fn(), onError: vi.fn() };
}

it("releases a stream arriving after cancellation without recording it", async () => {
  vi.stubGlobal("window", { isSecureContext: true });
  let resolve!: (stream: MediaStream) => void;
  const pending = new Promise<MediaStream>((r) => { resolve = r; });
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: () => pending } });
  vi.stubGlobal("MediaRecorder", class {});
  const cb = callbacks();
  const voice = new VoiceInput(cb);
  const starting = voice.start();
  voice.cancel();
  const stop = vi.fn();
  resolve({ getTracks: () => [{ stop }] } as unknown as MediaStream);
  await starting;
  expect(stop).toHaveBeenCalledOnce();
  expect(voice.state).toBe("idle");
  expect(cb.onTranscript).not.toHaveBeenCalled();
});

it("stops tracks and requests automatic detection before delivering text", async () => {
  vi.stubGlobal("window", { isSecureContext: true });
  const stop = vi.fn();
  vi.stubGlobal("navigator", { mediaDevices: {
    getUserMedia: async () => ({ getTracks: () => [{ stop }] }),
  } });
  class Recorder {
    static isTypeSupported() { return true; }
    state = "inactive";
    mimeType = "audio/webm";
    onstop?: () => void;
    start() { this.state = "recording"; }
    stop() { this.state = "inactive"; this.onstop?.(); }
  }
  vi.stubGlobal("MediaRecorder", Recorder);
  const fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ text: "Where is the cafe?", language: "en" }) });
  vi.stubGlobal("fetch", fetch);
  const cb = callbacks();
  const voice = new VoiceInput(cb);
  await voice.start();
  voice.stop();
  await vi.waitFor(() => expect(cb.onTranscript).toHaveBeenCalledWith("Where is the cafe?"));
  expect(fetch.mock.calls[0][0]).toContain("language=auto");
  expect(stop).toHaveBeenCalledOnce();
  expect(voice.state).toBe("idle");
});

it("reports microphone permission errors without sending audio", async () => {
  vi.stubGlobal("window", { isSecureContext: true });
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: async () => { throw new Error("Permission denied"); } } });
  vi.stubGlobal("MediaRecorder", class {});
  const cb = callbacks();
  const voice = new VoiceInput(cb);
  await voice.start();
  expect(cb.onError).toHaveBeenCalledWith("Permission denied");
  expect(voice.state).toBe("idle");
});
