export type MicrophoneResultState = 'ok' | 'error';

export interface MicrophoneResult {
  state: MicrophoneResultState;
  message: string;
}

export function classifyMicrophoneFailure(error: unknown): string {
  const name =
    error != null && typeof error === 'object' && 'name' in error
      ? String((error as { name: unknown }).name)
      : '';
  switch (name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return 'Дозвіл на мікрофон відхилено. Змініть дозвіл сайту у Meta Quest Browser і повторіть.';
    case 'NotFoundError':
    case 'DevicesNotFoundError':
      return 'Мікрофон не знайдено. Перевірте, що Quest бачить вхідний аудіопристрій.';
    case 'NotReadableError':
    case 'TrackStartError':
      return 'Мікрофон зайнятий або недоступний. Закрийте інший запис і повторіть.';
    case 'OverconstrainedError':
      return 'Мікрофон не задовольняє аудіообмеження. Перевірте вибраний пристрій.';
    default:
      return `Перевірка мікрофона не вдалася${name ? ` (${name})` : ''}. Перегляньте console та дозволи сайту.`;
  }
}

/**
 * Must only be called from an explicit click handler. The stream is stopped
 * immediately; this is a permission smoke test, not voice capture.
 */
export async function runMicrophoneSmokeTest(): Promise<MicrophoneResult> {
  if (!window.isSecureContext) {
    return {
      state: 'error',
      message: 'Мікрофон потребує HTTPS secure context. Відкрийте Network URL.',
    };
  }
  if (!navigator.mediaDevices?.getUserMedia) {
    return {
      state: 'error',
      message: 'Цей браузер не надає getUserMedia. Для voice work потрібен інший runtime.',
    };
  }

  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: true,
      video: false,
    });
    const track = stream.getAudioTracks()[0];
    const label = track?.label || 'мікрофон';
    for (const activeTrack of stream.getTracks()) {
      activeTrack.stop();
    }
    return {
      state: 'ok',
      message: `Дозвіл надано: ${label}. Потік одразу зупинено; аудіо не записувалося.`,
    };
  } catch (error) {
    return { state: 'error', message: classifyMicrophoneFailure(error) };
  }
}
