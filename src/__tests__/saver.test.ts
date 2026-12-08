import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('@/lib/backend', () => ({ db: {} }));
vi.mock('@/canvas/inkActivity', () => ({ inkIdle: () => true }));
import { createSaver } from '@/canvas/useInk';

const deferred = () => { let resolve!: () => void, reject!: (e: unknown) => void; const promise = new Promise<void>((res, rej) => { resolve = res; reject = rej; }); return { promise, resolve, reject }; };

describe('createSaver', () => {
  beforeEach(() => { vi.useFakeTimers(); vi.spyOn(console, 'error').mockImplementation(() => {}); });
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

  it('never has two saves for the same key in flight, and the newer one runs last', async () => {
    const s = createSaver();
    const order: string[] = [];
    const first = deferred();
    s.schedule('p1', async () => { order.push('A:start'); await first.promise; order.push('A:end'); }, 0);
    await vi.advanceTimersByTimeAsync(10);
    s.schedule('p1', async () => { order.push('B:start'); order.push('B:end'); }, 0);
    await vi.advanceTimersByTimeAsync(10);
    expect(order).toEqual(['A:start']);            // B waits: A is still in flight
    first.resolve();
    await vi.advanceTimersByTimeAsync(10);
    expect(order).toEqual(['A:start', 'A:end', 'B:start', 'B:end']);   // so B (newer) always lands last
  });

  it('an older save slower than a newer one cannot overwrite it on the "server"', async () => {
    const s = createSaver();
    let server = '';
    const slow = deferred();
    s.schedule('p1', async () => { await slow.promise; server = 'old'; }, 0);
    await vi.advanceTimersByTimeAsync(10);
    s.schedule('p1', async () => { server = 'new'; }, 0);
    await vi.advanceTimersByTimeAsync(10);
    slow.resolve();
    await vi.advanceTimersByTimeAsync(10);
    expect(server).toBe('new');
  });

  it('collapses saves queued before the first starts: only the newest runs', async () => {
    const s = createSaver();
    const ran: string[] = [];
    s.schedule('p1', async () => { ran.push('1'); }, 100);
    s.schedule('p1', async () => { ran.push('2'); }, 100);
    s.schedule('p1', async () => { ran.push('3'); }, 100);
    await vi.advanceTimersByTimeAsync(200);
    expect(ran).toEqual(['3']);
  });

  it('isLatest() is false once a newer save has been scheduled (so the older one must not clear the local draft)', async () => {
    const s = createSaver();
    const seen: boolean[] = [];
    const gate = deferred();
    s.schedule('p1', async (isLatest) => { await gate.promise; seen.push(isLatest()); }, 0);
    await vi.advanceTimersByTimeAsync(10);
    s.schedule('p1', async (isLatest) => { seen.push(isLatest()); }, 0);
    gate.resolve();
    await vi.advanceTimersByTimeAsync(10);
    expect(seen).toEqual([false, true]);
  });

  it('different keys do not block each other', async () => {
    const s = createSaver();
    const hold = deferred();
    const ran: string[] = [];
    s.schedule('a', async () => { await hold.promise; ran.push('a'); }, 0);
    s.schedule('b', async () => { ran.push('b'); }, 0);
    await vi.advanceTimersByTimeAsync(10);
    expect(ran).toEqual(['b']);
    hold.resolve();
    await vi.advanceTimersByTimeAsync(10);
    expect(ran).toEqual(['b', 'a']);
  });

  it('a failed save is retried, but never over a newer queued save', async () => {
    const s = createSaver();
    const ran: string[] = [];
    s.schedule('p1', async () => { ran.push('old'); throw new Error('offline'); }, 0);
    await vi.advanceTimersByTimeAsync(10);
    s.schedule('p1', async () => { ran.push('new'); }, 0);
    await vi.advanceTimersByTimeAsync(5000);
    expect(ran).toEqual(['old', 'new']);   // the failed old save is dropped in favour of the newer one
  });
});
