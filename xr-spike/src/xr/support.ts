import { bootStage } from '../boot-stage.js';

export interface ImmersiveArSystem {
  isSessionSupported(mode: 'immersive-ar'): Promise<boolean>;
}

export interface SupportProbeInput {
  secureContext: boolean;
  xr: ImmersiveArSystem | null;
}

export interface ImmersiveArSupport {
  secureContext: boolean;
  webXrAvailable: boolean;
  arSupported: boolean | null;
  /** Present when capability detection itself failed (for example, policy). */
  error: string | null;
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  if (error != null && typeof error === 'object' && 'name' in error) {
    return String((error as { name: unknown }).name);
  }
  return String(error);
}

/**
 * Capability detection must not request an XR session. MDN documents that
 * isSessionSupported('immersive-ar') resolves false when unsupported and may
 * reject when a permissions policy blocks the query.
 */
export async function detectImmersiveAr(
  input: SupportProbeInput,
): Promise<ImmersiveArSupport> {
  if (!input.secureContext) {
    return {
      secureContext: false,
      webXrAvailable: input.xr != null,
      arSupported: false,
      error: null,
    };
  }
  if (input.xr == null) {
    return {
      secureContext: true,
      webXrAvailable: false,
      arSupported: false,
      error: null,
    };
  }

  try {
    return {
      secureContext: true,
      webXrAvailable: true,
      arSupported: await bootStage('Перевірка WebXR',()=>input.xr!.isSessionSupported('immersive-ar'),5000),
      error: null,
    };
  } catch (error) {
    return {
      secureContext: true,
      webXrAvailable: true,
      arSupported: null,
      error: errorMessage(error),
    };
  }
}
