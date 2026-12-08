import type { StrokeObj } from '@/lib/types';
import type { LiveInkData, LiveInkHooks } from '@/canvas/liveHooks';
import {
  InkStore, PROTO, weakConnection, SEND_MS, SEND_MS_SLOW, HEARTBEAT_MS, MAX_POINTS_PER_MSG, SNAP_POINTS_PER_PART, newId, packPoints,
  type Meta, type StrokeRec, type WireHead, type WireMsg, type WireStroke,
} from './protocol';
import type { LinkStatus, LiveTransport } from './transport';

export interface WriterState { status: LinkStatus; viewers: number; strokes: number; ended: boolean }

/**
 * The writer side of a live session. It implements the hooks InkCanvas calls while the pen is moving, batches the new points into
 * small messages, answers viewers that ask to catch up, and keeps the only copy of the session's ink — in memory.
 * `endSession()` discards it.
 */
export class LiveWriter implements LiveInkHooks {
  readonly store = new InkStore();
  readonly ep = newId(10);
  private seq = 0;
  private sent = new Map<string, number>();     // points already sent per stroke
  private announced = new Set<string>();
  private timer: any = null;
  private hb: any = null;
  private viewers = new Map<string, number>();
  private lastSnap = new Map<string, number>();
  private listeners = new Set<() => void>();
  private ended = false;
  status: LinkStatus = 'connecting';
  private readonly onHide = () => this.endSession();

  constructor(private tp: LiveTransport, readonly meta: Meta, private now = () => Date.now()) {
    tp.onMessage((m) => this.receive(m));
    tp.onStatus((s) => {
      const was = this.status; this.status = s;
      if (s === 'online' && was !== 'online') { this.flush(); this.heartbeat(); }   // viewers compare seq and resync if they missed anything
      this.emit();
    });
    this.hb = setInterval(() => { this.heartbeat(); this.emit(); }, HEARTBEAT_MS);
    window.addEventListener('pagehide', this.onHide);
  }

  // ---- observable state
  subscribe(cb: () => void) { this.listeners.add(cb); return () => { this.listeners.delete(cb); }; }
  private emit() { this.listeners.forEach((f) => f()); }
  state(): WriterState {
    const t = this.now(); let v = 0;
    for (const [id, at] of this.viewers) { if (t - at > 55000) this.viewers.delete(id); else v++; }
    return { status: this.status, viewers: v, strokes: this.store.strokes.size, ended: this.ended };
  }

  // ---- sending
  private out(m: WireMsg) { return this.tp.send(m); }
  /** send a state-changing message; its sequence number is only used up if the transport accepted it */
  private sendSeq(make: (seq: number) => WireMsg) {
    const q = this.seq + 1;
    if (!this.tp.send(make(q))) return false;
    this.seq = q; return true;
  }
  private heartbeat() { if (!this.ended) this.out({ t: 'hi', v: PROTO, ep: this.ep, seq: this.seq, n: this.store.strokes.size, ...this.meta }); }
  private schedule() {
    if (this.timer || this.ended) return;
    this.timer = setTimeout(() => { this.timer = null; this.flush(); }, weakConnection() ? SEND_MS_SLOW : SEND_MS);
  }
  private wireHead(r: StrokeRec): WireHead { return r.head; }

  /** send everything not sent yet, in order */
  flush() {
    if (this.ended) return;
    for (const [id, r] of this.store.strokes) {
      const have = r.points.length / 3;
      if (!this.announced.has(id)) {
        const to = Math.min(have, MAX_POINTS_PER_MSG);
        if (!this.sendFirst(r, to)) return;
        this.sent.set(id, to);
      }
      let at = this.sent.get(id) ?? 0;
      while (at < have) {
        const to = Math.min(have, at + MAX_POINTS_PER_MSG);
        const { p, tl } = packPoints(r.points, r.t, r.tilt, at, to);
        if (!this.sendSeq((seq) => ({ t: 'sp', seq, id, i: at, p, ...(tl ? { tl } : {}) }))) return;
        at = to; this.sent.set(id, at);
      }
      if (r.done && !this.finished.has(id)) {
        if (!this.sendSeq((seq) => ({ t: 'se', seq, id, n: have }))) return;
        this.finished.add(id);
      }
    }
  }
  private finished = new Set<string>();
  private sendFirst(r: StrokeRec, to: number) {
    const { p, tl } = packPoints(r.points, r.t, r.tilt, 0, to);
    const ok = this.sendSeq((seq) => ({ t: 'ss', seq, h: this.wireHead(r), i: 0, p, ...(tl ? { tl } : {}) }));
    if (ok) this.announced.add(r.head.id);
    return ok;
  }

