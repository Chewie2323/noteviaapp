import type { RealtimeChannel } from '@supabase/supabase-js';
import { supabase, MODE } from '@/lib/backend';

export type LinkStatus = 'connecting' | 'online' | 'offline';
export interface LiveTransport {
  /** returns false if the message could not be handed to the network (offline); the protocol recovers by itself */
  send(msg: unknown): boolean;
  onMessage(cb: (msg: any) => void): void;
  onStatus(cb: (s: LinkStatus) => void): void;
  readonly status: LinkStatus;
  close(): void;
}

const channelName = (code: string) => `nv-live-${code}`;

/**
 * Supabase Realtime BROADCAST: messages are relayed to everyone on the channel and are never written to the database.
 * The connection is supervised: supabase-js already re-joins after a dropped socket, and on top of that we rebuild the channel
 * if it stays down (or the browser reports it is back online), so a viewer or writer that lost Wi-Fi recovers without a reload.
 */
class SupabaseTransport implements LiveTransport {
  status: LinkStatus = 'connecting';
  private ch: RealtimeChannel | null = null;
  private msgCb: ((m: any) => void) | null = null;
  private stCb: ((s: LinkStatus) => void) | null = null;
  private closed = false;
  private downTimer: any = null;
  private retry = 0;
  private readonly onNet = () => { if (this.status !== 'online') this.rebuild(); };
  private readonly onOffline = () => this.set('offline');

  constructor(private code: string) {
    this.connect();
    window.addEventListener('online', this.onNet);
    window.addEventListener('offline', this.onOffline);
  }
  private set(s: LinkStatus) {
    if (s === this.status) return;
    this.status = s;
    if (s === 'online') { this.retry = 0; clearTimeout(this.downTimer); this.downTimer = null; }
    else if (!this.downTimer && !this.closed) this.downTimer = setTimeout(() => { this.downTimer = null; this.rebuild(); }, Math.min(8000, 1500 * 2 ** this.retry));
    this.stCb?.(s);
  }
  private connect() {
    if (this.closed || !supabase) return;
    const ch = supabase.channel(channelName(this.code), { config: { broadcast: { self: false, ack: false } } });
    ch.on('broadcast', { event: 'm' }, ({ payload }) => this.msgCb?.(payload));
    ch.subscribe((st) => {
      if (this.closed || this.ch !== ch) return;
      if (st === 'SUBSCRIBED') this.set(navigator.onLine === false ? 'offline' : 'online');
      else if (st === 'CHANNEL_ERROR' || st === 'TIMED_OUT' || st === 'CLOSED') this.set('offline');
    });
    this.ch = ch;
  }
  private rebuild() {
    if (this.closed) return;
    this.retry++;
    const old = this.ch; this.ch = null;
    if (old) supabase?.removeChannel(old).catch(() => {});
    this.status = 'connecting'; this.stCb?.('connecting');
    this.connect();
    clearTimeout(this.downTimer);
    this.downTimer = setTimeout(() => { this.downTimer = null; if (this.status !== 'online') this.rebuild(); }, Math.min(8000, 1500 * 2 ** this.retry));
  }
  send(msg: unknown) {
    if (this.status !== 'online' || !this.ch) return false;
    this.ch.send({ type: 'broadcast', event: 'm', payload: msg }).catch(() => this.set('offline'));
    return true;
  }
  onMessage(cb: (m: any) => void) { this.msgCb = cb; }
  onStatus(cb: (s: LinkStatus) => void) { this.stCb = cb; cb(this.status); }
  close() {
    this.closed = true;
    clearTimeout(this.downTimer);
    window.removeEventListener('online', this.onNet); window.removeEventListener('offline', this.onOffline);
    if (this.ch) supabase?.removeChannel(this.ch).catch(() => {});
    this.ch = null;
  }
}

/** Demo mode (no Supabase): other tabs / windows of the same browser. Lets you try Notevia Live with no setup. */
class LocalTransport implements LiveTransport {
  status: LinkStatus = 'online';
  private bc: BroadcastChannel;
  private msgCb: ((m: any) => void) | null = null;
  private stCb: ((s: LinkStatus) => void) | null = null;
  constructor(code: string) {
    this.bc = new BroadcastChannel(channelName(code));
    this.bc.onmessage = (e) => this.msgCb?.(e.data);
  }
  send(msg: unknown) { this.bc.postMessage(msg); return true; }
  onMessage(cb: (m: any) => void) { this.msgCb = cb; }
  onStatus(cb: (s: LinkStatus) => void) { this.stCb = cb; cb('online'); }
  close() { this.bc.close(); }
}

export function openTransport(code: string): LiveTransport {
  return MODE === 'supabase' && supabase ? new SupabaseTransport(code) : new LocalTransport(code);
}
/** true when viewers on other devices can join (needs Supabase); demo mode only reaches tabs of this browser */
export const LIVE_ACROSS_DEVICES = MODE === 'supabase';

