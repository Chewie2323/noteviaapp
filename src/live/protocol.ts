/**
 * Notevia Live: wire protocol and the in-memory ink store shared by the writer and every viewer.
 *
 * Everything here is TEMPORARY by design. Strokes live in memory and in flight on a realtime channel; nothing in this folder
 * touches the database, storage, IndexedDB or localStorage.
 *
 * Delivery model (works over any transport that can lose, repeat or reorder messages):
 *  - Every state-changing message from the writer carries `seq`, +1 each time. Viewers apply them strictly in order; a repeat is
 *    ignored, an early one waits briefly for its predecessors, and a real gap triggers a full snapshot (`sync` → `snap`).
 *  - Points are addressed by absolute index (`i`), so applying the same packet twice, or a snapshot that already contains the
 *    points, changes nothing: no duplicate or missing sections, whatever the order things arrive in.
 *  - The writer sends a tiny heartbeat (`hi`) with its current `seq`, so a viewer that missed the LAST messages of a burst still
 *    notices and catches up, and also knows whether the writer is still there.
 */
import type { PenKind } from '@/lib/types';

export const PROTO = 1;
export const SEND_MS = 30;               // writer batches points into one message per ~30 ms (≈33 msgs/s while writing)
export const SEND_MS_SLOW = 110;         // …and per ~110 ms on a weak / metered connection
export const HEARTBEAT_MS = 4000;
export const MAX_POINTS_PER_MSG = 500;   // keeps every message far below realtime payload limits
export const SNAP_POINTS_PER_PART = 1500;

export interface WireHead { id: string; pen: PenKind; c: string; s: number; o: number; g: number }
export interface WireStroke { h: WireHead; i: number; p: number[]; tl?: number[]; d: boolean; n: number }
export interface Meta { w: number; h: number; bg: string }

export type WireMsg =
  | ({ t: 'hi'; v: number; ep: string; seq: number; n: number } & Meta)
  | { t: 'sync'; vid: string }
  | { t: 'vw'; vid: string }
  | ({ t: 'snap'; to: string; sid: string; part: number; parts: number; ep: string; seq: number } & Meta & { strokes: WireStroke[] })
  | { t: 'ss'; seq: number; h: WireHead; i: number; p: number[]; tl?: number[] }
  | { t: 'sp'; seq: number; id: string; i: number; p: number[]; tl?: number[] }
  | { t: 'se'; seq: number; id: string; n: number }
  | { t: 'rm'; seq: number; ids: string[] }
  | { t: 'od'; seq: number; ids: string[] }
  | { t: 'cl'; seq: number }
  | { t: 'end'; ep: string };

// ---------- point packing ----------
// A packet's first point is absolute, the rest are deltas. x/y in 1/100 units, pressure in 1/1000 (-1000 = none), time in ms.
export function packPoints(points: number[], t: number[], tilt: number[], from: number, to: number): { p: number[]; tl?: number[] } {
  const p: number[] = [];
  let px = 0, py = 0, pt = 0, anyTilt = false;
  for (let k = from; k < to; k++) {
    const x = Math.round(points[k * 3] * 100), y = Math.round(points[k * 3 + 1] * 100), pr = Math.round(points[k * 3 + 2] * 1000), tt = t[k] ?? 0;
    if (k === from) p.push(x, y, pr, tt); else p.push(x - px, y - py, pr, tt - pt);
    px = x; py = y; pt = tt;
    if (tilt[k * 2] || tilt[k * 2 + 1]) anyTilt = true;
  }
  if (!anyTilt) return { p };
  const tl: number[] = [];
  for (let k = from; k < to; k++) tl.push(tilt[k * 2] || 0, tilt[k * 2 + 1] || 0);
  return { p, tl };
}
export function unpackPoints(p: number[], tl?: number[]): { points: number[]; t: number[]; tilt: number[] } {
  const points: number[] = [], t: number[] = [], tilt: number[] = [];
  let x = 0, y = 0, tt = 0;
  for (let k = 0, n = Math.floor(p.length / 4); k < n; k++) {
    const dx = p[k * 4], dy = p[k * 4 + 1], pr = p[k * 4 + 2], dt = p[k * 4 + 3];
    if (k === 0) { x = dx; y = dy; tt = dt; } else { x += dx; y += dy; tt += dt; }
    points.push(x / 100, y / 100, pr / 1000); t.push(tt);
    tilt.push(tl?.[k * 2] || 0, tl?.[k * 2 + 1] || 0);
  }
  return { points, t, tilt };
}

