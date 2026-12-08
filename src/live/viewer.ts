import { InkStore, newId, unpackPoints, type Meta, type StrokeRec, type WireMsg } from './protocol';
import type { LinkStatus, LiveTransport } from './transport';

export type ViewerPhase = 'joining' | 'live' | 'ended';
export interface ViewerState { phase: ViewerPhase; link: LinkStatus; writerOnline: boolean; synced: boolean }
export type ViewerChange = { kind: 'full' } | { kind: 'stroke'; id: string };

const GAP_WAIT_MS = 250;        // an out-of-order message gets this long for its predecessors before we ask for a snapshot
const SYNC_MIN_MS = 800;
const WRITER_STALE_MS = 13000;  // heartbeat is every 4 s

/**
 * The viewer side. Applies the writer's messages strictly in order, ignores repeats, and asks for a snapshot whenever it can tell
 * something was lost. The ink it holds is in memory only and is dropped when the session ends or the page closes.
 */
export class LiveViewer {
  store = new InkStore();
  meta: Meta = { w: 1600, h: 1200, bg: 'blank' };
  readonly vid = newId(8);
  private ep = '';
  private last = -1;
  private synced = false;
  private ahead = new Map<number, WireMsg & { seq: number }>();
  private gapTimer: any = null;
  private lastSync = -1e9;
  private snap: { sid: string; parts: Map<number, any>; total: number; ep: string; seq: number; meta: Meta } | null = null;
  private phase: ViewerPhase = 'joining';
  private link: LinkStatus = 'connecting';
  private writerSeenAt = 0;
  private ping: any = null; private watch: any = null;
  private subs = new Set<(c: ViewerChange) => void>();
  private stateSubs = new Set<() => void>();
  private cache: ViewerState | null = null;

  constructor(private tp: LiveTransport, private now = () => Date.now()) {
    tp.onMessage((m) => this.receive(m));
    tp.onStatus((s) => {
      const was = this.link; this.link = s;
      if (s === 'online' && was !== 'online') { this.requestSync(true); this.ping1(); }
      this.touch();
    });
    this.ping = setInterval(() => this.ping1(), 20000 + Math.random() * 5000);
    this.watch = setInterval(() => this.touch(), 2000);
  }

  // ---- observers
  onChange(cb: (c: ViewerChange) => void) { this.subs.add(cb); return () => { this.subs.delete(cb); }; }
  onState(cb: () => void) { this.stateSubs.add(cb); return () => { this.stateSubs.delete(cb); }; }
  getState(): ViewerState {
    const s: ViewerState = { phase: this.phase, link: this.link, writerOnline: this.writerSeenAt > 0 && this.now() - this.writerSeenAt < WRITER_STALE_MS, synced: this.synced };
    const c = this.cache;
    if (c && c.phase === s.phase && c.link === s.link && c.writerOnline === s.writerOnline && c.synced === s.synced) return c;
    return (this.cache = s);
  }
  private touch() { this.stateSubs.forEach((f) => f()); }
  private emit(c: ViewerChange) { this.subs.forEach((f) => f(c)); }
  private ping1() { if (this.phase !== 'ended') this.tp.send({ t: 'vw', vid: this.vid }); }

  // ---- catching up
  requestSync(force = false) {
    if (this.phase === 'ended') return;
    const t = this.now();
    if (!force && t - this.lastSync < SYNC_MIN_MS) return;
    this.lastSync = t;
    this.tp.send({ t: 'sync', vid: this.vid });
  }

