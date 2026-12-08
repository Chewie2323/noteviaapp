import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { db, now } from '@/lib/backend';
import { useApp } from '@/lib/app';
import { useLocalState } from '@/lib/hooks';
import type { Annotation, AnnotationPage, CanvasObject } from '@/lib/types';
import { DEFAULT_TOOLS, InkCanvas, ToolState } from '@/canvas/InkCanvas';
import { Toolbar } from '@/canvas/Toolbar';
import { clearInkDraft, draftIsNewer, loadInkDraft, saveInkDraft } from '@/lib/drafts';
import { applyUpdate, selectionOps, useHistory, useSaver, type ObjUpdate } from '@/canvas/useInk';

const KEY = 'ink';
const blankPage = (): AnnotationPage => ({ key: KEY, source: 'blank', rotation: 0, objects: [] });

/** The user's private handwriting layer for any document (Word, slides, sheets, images, text, Notevia pages). */
export function useDocInk(docId: string | undefined) {
  const app = useApp();
  const [ann, setAnnState] = useState<Annotation | null>(null);
  const annRef = useRef<Annotation | null>(null);
  const setAnn = useCallback((a: Annotation | null) => { annRef.current = a; setAnnState(a); }, []);
  const [selected, setSelected] = useState<string[]>([]);
  const hist = useHistory();
  const saver = useSaver();
  const [tools, setTools] = useLocalState<ToolState>('nv-doc-tools', { ...DEFAULT_TOOLS, tool: 'pen', pen: 'ballpoint' });

  /** Park the ink on this device the moment it changes, then save it. One saver key per annotation row, so saves never overlap. */
  const persistAnn = useCallback((a: Annotation) => {
    const stamp = Date.now(), k = `ink:${a.id}`;
    saveInkDraft(k, a.pages, stamp);
    saver.schedule(k, async (isLatest) => {
      try { await db.update('annotations', a.id, { pages: a.pages, updated_at: new Date(stamp).toISOString() }, true); if (isLatest()) clearInkDraft(k); }
      catch (e) { if (isLatest()) await saveInkDraft(k, a.pages, stamp); throw e; }
    });
  }, [saver]);

  useEffect(() => {
    if (!docId) return;
    let alive = true, recovered = false;
    setAnn(null);
    (async () => {
      let a = (await db.list<Annotation>('annotations', { document_id: docId, owner_id: app.user.id }))[0];
      if (!a) a = await db.insert<Annotation>('annotations', { document_id: docId, owner_id: app.user.id, pages: [blankPage()], updated_at: now() });
      if (!a.pages?.length) a = { ...a, pages: [blankPage()] };
      // put back any ink that never reached the server (crash, app kill, dropped connection)
      const d = await loadInkDraft<Annotation['pages']>(`ink:${a.id}`);
      if (d && draftIsNewer(d.at, a.updated_at)) { a = { ...a, pages: d.data }; recovered = true; } else if (d) clearInkDraft(`ink:${a.id}`);
      if (alive) { setAnn(a); if (recovered) persistAnn(a); }
    })().catch((e) => console.error('ink layer', e));
    return () => { alive = false; };
  }, [docId, app.user.id]);

  const objects: CanvasObject[] = ann?.pages[0]?.objects ?? [];
  const setObjects = useCallback((u: ObjUpdate, record = true) => {
    const cur = annRef.current;
    if (!cur) return;
    const before = cur.pages[0].objects;
    const objs = applyUpdate(u, before);
    if (objs === before) return;
    if (record) hist.push(KEY, before);
    const next = { ...cur, pages: [{ ...cur.pages[0], objects: objs }, ...cur.pages.slice(1)] };
    setAnn(next);
    persistAnn(next);
  }, [hist, persistAnn, setAnn]);
  const undo = () => { const cur = annRef.current?.pages[0].objects ?? []; const v = hist.undo(KEY, cur); if (v) setObjects(v, false); };
  const redo = () => { const cur = annRef.current?.pages[0].objects ?? []; const v = hist.redo(KEY, cur); if (v) setObjects(v, false); };
  return {
    ready: !!ann, objects, setObjects, undo, redo, tools, setTools, selected, setSelected, saver,
    canUndo: hist.canUndo(KEY), canRedo: hist.canRedo(KEY),
    toolbar: (
      <Toolbar tools={tools} setTools={setTools} canUndo={hist.canUndo(KEY)} canRedo={hist.canRedo(KEY)} onUndo={undo} onRedo={redo}
        selection={objects.filter((o) => selected.includes(o.id))}
        onPatch={(fn) => setObjects((prev) => selectionOps(prev, selected).patch(fn))} onDelete={() => { setObjects((prev) => selectionOps(prev, selected).remove()); setSelected([]); }}
        onDuplicate={() => { let ids: string[] = []; setObjects((prev) => { const r = selectionOps(prev, selected).duplicate(); ids = r.ids; return r.objects; }); setSelected(ids); }} onOrder={(f) => setObjects((prev) => selectionOps(prev, selected).order(f))} />
    ),
  };
}
export type DocInk = ReturnType<typeof useDocInk>;

/**
 * Lays a transparent ink canvas over `children`, sized to match them.
 * While `writing` is on the pen (Apple Pencil, S Pen, finger or mouse) draws straight onto the content; otherwise
 * the strokes stay visible but touches pass through so you can scroll, type and select as normal.
 */
export function InkOverlay({ ink, writing, children, className }: { ink: DocInk; writing: boolean; children: ReactNode; className?: string }) {
  const app = useApp();
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const el = ref.current; if (!el) return;
    const measure = () => setSize({ w: Math.round(el.clientWidth), h: Math.round(el.scrollHeight) });
    measure();
    const ro = new ResizeObserver(measure); ro.observe(el);
    const mo = new MutationObserver(measure); mo.observe(el, { childList: true, subtree: true, characterData: true });
    return () => { ro.disconnect(); mo.disconnect(); };
  }, []);
  return (
    <div ref={ref} className={`relative ${className || ''}`}>
      {children}
      {ink.ready && size.w > 0 && (
        <div className="absolute left-0 top-0 z-20" style={{ width: size.w, height: size.h, pointerEvents: writing ? 'auto' : 'none' }} data-ink-overlay>
          <InkCanvas width={size.w} height={size.h} zoom={1} objects={ink.objects} onCommit={(o) => ink.setObjects(o)} selected={ink.selected} onSelect={ink.setSelected}
            tools={ink.tools} background={{ kind: 'none' }} readOnly={!writing} pencilOnly={!!app.user.settings?.pencil_only} onUndo={ink.undo} onRedo={ink.redo} tapUndo={app.user.settings?.tap_undo === true} />
        </div>
      )}
    </div>
  );
}
