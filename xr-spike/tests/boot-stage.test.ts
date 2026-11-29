import { afterEach, describe, expect, it, vi } from 'vitest';
import { bootStage } from '../src/boot-stage.js';

afterEach(()=>vi.useRealTimers());
describe('bounded application startup',()=>{
  it('exits initialization when an SDK import never resolves',async()=>{
    vi.useFakeTimers();
    const failed=vi.fn();
    void bootStage('Завантаження XR-модулів',()=>new Promise(()=>{}),1000).catch(failed);
    await vi.advanceTimersByTimeAsync(1001);
    expect(failed).toHaveBeenCalledOnce();
    expect(failed.mock.calls[0][0].message).toContain('Завантаження XR-модулів');
  });
  it('cleans up a world that arrives after the startup deadline',async()=>{
    vi.useFakeTimers();
    const world={destroy:vi.fn()},dispose=vi.fn((value:typeof world)=>value.destroy());
    let resolve!:(value:typeof world)=>void;
    const failed=vi.fn();
    void bootStage('Створення сцени',()=>new Promise<typeof world>(r=>{resolve=r;}),1000,dispose).catch(failed);
    await vi.advanceTimersByTimeAsync(1001);resolve(world);await Promise.resolve();await Promise.resolve();
    expect(failed).toHaveBeenCalledOnce();expect(world.destroy).toHaveBeenCalledOnce();
  });
  it('returns a successful result without a later timeout',async()=>{
    vi.useFakeTimers();const failed=vi.fn();
    await expect(bootStage('Сцена',async()=>42,1000).catch(failed)).resolves.toBe(42);
    await vi.advanceTimersByTimeAsync(2000);expect(failed).not.toHaveBeenCalled();
  });
  it('preserves load errors instead of leaving the UI pending',async()=>{
    const failure=new Error('Unable to load SDK chunk');
    await expect(bootStage('Модулі',async()=>{throw failure;},1000)).rejects.toBe(failure);
  });
});
