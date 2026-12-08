/**
 * Pressure-true stroke geometry (stroke format v2). Pure maths: no DOM, so it runs identically on the writer's iPad, on every
 * viewer's screen and in unit tests.
 *
 * What it does, in order:
 *  1. Keeps the pen's real samples. Points are never moved or "streamlined", so the shape you wrote is the shape you get.
 *  2. Interpolates between samples with a centripetal Catmull-Rom spline. It passes THROUGH every sample (no lag, no cutting
 *     corners) and cannot overshoot or loop on unevenly spaced samples, which is exactly what fast handwriting produces.
 *  3. Maps the pen's real pressure to line width with a fixed, monotonic curve. Nothing is learned, randomised or animated.
 *  4. Removes sensor noise from pressure over a short DISTANCE along the stroke (not over time), and limits how fast the width
 *     may change per pixel travelled, so the width never jumps even if the sensor does.
 *  5. Builds one closed outline with round caps. The same samples always give the same outline.
 *
 * The geometry is built incrementally while the pen moves: samples that can no longer change are kept, only the last couple
 * of segments are recomputed each frame. Building the whole stroke at once gives exactly the same result, so the preview
 * never "pops" when the pen lifts.
 */

export type PenKindLite = 'ballpoint' | 'fountain' | 'pencil' | 'highlighter';

/** How strongly each pen reacts to pressure (1 = reference curve, 0 = constant width). */
export const PEN_PRESSURE_GAIN: Record<PenKindLite, number> = { ballpoint: 0.9, fountain: 1.2, pencil: 1, highlighter: 0 };

/**
 * Width multiplier for a pressure value in 0..1. Fixed and monotonic:
 *   p = 0.0 → 0.30×   p = 0.1 → 0.54×   p = 0.3 → 0.91×   p = 0.5 → 1.19×   p = 1.0 → 2.00×
 * (at gain 1). The nominal thickness chosen in the toolbar is therefore what you get at an ordinary writing pressure, lighter
 * touches are visibly thinner and firm presses visibly thicker, across the pen's whole range.
 * A negative pressure means "this input has no pressure" (mouse, finger): constant width.
 */
export function widthRatio(p: number, gain: number): number {
  if (!(p >= 0) || gain === 0) return 1;
  const r = 0.3 + 1.7 * Math.pow(p > 1 ? 1 : p, 0.85);
  return Math.max(0.15, 1 + gain * (r - 1));
}

const MIN_STEP = 0.3;        // samples closer than this (logical px) are the same sample
const PRESSURE_SPAN = 3;     // pressure noise is averaged over roughly this much pen travel (logical px)
const MAX_SLOPE = 0.25;      // the radius may change by at most this much per px of pen travel
const SPLINE_STEP = 1.5;     // spacing of the interpolated samples (logical px)
const MAX_SUBDIV = 160;

export interface GeomOptions { size: number; gain: number; round?: boolean }
export interface Outline { poly: number[]; disks: number[]; ccw: boolean }

export class StrokeGeometry {
  readonly size: number;
  readonly gain: number;
  readonly round: boolean;
  /** raw points, flat [x, y, pressure, …] (pressure < 0: none) */
  pts: number[] = [];
  private F: number[] = [];      // filtered pressure per point
  private R: number[] = [];      // radius per point (slew limited)
  private S: number[] = [];      // stable interpolated samples, flat [x, y, r, …]
  private stableSeg = 0;         // segments [0, stableSeg) are in S

  constructor(o: GeomOptions) { this.size = o.size; this.gain = o.gain; this.round = o.round !== false; }

  get count() { return this.pts.length / 3; }

  /** Add the next pen sample. Returns false if it was merged into the previous one (too close to matter). */
  push(x: number, y: number, p: number): boolean {
    if (!this.addRaw(x, y, p)) return false;
    this.commit();
    return true;
  }

  private addRaw(x: number, y: number, p: number): boolean {
    const n = this.count, P = this.pts;
    let d = 0;
    if (n) {
      d = Math.hypot(x - P[(n - 1) * 3], y - P[(n - 1) * 3 + 1]);
      if (d < MIN_STEP) return false;
    }
    const hasP = p >= 0 && this.gain !== 0;
    let f = hasP ? p : -1;
    if (hasP && n && this.F[n - 1] >= 0) f = this.F[n - 1] + (p - this.F[n - 1]) * (1 - Math.exp(-d / PRESSURE_SPAN));
    const target = (this.size / 2) * widthRatio(f, this.gain);
    let r = target;
    if (n) { const lim = MAX_SLOPE * d, prev = this.R[n - 1]; r = Math.min(prev + lim, Math.max(prev - lim, target)); }
    P.push(x, y, p); this.F.push(f); this.R.push(r);
    return true;
  }

