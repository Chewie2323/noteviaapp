import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { LiveWriter } from '@/live/writer';
import { LiveViewer } from '@/live/viewer';
import type { LinkStatus, LiveTransport } from '@/live/transport';
import type { LiveInkData } from '@/canvas/liveHooks';
import type { StrokeObj } from '@/lib/types';

// ---------- a transport that misbehaves on purpose ----------
class Hub {
  peers: Peer[] = [];
  loss = 0; dup = 0; jitter = 0; seed = 12345;
  rnd() { this.seed = (this.seed * 1664525 + 1013904223) >>> 0; return this.seed / 2 ** 32; }
  deliver(from: Peer, m: unknown) {
    for (const p of this.peers) {
      if (p === from || !p.up) continue;
      if (this.rnd() < this.loss) continue;
      const copies = this.rnd() < this.dup ? 2 : 1;
      for (let c = 0; c < copies; c++) {
        const wire = JSON.parse(JSON.stringify(m));
        setTimeout(() => { if (p.up) p.msgCb?.(wire); }, 4 + this.rnd() * this.jitter);
      }
    }
  }
}
class Peer implements LiveTransport {
  status: LinkStatus = 'online'; up = true; closed = false;
  msgCb: ((m: any) => void) | null = null; stCb: ((s: LinkStatus) => void) | null = null;
  constructor(public hub: Hub) { hub.peers.push(this); }
  send(m: unknown) { if (!this.up) return false; this.hub.deliver(this, m); return true; }
  onMessage(cb: any) { this.msgCb = cb; }
  onStatus(cb: any) { this.stCb = cb; cb(this.status); }
  setUp(up: boolean) { this.up = up; this.status = up ? 'online' : 'offline'; this.stCb?.(this.status); }
  close() { this.closed = true; this.up = false; }
}

const META = { w: 1600, h: 1200, bg: 'blank' };
const tick = (ms: number) => vi.advanceTimersByTimeAsync(ms);

/** acts like InkCanvas: grows the arrays in place and calls the hooks */
function pen(w: LiveWriter, id: string, pts: number[], opts: { pen?: any } = {}) {
  const d: LiveInkData = { points: [], t: [], tilt: [] };
  const n = pts.length / 3;
  const put = (k: number) => { d.points.push(pts[k * 3], pts[k * 3 + 1], pts[k * 3 + 2]); d.t.push(k * 8); d.tilt.push(20, -10); };
  put(0);
  w.begin({ id, pen: opts.pen ?? 'fountain', color: '#2F2B45', size: 3.5, opacity: 1, gain: 1.2 }, d);
  return {
    async write(upto = n, every = 3) { for (let k = d.points.length / 3; k < upto; k++) { put(k); if (k % every === 0) { w.points(id, d); await tick(10); } } w.points(id, d); },
    async finish(): Promise<StrokeObj> {
      const s: StrokeObj = { id, type: 'stroke', x: 0, y: 0, pen: opts.pen ?? 'fountain', color: '#2F2B45', size: 3.5, opacity: 1, v: 2, pg: 1.2, points: d.points.slice() };
      w.end(s, d, false); return s;
    },
  };
}
const line = (n: number, y: number, seedP = 0.2) => { const a: number[] = []; for (let k = 0; k < n; k++) a.push(Math.round((100 + k * 2.37) * 100) / 100, Math.round((y + Math.sin(k / 6) * 12) * 100) / 100, Math.round((seedP + 0.5 * Math.abs(Math.sin(k / 9))) * 1000) / 1000); return a; };

const snapshot = (st: { strokes: Map<string, any> }) => Array.from(st.strokes.entries()).map(([id, r]) => [id, r.head.c, r.head.s, r.head.g, r.done, r.points]);

let hub: Hub, wp: Peer, writer: LiveWriter;
const viewers: LiveViewer[] = [];
function addViewer() { const v = new LiveViewer(new Peer(hub)); viewers.push(v); return v; }

beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(1_700_000_000_000);
  vi.stubGlobal('window', { addEventListener() {}, removeEventListener() {} });
  hub = new Hub(); wp = new Peer(hub); writer = new LiveWriter(wp, META); viewers.length = 0;
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('live sync', () => {
  it('a viewer sees exactly what the writer wrote, including pressure, to the last digit', async () => {
    const v = addViewer(); await tick(500);
    const objs: StrokeObj[] = [];
    for (let s = 0; s < 3; s++) { const p = pen(writer, `s${s}`, line(180, 100 + s * 60)); await p.write(); objs.push(await p.finish()); writer.reconcile(objs); await tick(60); }
    await tick(200);
    expect(snapshot(v.store)).toEqual(snapshot(writer.store));
    expect(v.store.strokes.get('s0')!.points.length / 3).toBe(180);   // no duplicates, no missing points
    expect(v.getState().phase).toBe('live');
  });

  it('strokes appear progressively while being drawn', async () => {
    const v = addViewer(); await tick(500);
    const p = pen(writer, 'a', line(300, 200));
    await p.write(150); await tick(100);
    const mid = v.store.strokes.get('a')!;
    expect(mid.done).toBe(false);
    expect(mid.points.length / 3).toBeGreaterThan(120);
    expect(mid.points.length / 3).toBeLessThanOrEqual(150);
    await p.write(); const s = await p.finish(); writer.reconcile([s]); await tick(200);
    expect(v.store.strokes.get('a')!.done).toBe(true);
    expect(v.store.strokes.get('a')!.points.length / 3).toBe(300);
  });

  it('a viewer who joins mid-stroke catches up and keeps receiving', async () => {
    const early = pen(writer, 'e', line(100, 80)); await early.write(); const done = await early.finish(); writer.reconcile([done]);
    const p = pen(writer, 'live', line(400, 300)); await p.write(200);
    const late = addViewer(); await tick(1500);
    expect(late.store.strokes.size).toBe(2);
    await p.write(); const s = await p.finish(); writer.reconcile([done, s]); await tick(300);
    expect(snapshot(late.store)).toEqual(snapshot(writer.store));
  });

  it('survives heavy loss, duplication and reordering', async () => {
    hub.loss = 0.25; hub.dup = 0.3; hub.jitter = 90;
    const v = addViewer(); await tick(1000);
    const objs: StrokeObj[] = [];
    for (let s = 0; s < 12; s++) { const p = pen(writer, `k${s}`, line(220, 60 + s * 40, 0.1 + (s % 5) * 0.15)); await p.write(); objs.push(await p.finish()); writer.reconcile(objs); await tick(40); }
    hub.loss = 0; hub.dup = 0; hub.jitter = 0;
    await tick(12000);   // heartbeats let the viewer notice anything still missing
    expect(snapshot(v.store)).toEqual(snapshot(writer.store));
  });

  it('recovers after the viewer drops off the network mid-writing', async () => {
    const v = addViewer(); const vp = hub.peers[hub.peers.length - 1]; await tick(500);
    const objs: StrokeObj[] = [];
    const a = pen(writer, 'a', line(150, 100)); await a.write(); objs.push(await a.finish()); writer.reconcile(objs);
    vp.setUp(false);
    for (let s = 0; s < 3; s++) { const p = pen(writer, `o${s}`, line(150, 160 + s * 50)); await p.write(); objs.push(await p.finish()); writer.reconcile(objs); }
    await tick(3000); vp.setUp(true); await tick(3000);
    expect(snapshot(v.store)).toEqual(snapshot(writer.store));
  });

  it('recovers after the WRITER loses connection while still writing, with nothing lost or doubled', async () => {
    const v = addViewer(); await tick(500);
    const p = pen(writer, 'w', line(500, 250));
    await p.write(120);
    wp.setUp(false);
    await p.write(380);                 // keeps writing offline; the points wait in memory
    await tick(2000); wp.setUp(true); await tick(200);
    await p.write(); const s = await p.finish(); writer.reconcile([s]); await tick(6000);
    expect(snapshot(v.store)).toEqual(snapshot(writer.store));
    expect(v.store.strokes.get('w')!.points.length / 3).toBe(500);
  });

  it('erase, undo, redo and clear reach every viewer', async () => {
    const a = addViewer(), b = addViewer(); await tick(500);
    const objs: StrokeObj[] = [];
    for (let s = 0; s < 4; s++) { const p = pen(writer, `x${s}`, line(80, 60 + s * 50)); await p.write(); objs.push(await p.finish()); writer.reconcile(objs); }
    await tick(300);
    writer.reconcile([objs[0], objs[2], objs[3]]); await tick(200);                       // erase one
    expect([...a.store.strokes.keys()]).toEqual(['x0', 'x2', 'x3']);
    writer.reconcile([objs[0], objs[1], objs[2], objs[3]]); await tick(300);                // undo the erase: strokes come back, in the original order
    expect([...a.store.strokes.keys()]).toEqual(['x0', 'x1', 'x2', 'x3']);
    expect(snapshot(b.store)).toEqual(snapshot(writer.store));
    writer.reconcile([]); await tick(200);                                                  // clear
    expect(a.store.strokes.size).toBe(0); expect(b.store.strokes.size).toBe(0); expect(writer.store.strokes.size).toBe(0);
  });

  it('serves many viewers at once', async () => {
    for (let i = 0; i < 25; i++) addViewer();
    await tick(2000);
    const objs: StrokeObj[] = [];
    for (let s = 0; s < 5; s++) { const p = pen(writer, `m${s}`, line(200, 80 + s * 45)); await p.write(); objs.push(await p.finish()); writer.reconcile(objs); }
    await tick(1500);
    for (const v of viewers) expect(snapshot(v.store)).toEqual(snapshot(writer.store));
    expect(writer.state().viewers).toBe(25);
  });

  it('a highlight rewritten at the end (straightened) replaces what viewers already had', async () => {
    const v = addViewer(); await tick(500);
    const d: LiveInkData = { points: [], t: [], tilt: [] };
    for (let k = 0; k < 40; k++) { d.points.push(100 + k * 4, 200 + Math.sin(k) * 5, -1); d.t.push(k * 8); d.tilt.push(0, 0); }
    writer.begin({ id: 'h', pen: 'highlighter', color: '#FFE88A', size: 18, opacity: 0.42, gain: 0 }, { points: d.points.slice(0, 3), t: [0], tilt: [0, 0] });
    writer.points('h', d); await tick(100);
    expect(v.store.strokes.get('h')!.points.length / 3).toBeGreaterThan(10);
    const straight: StrokeObj = { id: 'h', type: 'stroke', x: 0, y: 0, pen: 'highlighter', color: '#FFE88A', size: 18, opacity: 0.42, v: 2, pg: 0, points: [100, 200, -1, 256, 200, -1] };
    writer.end(straight, d, true); writer.reconcile([straight]); await tick(300);
    expect(v.store.strokes.get('h')!.points).toEqual([100, 200, -1, 256, 200, -1]);
    expect(v.store.strokes.get('h')!.done).toBe(true);
  });

  it('ending the session discards the ink everywhere and tells viewers', async () => {
    const v = addViewer(); await tick(500);
    const p = pen(writer, 'z', line(60, 100)); await p.write(); const s = await p.finish(); writer.reconcile([s]); await tick(200);
    expect(v.store.strokes.size).toBe(1);
    writer.endSession(); await tick(500);
    expect(writer.store.strokes.size).toBe(0);
    expect(v.getState().phase).toBe('ended');
    expect(v.store.strokes.size).toBe(0);
  });

  it('every message stays small enough for realtime payload limits, even for a very long stroke', async () => {
    const sizes: number[] = [];
    const orig = hub.deliver.bind(hub); hub.deliver = (f, m) => { sizes.push(JSON.stringify(m).length); orig(f, m); };
    const v = addViewer(); await tick(500);
    const p = pen(writer, 'big', line(6000, 600)); await p.write(); const s = await p.finish(); writer.reconcile([s]); await tick(300);
    const late = addViewer(); await tick(2500);
    expect(Math.max(...sizes)).toBeLessThan(40_000);
    expect(snapshot(late.store)).toEqual(snapshot(writer.store));
    expect(snapshot(v.store)).toEqual(snapshot(writer.store));
  });

  it('sends compact packets while writing: about one batched message per 30 ms, never one per point', async () => {
    let n = 0, bytes = 0;
    const orig = hub.deliver.bind(hub); hub.deliver = (f, m: any) => { if (m.t === 'sp') { n++; bytes += JSON.stringify(m).length; } orig(f, m); };
    addViewer(); await tick(500);
    const t0 = Date.now();
    const p = pen(writer, 'c', line(600, 300)); await p.write(600, 1); await p.finish();
    const secs = (Date.now() - t0) / 1000;
    expect(n / secs).toBeLessThan(35);          // ≤ ~33 messages per second however fast the pen reports
    expect(600 / n).toBeGreaterThan(2.5);       // several points travel in each message
    expect(bytes / secs).toBeLessThan(8000);    // < 8 KB/s of ink while writing at 100 samples/s (incl. tilt, envelope, seq)
  });
});
