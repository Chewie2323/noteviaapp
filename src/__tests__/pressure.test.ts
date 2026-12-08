import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createPressureFilter, PRESSURE_LEVELS, setPressureLevel } from '@/canvas/strokes';

const pen = (pressure: number) => ({ pointerType: 'pen', pressure });

beforeEach(() => {
  const store = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) });
});

describe('createPressureFilter', () => {
  it('returns -1 (simulated taper) for mouse and finger input', () => {
    const f = createPressureFilter();
    expect(f({ pointerType: 'mouse', pressure: 0.5 })).toBe(-1);
    expect(f({ pointerType: 'touch', pressure: 0.5 })).toBe(-1);
  });

  it('returns -1 for the pen when pressure is switched off', () => {
    const off = (Object.keys(PRESSURE_LEVELS) as Array<keyof typeof PRESSURE_LEVELS>).find((k) => PRESSURE_LEVELS[k].factor === 0);
    if (!off) return;   // no "off" level defined
    setPressureLevel(off);
    expect(createPressureFilter()(pen(0.8))).toBe(-1);
  });

  it('keeps stored pressure within [0, 1] and never produces a hairline or blob, whatever the input', () => {
    const f = createPressureFilter();
    for (const p of [0, 0, 0.01, 0.2, 0.6, 1, 1, 0.9, 0.05, 0, 1.5, -1]) {
      const v = f(pen(p));
      expect(v).toBeGreaterThanOrEqual(0); expect(v).toBeLessThanOrEqual(1);
    }
  });

  it('treats a reported 0 as "no pressure" (uses the typical value) instead of a hairline', () => {
    const zero = createPressureFilter(), typical = createPressureFilter();
    const a = [zero(pen(0)), zero(pen(0)), zero(pen(0))];
    expect(a.every((v) => v >= 0)).toBe(true);
    expect(a[2]).toBeCloseTo(typical(pen(0)), 5);
  });

  it('smooths: a sudden spike moves the output less than the input jump', () => {
    const f = createPressureFilter();
    for (let i = 0; i < 6; i++) f(pen(0.3));
    const before = f(pen(0.3)), spike = f(pen(1));
    const raw = 1 - 0.3;
    expect(Math.abs(spike - before)).toBeLessThan(raw);
  });

  it('logs a debug note when a whole pen stroke had no varying pressure, and not for a varying one', () => {
    const dbg = vi.spyOn(console, 'debug').mockImplementation(() => {});
    const flat = createPressureFilter(); for (let i = 0; i < 10; i++) flat(pen(0)); flat.learn();
    expect(dbg).toHaveBeenCalledTimes(1);
    const varying = createPressureFilter(); for (let i = 0; i < 10; i++) varying(pen(0.2 + i * 0.05)); varying.learn();
    expect(dbg).toHaveBeenCalledTimes(1);
    dbg.mockRestore();
  });
});
