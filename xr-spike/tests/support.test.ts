import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  detectImmersiveAr,
  type ImmersiveArSystem,
} from '../src/xr/support.js';

function xrSystem(result: boolean | Error): ImmersiveArSystem {
  return {
    isSessionSupported: vi.fn(async () => {
      if (result instanceof Error) {
        throw result;
      }
      return result;
    }),
  };
}

afterEach(()=>vi.useRealTimers());
describe('detectImmersiveAr', () => {
  it('returns an explicit error if the browser capability query never settles',async()=>{
    vi.useFakeTimers();
    const pending=detectImmersiveAr({secureContext:true,xr:{isSessionSupported:()=>new Promise(()=>{})}});
    await vi.advanceTimersByTimeAsync(5001);
    await expect(pending).resolves.toMatchObject({arSupported:null,error:expect.stringContaining('Перевірка WebXR')});
  });
  it('reports insecure context without probing the XR runtime', async () => {
    const xr = xrSystem(true);

    await expect(
      detectImmersiveAr({ secureContext: false, xr }),
    ).resolves.toEqual({
      secureContext: false,
      webXrAvailable: true,
      arSupported: false,
      error: null,
    });
    expect(xr.isSessionSupported).not.toHaveBeenCalled();
  });

  it('distinguishes a secure context without WebXR', async () => {
    await expect(
      detectImmersiveAr({ secureContext: true, xr: null }),
    ).resolves.toEqual({
      secureContext: true,
      webXrAvailable: false,
      arSupported: false,
      error: null,
    });
  });

  it.each([true, false])(
    'returns the immersive-ar capability result %s',
    async (supported) => {
      const xr = xrSystem(supported);

      await expect(
        detectImmersiveAr({ secureContext: true, xr }),
      ).resolves.toEqual({
        secureContext: true,
        webXrAvailable: true,
        arSupported: supported,
        error: null,
      });
      expect(xr.isSessionSupported).toHaveBeenCalledOnce();
      expect(xr.isSessionSupported).toHaveBeenCalledWith('immersive-ar');
    },
  );

  it('surfaces a policy rejection as an unknown capability, not unsupported', async () => {
    const xr = xrSystem(new Error('Permissions policy blocks XR'));

    await expect(
      detectImmersiveAr({ secureContext: true, xr }),
    ).resolves.toEqual({
      secureContext: true,
      webXrAvailable: true,
      arSupported: null,
      error: 'Permissions policy blocks XR',
    });
  });

  it('uses an error-like name when the rejection has no Error message', async () => {
    const xr: ImmersiveArSystem = {
      isSessionSupported: vi.fn(async () => {
        throw { name: 'SecurityError' };
      }),
    };

    await expect(
      detectImmersiveAr({ secureContext: true, xr }),
    ).resolves.toMatchObject({ arSupported: null, error: 'SecurityError' });
  });
});
