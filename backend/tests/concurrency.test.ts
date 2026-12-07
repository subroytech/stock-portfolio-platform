import { createLimiter } from '../src/utils/concurrency';

describe('createLimiter', () => {
  test('never runs more than `limit` tasks at once and runs them all', async () => {
    const limit = createLimiter(3);
    let active = 0;
    let peak = 0;
    const task = async (n: number) => {
      active++; peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 5));
      active--;
      return n;
    };
    const out = await Promise.all(Array.from({ length: 20 }, (_, i) => limit(() => task(i))));
    expect(peak).toBe(3);
    expect(out).toEqual(Array.from({ length: 20 }, (_, i) => i));
  });

  test('a rejected task frees its slot', async () => {
    const limit = createLimiter(1);
    await expect(limit(() => Promise.reject(new Error('x')))).rejects.toThrow('x');
    await expect(limit(() => Promise.resolve(7))).resolves.toBe(7);
  });
});

import { createRateWindow } from '../src/utils/concurrency';
describe('createRateWindow', () => {
  test('admits `max` calls immediately, then makes the next one wait for the window to roll', async () => {
    const take = createRateWindow(2, 120);
    const t0 = Date.now();
    await take(); await take();
    expect(Date.now() - t0).toBeLessThan(60);
    await take();
    expect(Date.now() - t0).toBeGreaterThanOrEqual(115);
  });
});