  // ---- messages
  private receive(m: any) {
    if (!m || typeof m.t !== 'string' || this.phase === 'ended') return;
    switch (m.t) {
      case 'hi': return this.onHello(m);
      case 'snap': return this.onSnap(m);
      case 'end': if (!this.ep || m.ep === this.ep) this.finish(); return;
      case 'ss': case 'sp': case 'se': case 'rm': case 'od': case 'cl': return this.onSeq(m);
    }
  }
  private onHello(m: any) {
    this.writerSeenAt = this.now();
    if (m.ep !== this.ep) {                       // first contact, or the writer started over
      this.ep = m.ep; this.meta = { w: m.w, h: m.h, bg: m.bg };
      this.synced = false; this.last = -1; this.ahead.clear(); this.snap = null;
      this.store = new InkStore(); this.emit({ kind: 'full' });
      this.requestSync(true);
    } else if (!this.synced) {
      this.requestSync();                         // our first request (or its answer) may have been lost: keep asking, politely
    } else {
      if (m.seq > this.last) { this.helloSeq = Math.max(this.helloSeq, m.seq); this.armGap(); }   // we are behind: the last messages of a burst never arrived
      else if (m.n !== this.store.strokes.size) this.requestSync();
    }
    this.touch();
  }
  private onSnap(m: any) {
    this.writerSeenAt = this.now();
    if (m.to !== this.vid) return;
    if (!this.snap || this.snap.sid !== m.sid) this.snap = { sid: m.sid, parts: new Map(), total: m.parts, ep: m.ep, seq: m.seq, meta: { w: m.w, h: m.h, bg: m.bg } };
    this.snap.parts.set(m.part, m.strokes);
    if (this.snap.parts.size < this.snap.total) return;
    const sn = this.snap; this.snap = null;
    const next = new InkStore();
    for (let part = 0; part < sn.total; part++) {
      for (const ws of sn.parts.get(part) || []) {
        const r = next.begin(ws.h);
        next.put(ws.h.id, ws.i, unpackPoints(ws.p, ws.tl));
        if (ws.d && r.points.length / 3 >= ws.n) next.finish(ws.h.id, ws.n);
      }
    }
    this.store = next; this.ep = sn.ep; this.meta = sn.meta; this.last = sn.seq; this.synced = true; this.phase = 'live';
    for (const k of Array.from(this.ahead.keys())) if (k <= this.last) this.ahead.delete(k);
    this.drain();
    this.emit({ kind: 'full' }); this.touch();
  }
  private onSeq(m: WireMsg & { seq: number }) {
    this.writerSeenAt = this.now();
    if (!this.synced) { this.ahead.set(m.seq, m); if (this.ahead.size > 3000) this.ahead.clear(); return; }
    if (m.seq <= this.last) return;               // a repeat
    if (m.seq === this.last + 1) { this.apply(m); this.last = m.seq; this.drain(); return; }
    this.ahead.set(m.seq, m);                     // early: wait a moment for what is missing
    if (this.ahead.size > 3000) { this.ahead.clear(); this.requestSync(); return; }
    this.armGap();
  }
  private drain() {
    for (;;) { const nx = this.ahead.get(this.last + 1); if (!nx) break; this.ahead.delete(this.last + 1); this.apply(nx); this.last++; }
  }
  private armGap() {
    if (this.gapTimer) return;
    this.gapTimer = setTimeout(() => {
      this.gapTimer = null;
      this.drain();
      if (this.ahead.size > 0 || this.last < this.helloSeq) this.requestSync();
    }, GAP_WAIT_MS);
  }
  private helloSeq = -1;     // newest seq the writer says it has reached

  private apply(m: any) {
    const st = this.store;
    switch (m.t) {
      case 'ss': {
        st.begin(m.h);
        if (st.put(m.h.id, m.i, unpackPoints(m.p, m.tl)) === 'gap') this.requestSync();
        this.emit({ kind: 'stroke', id: m.h.id }); break;
      }
      case 'sp': {
        const r = st.put(m.id, m.i, unpackPoints(m.p, m.tl));
        if (r !== 'ok') this.requestSync(); else this.emit({ kind: 'stroke', id: m.id });
        break;
      }
      case 'se': {
        if (st.finish(m.id, m.n) !== 'ok') this.requestSync();
        this.emit({ kind: 'stroke', id: m.id }); break;
      }
      case 'rm': st.remove(m.ids); this.emit({ kind: 'full' }); break;
      case 'od': st.reorder(m.ids); this.emit({ kind: 'full' }); break;
      case 'cl': st.clear(); this.emit({ kind: 'full' }); break;
    }
  }

  private finish() {
    this.phase = 'ended';
    this.store.clear(); this.ahead.clear();
    clearInterval(this.ping); clearInterval(this.watch); clearTimeout(this.gapTimer);
    this.emit({ kind: 'full' }); this.touch();
    setTimeout(() => this.tp.close(), 200);
  }
  /** leave: drop everything this viewer holds */
  close() {
    this.phase = 'ended';
    this.store.clear(); this.ahead.clear();
    clearInterval(this.ping); clearInterval(this.watch); clearTimeout(this.gapTimer);
    this.tp.close();
  }
  strokes(): StrokeRec[] { return Array.from(this.store.strokes.values()); }
}