  private commit() {
    const n = this.count;
    if (n === 1) { this.S.push(this.pts[0], this.pts[1], this.R[0]); return; }
    // a segment is final once the point after it exists (the spline needs one point of look-ahead)
    while (this.stableSeg <= n - 3) { this.emit(this.stableSeg, this.S); this.stableSeg++; }
  }

  /** Interpolated samples for segment k (from point k to point k+1), appended without the start point (it is already there). */
  private emit(k: number, out: number[]) {
    const n = this.count, P = this.pts, R = this.R;
    const x1 = P[k * 3], y1 = P[k * 3 + 1], x2 = P[(k + 1) * 3], y2 = P[(k + 1) * 3 + 1];
    const x0 = k > 0 ? P[(k - 1) * 3] : 2 * x1 - x2, y0 = k > 0 ? P[(k - 1) * 3 + 1] : 2 * y1 - y2;
    const x3 = k + 2 < n ? P[(k + 2) * 3] : 2 * x2 - x1, y3 = k + 2 < n ? P[(k + 2) * 3 + 1] : 2 * y2 - y1;
    if (k === 0 && out.length === 0) out.push(x1, y1, R[0]);
    const len = Math.hypot(x2 - x1, y2 - y1);
    const m = Math.max(1, Math.min(MAX_SUBDIV, Math.ceil(len / SPLINE_STEP)));
    // centripetal parameterisation (alpha = 0.5)
    const k01 = Math.max(1e-4, Math.sqrt(Math.hypot(x1 - x0, y1 - y0)));
    const k12 = Math.max(1e-4, Math.sqrt(len));
    const k23 = Math.max(1e-4, Math.sqrt(Math.hypot(x3 - x2, y3 - y2)));
    const t0 = 0, t1 = k01, t2 = t1 + k12, t3 = t2 + k23;
    const r1 = R[k], r2 = R[k + 1];
    for (let j = 1; j <= m; j++) {
      const u = j / m;
      if (j === m) { out.push(x2, y2, r2); continue; }   // land exactly on the real sample
      const t = t1 + (t2 - t1) * u;
      const a1x = (x0 * (t1 - t) + x1 * (t - t0)) / (t1 - t0), a1y = (y0 * (t1 - t) + y1 * (t - t0)) / (t1 - t0);
      const a2x = (x1 * (t2 - t) + x2 * (t - t1)) / (t2 - t1), a2y = (y1 * (t2 - t) + y2 * (t - t1)) / (t2 - t1);
      const a3x = (x2 * (t3 - t) + x3 * (t - t2)) / (t3 - t2), a3y = (y2 * (t3 - t) + y3 * (t - t2)) / (t3 - t2);
      const b1x = (a1x * (t2 - t) + a2x * (t - t0)) / (t2 - t0), b1y = (a1y * (t2 - t) + a2y * (t - t0)) / (t2 - t0);
      const b2x = (a2x * (t3 - t) + a3x * (t - t1)) / (t3 - t1), b2y = (a2y * (t3 - t) + a3y * (t - t1)) / (t3 - t1);
      out.push((b1x * (t2 - t) + b2x * (t - t1)) / (t2 - t1), (b1y * (t2 - t) + b2y * (t - t1)) / (t2 - t1), r1 + (r2 - r1) * u);
    }
  }

  /** All samples: the stable ones plus the (provisional) tail. `extra` = predicted points that are shown but never stored. */
  samples(extra?: number[]): number[] {
    let restore: (() => void) | null = null;
    if (extra && extra.length) {
      const n0 = this.count;
      for (let i = 0; i < extra.length; i += 3) this.addRaw(extra[i], extra[i + 1], extra[i + 2]);
      restore = () => { this.pts.length = n0 * 3; this.F.length = n0; this.R.length = n0; };
    }
    const n = this.count;
    let out = this.S;
    if (n >= 2 && this.stableSeg <= n - 2) {
      out = this.S.slice();
      for (let k = this.stableSeg; k <= n - 2; k++) this.emit(k, out);
    }
    restore?.();
    return out;
  }

