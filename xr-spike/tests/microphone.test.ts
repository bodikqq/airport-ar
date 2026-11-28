import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  classifyMicrophoneFailure,
  runMicrophoneSmokeTest,
} from '../src/microphone.js';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('classifyMicrophoneFailure', () => {
  it.each([
    ['NotAllowedError', 'Дозвіл на мікрофон відхилено'],
    ['SecurityError', 'Дозвіл на мікрофон відхилено'],
    ['NotFoundError', 'Мікрофон не знайдено'],
    ['DevicesNotFoundError', 'Мікрофон не знайдено'],
    ['NotReadableError', 'Мікрофон зайнятий або недоступний'],
    ['TrackStartError', 'Мікрофон зайнятий або недоступний'],
    ['OverconstrainedError', 'Мікрофон не задовольняє аудіообмеження'],
  ])('maps %s to an actionable message', (name, expected) => {
    expect(classifyMicrophoneFailure({ name })).toContain(expected);
  });

  it('includes an unexpected DOM error name in the fallback message', () => {
    expect(classifyMicrophoneFailure({ name: 'AbortError' })).toContain(
      '(AbortError)',
    );
  });

  it('handles primitive failures without inventing an error name', () => {
    expect(classifyMicrophoneFailure('offline')).toBe(
      'Перевірка мікрофона не вдалася. Перегляньте console та дозволи сайту.',
    );
  });
});

describe('runMicrophoneSmokeTest', () => {
  it('rejects insecure context before touching media APIs', async () => {
    const getUserMedia = vi.fn();
    vi.stubGlobal('window', { isSecureContext: false });
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });

    await expect(runMicrophoneSmokeTest()).resolves.toEqual({
      state: 'error',
      message:
        'Мікрофон потребує HTTPS secure context. Відкрийте Network URL.',
    });
    expect(getUserMedia).not.toHaveBeenCalled();
  });

  it('reports a browser without getUserMedia', async () => {
    vi.stubGlobal('window', { isSecureContext: true });
    vi.stubGlobal('navigator', {});

    const result = await runMicrophoneSmokeTest();

    expect(result.state).toBe('error');
    expect(result.message).toContain('getUserMedia');
  });

  it('requests audio only, reports the label, and stops every returned track', async () => {
    const stopAudio = vi.fn();
    const stopVideo = vi.fn();
    const getUserMedia = vi.fn().mockResolvedValue({
      getAudioTracks: () => [{ label: 'Quest Microphone', stop: stopAudio }],
      getTracks: () => [
        { stop: stopAudio },
        { stop: stopVideo },
      ],
    });
    vi.stubGlobal('window', { isSecureContext: true });
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });

    const result = await runMicrophoneSmokeTest();

    expect(getUserMedia).toHaveBeenCalledWith({ audio: true, video: false });
    expect(result).toEqual({
      state: 'ok',
      message:
        'Дозвіл надано: Quest Microphone. Потік одразу зупинено; аудіо не записувалося.',
    });
    expect(stopAudio).toHaveBeenCalledOnce();
    expect(stopVideo).toHaveBeenCalledOnce();
  });

  it('uses a generic label when the stream exposes no labeled audio track', async () => {
    const stop = vi.fn();
    const getUserMedia = vi.fn().mockResolvedValue({
      getAudioTracks: () => [],
      getTracks: () => [{ stop }],
    });
    vi.stubGlobal('window', { isSecureContext: true });
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });

    const result = await runMicrophoneSmokeTest();

    expect(result.message).toContain('Дозвіл надано: мікрофон.');
    expect(stop).toHaveBeenCalledOnce();
  });

  it('turns a permission rejection into a user-facing error result', async () => {
    const getUserMedia = vi.fn().mockRejectedValue({ name: 'NotAllowedError' });
    vi.stubGlobal('window', { isSecureContext: true });
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });

    const result = await runMicrophoneSmokeTest();

    expect(result.state).toBe('error');
    expect(result.message).toContain('Дозвіл на мікрофон відхилено');
  });
});