  // ---- hooks called by InkCanvas while the pen moves
  begin(head: { id: string; pen: any; color: string; size: number; opacity: number; gain: number }, d: LiveInkData) {
    const h: WireHead = { id: head.id, pen: head.pen, c: head.color, s: head.size, o: head.opacity, g: head.gain };
    this.store.begin(h, d);     // shares the canvas's arrays, so nothing is copied while writing
    this.flush();               // the first point goes out immediately
    this.emit();
  }
  points(id: string, d: LiveInkData) {
    const r = this.store.strokes.get(id); if (!r) return;
    r.points = d.points; r.t = d.t; r.tilt = d.tilt;
    this.schedule();
  }
  end(stroke: StrokeObj, d: LiveInkData, full: boolean) {
    const r = this.store.strokes.get(stroke.id); if (!r) return;
    if (full) {
      // the points were rewritten after some had been sent (straightened highlight, late pressure): resend all, then close
      r.points = stroke.points.slice(); const n = r.points.length / 3;
      r.t = d.t.slice(0, n); while (r.t.length < n) r.t.push(r.t[r.t.length - 1] ?? 0);
      r.tilt = d.tilt.slice(0, n * 2); while (r.tilt.length < n * 2) r.tilt.push(0);
      this.sent.set(stroke.id, 0);
      if (this.announced.has(stroke.id)) this.resendFrom0(r);
    } else { r.points = d.points.slice(); r.t = d.t.slice(); r.tilt = d.tilt.slice(); }
    r.done = true;
    this.flush();
    this.emit();
  }
  private resendFrom0(r: StrokeRec) {
    const have = r.points.length / 3;
    let at = 0;
    while (at < have) {
      const to = Math.min(have, at + MAX_POINTS_PER_MSG);
      const { p, tl } = packPoints(r.points, r.t, r.tilt, at, to);
      if (!this.sendSeq((seq) => ({ t: 'sp', seq, id: r.head.id, i: at, p, ...(tl ? { tl } : {}) }))) break;
      at = to;
    }
    this.sent.set(r.head.id, at);
  }
  cancel(id: string) {
    if (!this.store.strokes.has(id)) return;
    this.store.remove([id]);
    if (this.announced.has(id)) this.sendSeq((seq) => ({ t: 'rm', seq, ids: [id] }));
    this.announced.delete(id); this.sent.delete(id); this.finished.delete(id);
    this.emit();
  }

  /** The page's strokes changed some other way (erase, undo, redo, clear). Make the viewers match. */
  reconcile(strokes: StrokeObj[]) {
    if (this.ended) return;
    const keep = new Set(strokes.map((s) => s.id));
    const gone: string[] = [];
    for (const [id, r] of this.store.strokes) if (!keep.has(id) && r.done) gone.push(id);
    let reordered = false;
    const added: StrokeObj[] = [];
    for (const s of strokes) if (!this.store.strokes.has(s.id)) added.push(s);
    if (gone.length) {
      this.store.remove(gone);
      for (const id of gone) { this.sent.delete(id); this.announced.delete(id); this.finished.delete(id); }
      if (this.store.strokes.size === 0 && gone.length > 1 && added.length === 0) this.sendSeq((seq) => ({ t: 'cl', seq }));
      else this.sendSeq((seq) => ({ t: 'rm', seq, ids: gone }));
    }
    for (const s of added) {
      const n = s.points.length / 3;
      const h: WireHead = { id: s.id, pen: s.pen, c: s.color, s: s.size, o: s.opacity ?? 1, g: s.pg ?? 1 };
      const r = this.store.begin(h, { points: s.points.slice(), t: new Array(n).fill(0), tilt: new Array(n * 2).fill(0) });
      r.done = true; reordered = true;
    }
    this.flush();
    if (reordered) {
      const want = strokes.map((s) => s.id).filter((id) => this.store.strokes.has(id));
      this.store.reorder(want);
      this.sendSeq((seq) => ({ t: 'od', seq, ids: want }));
    }
    this.emit();
  }

  // ---- messages from viewers
  private receive(m: any) {
    if (!m || this.ended) return;
    if (m.t === 'vw' && typeof m.vid === 'string') { this.viewers.set(m.vid, this.now()); this.emit(); }
    else if (m.t === 'sync' && typeof m.vid === 'string') {
      this.viewers.set(m.vid, this.now());
      const last = this.lastSnap.get(m.vid) ?? 0;
      if (this.now() - last < 400) return;
      this.lastSnap.set(m.vid, this.now());
      this.sendSnapshot(m.vid);
      this.emit();
    }
  }

  private sendSnapshot(to: string) {
    this.flush();   // everything the viewers could already know is sent first, so `seq` below is current
    const parts: WireStroke[][] = [];
    let cur: WireStroke[] = [], budget = 0;
    for (const [, r] of this.store.strokes) {
      const have = r.points.length / 3;
      let at = 0;
      do {
        const to2 = Math.min(have, at + Math.max(1, SNAP_POINTS_PER_PART - budget));
        const { p, tl } = packPoints(r.points, r.t, r.tilt, at, to2);
        cur.push({ h: r.head, i: at, p, ...(tl ? { tl } : {}), d: r.done && to2 === have, n: have });
        budget += to2 - at; at = to2;
        if (budget >= SNAP_POINTS_PER_PART) { parts.push(cur); cur = []; budget = 0; }
      } while (at < have);
    }
    if (cur.length || !parts.length) parts.push(cur);
    const sid = newId(6);
    parts.forEach((strokes, part) => this.out({ t: 'snap', to, sid, part, parts: parts.length, ep: this.ep, seq: this.seq, ...this.meta, strokes }));
  }

  /** End the session: tell viewers, then drop every stroke. */
  endSession() {
    if (this.ended) return;
    this.ended = true;
    clearTimeout(this.timer); clearInterval(this.hb);
    window.removeEventListener('pagehide', this.onHide);
    this.tp.send({ t: 'end', ep: this.ep });
    this.store.clear(); this.sent.clear(); this.announced.clear(); this.finished.clear(); this.viewers.clear(); this.lastSnap.clear();
    setTimeout(() => this.tp.close(), 300);    // let the goodbye leave first
    this.emit();
  }
}
