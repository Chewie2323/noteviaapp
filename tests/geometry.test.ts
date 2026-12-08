import { describe, it, expect } from 'vitest';
import { StrokeGeometry, geometryFromPoints, widthRatio, buildOutline } from '@/canvas/inkGeometry';

const circle = (n: number, r = 100, p: (i: number) => number = () => 0.4) => {
  const a: number[] = [];
  for (let i = 0; i <= n; i++) { const t = (i / n) * Math.PI * 2; a.push(200 + Math.cos(t) * r, 200 + Math.sin(t) * r, p(i)); }
  return a;
};

describe('pressure → width', () => {
  it('is monotonic over the whole range', () => {
    let prev = 0;
    for (let p = 0; p <= 1.0001; p += 0.01) { const w = widthRatio(p, 1); expect(w).toBeGreaterThanOrEqual(prev); prev = w; }
  });
  it('light is clearly thinner than firm', () => {
    expect(widthRatio(0.1, 1)).toBeLessThan(0.6);
    expect(widthRatio(0.9, 1)).toBeGreaterThan(1.7);
    expect(widthRatio(0.9, 1) / widthRatio(0.1, 1)).toBeGreaterThan(3);
  });
  it('no pressure / gain 0 = constant width', () => {
    expect(widthRatio(-1, 1)).toBe(1);
    expect(widthRatio(0.9, 0)).toBe(1);
  });
});

describe('stroke geometry', () => {
  it('passes through every real sample (no lag, no corner cutting)', () => {
    const pts = circle(40);
    const g = geometryFromPoints(pts, { size: 3, gain: 1 });
    const S = g.samples();
    for (let i = 0; i < pts.length; i += 3) {
      let best = Infinity;
      for (let j = 0; j < S.length; j += 3) best = Math.min(best, Math.hypot(S[j] - pts[i], S[j + 1] - pts[i + 1]));
      expect(best).toBeLessThan(1e-6);
    }
  });
  it('incremental build equals one-shot build exactly (no pop when the pen lifts)', () => {
    const pts = circle(60, 120, (i) => 0.1 + 0.8 * Math.abs(Math.sin(i / 7)));
    const a = new StrokeGeometry({ size: 4, gain: 1 });
    for (let i = 0; i < pts.length; i += 3) a.push(pts[i], pts[i + 1], pts[i + 2]);
    const b = geometryFromPoints(pts, { size: 4, gain: 1 });
    expect(a.samples()).toEqual(b.samples());
    expect(a.outline().poly).toEqual(b.outline().poly);
  });
  it('previewing predicted points never changes the real stroke', () => {
    const pts = circle(30);
    const g = geometryFromPoints(pts, { size: 3, gain: 1 });
    const before = g.samples().slice();
    g.samples([310, 210, 0.4, 315, 220, 0.4]);
    expect(g.samples()).toEqual(before);
    expect(g.count).toBe(pts.length / 3);
  });
  it('width follows pressure along the stroke and never jumps', () => {
    // light → firm → light, with a violent spike in the middle
    const pts: number[] = [];
    for (let i = 0; i < 120; i++) pts.push(10 + i * 2, 50, i < 40 ? 0.1 : i < 80 ? 0.9 : 0.1);
    pts[3 * 60 + 2] = 0.02; pts[3 * 61 + 2] = 1;   // sensor glitch
    const S = geometryFromPoints(pts, { size: 3, gain: 1 }).samples();
    const r = (x: number) => { for (let j = 0; j < S.length; j += 3) if (S[j] >= x) return S[j + 2]; return 0; };
    expect(r(30)).toBeLessThan(1.0);          // light section is thin
    expect(r(130)).toBeGreaterThan(1.9);      // firm section is thick
    let maxStep = 0;
    for (let j = 3; j < S.length; j += 3) maxStep = Math.max(maxStep, Math.abs(S[j + 2] - S[j - 1]) / Math.hypot(S[j] - S[j - 3], S[j + 1] - S[j - 2]));
    expect(maxStep).toBeLessThanOrEqual(0.25 + 1e-9);   // width change per px is capped
  });
  it('constant width when the input has no pressure', () => {
    const S = geometryFromPoints(circle(50).map((v, i) => (i % 3 === 2 ? -1 : v)), { size: 3, gain: 1 }).samples();
    for (let j = 2; j < S.length; j += 3) expect(S[j]).toBeCloseTo(1.5, 9);
  });
  it('dot, two-point and long fast strokes all produce a closed outline', () => {
    expect(geometryFromPoints([5, 5, 0.3], { size: 3, gain: 1 }).outline().poly.length).toBeGreaterThanOrEqual(20);
    expect(geometryFromPoints([5, 5, 0.3, 40, 8, 0.5], { size: 3, gain: 1 }).outline().poly.length).toBeGreaterThanOrEqual(20);
    const fast = geometryFromPoints([0, 0, 0.3, 90, 40, 0.3, 40, 160, 0.5, 300, 20, 0.4], { size: 3, gain: 1 });
    const S = fast.samples();
    for (let j = 3; j < S.length; j += 3) expect(Math.hypot(S[j] - S[j - 3], S[j + 1] - S[j - 2])).toBeLessThan(2.6);   // dense, no gaps
  });
  it('spline stays near the pen path between sparse samples (no overshoot)', () => {
    // 4 corners of a square sampled 100px apart (far sparser than real handwriting): centripetal spline overshoots ~12% at most
    const S = geometryFromPoints([0, 0, 0.3, 100, 0, 0.3, 100, 100, 0.3, 0, 100, 0.3], { size: 2, gain: 1 }).samples();
    for (let j = 0; j < S.length; j += 3) { expect(S[j]).toBeGreaterThan(-15); expect(S[j]).toBeLessThan(115); expect(S[j + 1]).toBeGreaterThan(-15); expect(S[j + 1]).toBeLessThan(115); }
  });
  it('a circle written with real samples reproduces as a circle', () => {
    const S = geometryFromPoints(circle(36, 100), { size: 2, gain: 1 }).samples();
    let worst = 0;
    for (let j = 0; j < S.length; j += 3) worst = Math.max(worst, Math.abs(Math.hypot(S[j] - 200, S[j + 1] - 200) - 100));
    expect(worst).toBeLessThan(0.6);
  });
  it('outline orientation flag matches the polygon', () => {
    const o = buildOutline(geometryFromPoints(circle(40), { size: 3, gain: 1 }).samples());
    let a = 0; const n = o.poly.length / 2;
    for (let i = 0; i < n; i++) { const j = (i + 1) % n; a += o.poly[i * 2] * o.poly[j * 2 + 1] - o.poly[j * 2] * o.poly[i * 2 + 1]; }
    expect(a > 0).toBe(o.ccw);
  });
});