  /** Closed outline polygon (+ discs for very tight turns) around the samples. */
  outline(extra?: number[]): Outline {
    return buildOutline(this.samples(extra), this.round);
  }
}

/** Turn samples [x, y, r, …] into a closed outline. */
export function buildOutline(S: number[], round = true): Outline {
  const m = S.length / 3;
  const poly: number[] = [], disks: number[] = [];
  if (m === 0) return { poly, disks, ccw: true };
  if (m === 1) {
    const r = S[2], K = Math.max(10, Math.min(40, Math.ceil(r * 4)));
    for (let j = 0; j < K; j++) { const a = (j / K) * Math.PI * 2; poly.push(S[0] + Math.cos(a) * r, S[1] + Math.sin(a) * r); }
    return { poly, disks, ccw: false };
  }
  const nx = new Float64Array(m), ny = new Float64Array(m), tx = new Float64Array(m), ty = new Float64Array(m);
  for (let i = 0; i < m; i++) {
    const a = Math.max(0, i - 1), b = Math.min(m - 1, i + 1);
    let dx = S[b * 3] - S[a * 3], dy = S[b * 3 + 1] - S[a * 3 + 1];
    const l = Math.hypot(dx, dy) || 1; dx /= l; dy /= l;
    tx[i] = dx; ty[i] = dy; nx[i] = -dy; ny[i] = dx;
  }
  // left side forward
  for (let i = 0; i < m; i++) poly.push(S[i * 3] + nx[i] * S[i * 3 + 2], S[i * 3 + 1] + ny[i] * S[i * 3 + 2]);
  const cap = (i: number, startAng: number, dir: number) => {
    const r = S[i * 3 + 2], K = Math.max(6, Math.min(24, Math.ceil(r * 3) + 4));
    for (let j = 1; j < K; j++) { const a = startAng + dir * Math.PI * (j / K); poly.push(S[i * 3] + Math.cos(a) * r, S[i * 3 + 1] + Math.sin(a) * r); }
  };
  const last = m - 1;
  if (round) cap(last, Math.atan2(ny[last], nx[last]), -1);
  // right side backward
  for (let i = last; i >= 0; i--) poly.push(S[i * 3] - nx[i] * S[i * 3 + 2], S[i * 3 + 1] - ny[i] * S[i * 3 + 2]);
  if (round) cap(0, Math.atan2(-ny[0], -nx[0]), -1);
  // very tight turns make the inner offset fold over itself; a disc there keeps the ink solid
  for (let i = 1; i < last; i++) {
    const dot = tx[i - 1] * tx[i + 1] + ty[i - 1] * ty[i + 1];
    const ds = Math.hypot(S[(i + 1) * 3] - S[(i - 1) * 3], S[(i + 1) * 3 + 1] - S[(i - 1) * 3 + 1]) / 2 || 1;
    const turn = Math.acos(Math.max(-1, Math.min(1, dot)));
    if (turn / ds * S[i * 3 + 2] > 0.8) disks.push(S[i * 3], S[i * 3 + 1], S[i * 3 + 2]);
  }
  let area = 0;
  for (let i = 0, n = poly.length / 2; i < n; i++) { const j = (i + 1) % n; area += poly[i * 2] * poly[j * 2 + 1] - poly[j * 2] * poly[i * 2 + 1]; }
  return { poly, disks, ccw: area > 0 };
}

/** Build a Path2D for an outline (browser only). */
export function outlinePath(o: Outline): Path2D {
  const p = new Path2D();
  const a = o.poly;
  if (a.length >= 6) {
    p.moveTo(a[0], a[1]);
    for (let i = 2; i < a.length; i += 2) p.lineTo(a[i], a[i + 1]);
    p.closePath();
  }
  // same winding direction as the outline so everything unions under the non-zero fill rule
  for (let i = 0; i < o.disks.length; i += 3) { p.moveTo(o.disks[i] + o.disks[i + 2], o.disks[i + 1]); p.arc(o.disks[i], o.disks[i + 1], o.disks[i + 2], 0, Math.PI * 2, !o.ccw); }
  return p;
}

/** Whole stroke in one go (committed strokes, thumbnails, exports, viewers catching up). */
export function geometryFromPoints(points: number[], o: GeomOptions): StrokeGeometry {
  const g = new StrokeGeometry(o);
  for (let i = 0; i + 2 < points.length; i += 3) g.push(points[i], points[i + 1], points[i + 2]);
  return g;
}