// ---------- in-memory ink ----------
export interface StrokeRec { head: WireHead; points: number[]; t: number[]; tilt: number[]; done: boolean; rev: number }
export type ApplyResult = 'ok' | 'gap' | 'unknown';

export class InkStore {
  strokes = new Map<string, StrokeRec>();
  begin(head: WireHead, existing?: Pick<StrokeRec, 'points' | 't' | 'tilt'>): StrokeRec {
    let r = this.strokes.get(head.id);
    if (!r) { r = { head, points: existing?.points ?? [], t: existing?.t ?? [], tilt: existing?.tilt ?? [], done: false, rev: 0 }; this.strokes.set(head.id, r); }
    return r;
  }
  count(id: string) { return (this.strokes.get(id)?.points.length ?? 0) / 3; }
  /** write decoded points at absolute index `i`. Idempotent. */
  put(id: string, i: number, d: { points: number[]; t: number[]; tilt: number[] }): ApplyResult {
    const r = this.strokes.get(id);
    if (!r) return 'unknown';
    const n = r.points.length / 3, m = d.points.length / 3;
    if (i > n) return 'gap';
    for (let k = 0; k < m; k++) {
      const at = i + k;
      if (at < n) {
        if (r.points[at * 3] !== d.points[k * 3] || r.points[at * 3 + 1] !== d.points[k * 3 + 1] || r.points[at * 3 + 2] !== d.points[k * 3 + 2]) r.rev++;
      }
      r.points[at * 3] = d.points[k * 3]; r.points[at * 3 + 1] = d.points[k * 3 + 1]; r.points[at * 3 + 2] = d.points[k * 3 + 2];
      r.t[at] = d.t[k]; r.tilt[at * 2] = d.tilt[k * 2]; r.tilt[at * 2 + 1] = d.tilt[k * 2 + 1];
    }
    return 'ok';
  }
  /** the stroke is finished and has exactly `n` points */
  finish(id: string, n: number): ApplyResult {
    const r = this.strokes.get(id);
    if (!r) return 'unknown';
    const have = r.points.length / 3;
    if (have < n) return 'gap';
    if (have > n) { r.points.length = n * 3; r.t.length = n; r.tilt.length = n * 2; r.rev++; }
    r.done = true;
    return 'ok';
  }
  remove(ids: string[]) { for (const id of ids) this.strokes.delete(id); }
  clear() { this.strokes.clear(); }
  reorder(ids: string[]) {
    const next = new Map<string, StrokeRec>();
    for (const id of ids) { const r = this.strokes.get(id); if (r) next.set(id, r); }
    for (const [id, r] of this.strokes) if (!next.has(id)) next.set(id, r);
    this.strokes = next;
  }
  totalPoints() { let n = 0; for (const r of this.strokes.values()) n += r.points.length / 3; return n; }
}

export const headKey = (h: WireHead) => `${h.id}`;

// ---------- codes ----------
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';   // no 0/O, 1/I/L
export function newCode(): string {
  const b = new Uint8Array(10);
  (globalThis.crypto || (globalThis as any).msCrypto).getRandomValues(b);
  return Array.from(b, (v) => ALPHABET[v % ALPHABET.length]).join('');
}
export function newId(n = 8): string { return newCode().slice(0, n); }
export const cleanCode = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/[01ILO]/g, '').slice(0, 10);
export const prettyCode = (c: string) => `${c.slice(0, 5)}-${c.slice(5)}`;

/** Slower batching on weak or metered connections (the protocol itself is unchanged). */
export function weakConnection(): boolean {
  const c = typeof navigator !== 'undefined' ? (navigator as any).connection : null;
  return !!c && (c.saveData === true || ['slow-2g', '2g', '3g'].includes(c.effectiveType));
}
