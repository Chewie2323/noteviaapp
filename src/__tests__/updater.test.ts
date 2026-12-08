import { describe, it, expect, vi } from 'vitest';

vi.mock('@/lib/backend', () => ({ db: {} }));
vi.mock('@/canvas/inkActivity', () => ({ inkIdle: () => true }));
import { applyToPage, applyUpdate, type ObjUpdate } from '@/canvas/useInk';
import type { CanvasObject } from '@/lib/types';

const stroke = (id: string) => ({ id, type: 'stroke', pen: 'ballpoint', x: 0, y: 0, points: [0, 0, 0.5], color: '#000', size: 3, opacity: 1 } as unknown as CanvasObject);
type Pg = { id: string; objects: CanvasObject[] };

describe('applyToPage (what NotebookEditor.setObjects uses)', () => {
  it('two rapid strokes both survive when applied to the newest state', () => {
    let pages: Pg[] = [{ id: 'p1', objects: [] }];
    const commit = (u: ObjUpdate) => { const r = applyToPage(pages, 0, u); if (r) pages = r.pages; };
    commit((prev) => [...prev, stroke('a')]);
    commit((prev) => [...prev, stroke('b')]);    // fired before any re-render: still sees 'a'
    expect(pages[0].objects.map((o) => o.id)).toEqual(['a', 'b']);
  });

  it('documents the bug it prevents: appending to a stale snapshot drops the first stroke', () => {
    let pages: Pg[] = [{ id: 'p1', objects: [] }];
    const staleRender = pages[0].objects;           // what the canvas saw when pen 2 went down
    const commit = (u: ObjUpdate) => { const r = applyToPage(pages, 0, u); if (r) pages = r.pages; };
    commit((prev) => [...prev, stroke('a')]);
    commit([...staleRender, stroke('b')]);          // old-style commit built from the stale list
    expect(pages[0].objects.map((o) => o.id)).toEqual(['b']);   // 'a' lost — exactly the Thai-writing symptom
  });

  it('touches only the targeted page', () => {
    const pages: Pg[] = [{ id: 'p1', objects: [stroke('x')] }, { id: 'p2', objects: [] }];
    const r = applyToPage(pages, 1, (prev) => [...prev, stroke('y')])!;
    expect(r.pages[0]).toBe(pages[0]);
    expect(r.pages[1].objects.map((o) => o.id)).toEqual(['y']);
    expect(r.before).toBe(pages[1].objects);
  });

  it('returns null for no-ops and for a missing page', () => {
    const pages: Pg[] = [{ id: 'p1', objects: [stroke('x')] }];
    expect(applyToPage(pages, 0, (prev) => prev)).toBeNull();
    expect(applyToPage(pages, 3, () => [])).toBeNull();
  });

  it('eraser updaters remove only what was erased, leaving strokes added meanwhile', () => {
    let pages: Pg[] = [{ id: 'p1', objects: [stroke('a'), stroke('b')] }];
    const gone = new Set(['a']);
    const commit = (u: ObjUpdate) => { const r = applyToPage(pages, 0, u); if (r) pages = r.pages; };
    commit((prev) => [...prev, stroke('c')]);                 // a stroke lands first
    commit((prev) => prev.filter((o) => !gone.has(o.id)));    // then the eraser commit
    expect(pages[0].objects.map((o) => o.id)).toEqual(['b', 'c']);
  });

  it('applyUpdate accepts a plain list or a function', () => {
    expect(applyUpdate([stroke('z')], [])[0].id).toBe('z');
    expect(applyUpdate((p) => [...p, stroke('q')], [stroke('p')]).map((o) => o.id)).toEqual(['p', 'q']);
  });
});
