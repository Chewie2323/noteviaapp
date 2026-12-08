import { useEffect, useRef, useState } from 'react';
import { drawTemplate } from '@/canvas/paper';
import { StrokeGeometry, geometryFromPoints, outlinePath } from '@/canvas/inkGeometry';
import type { TemplateId } from '@/lib/types';
import type { LiveViewer } from './viewer';
import type { StrokeRec, WireHead } from './protocol';

const optsFor = (h: WireHead) => ({ size: h.s, gain: h.g, round: h.pen !== 'highlighter' });
function paint(ctx: CanvasRenderingContext2D, h: WireHead, path: Path2D) {
  ctx.save();
  ctx.globalAlpha = h.o;
  if (h.pen === 'highlighter') ctx.globalCompositeOperation = 'multiply';
  ctx.fillStyle = h.c; ctx.fill(path);
  ctx.restore();
}

/**
 * The viewer's sheet. One high-resolution canvas showing the writer's sheet scaled to fit (same logical coordinates as the writer,
 * so handwriting lands in exactly the same place on any screen size or orientation). Finished strokes live on a cached layer; strokes
 * still being written are rebuilt incrementally every frame, so they grow with the pen instead of appearing in chunks.
 * Rendering uses the same geometry code as the writer's own canvas.
 */
export function LiveSheet({ viewer, className }: { viewer: LiveViewer; className?: string }) {
  const wrap = useRef<HTMLDivElement>(null);
  const cv = useRef<HTMLCanvasElement>(null);
  const [box, setBox] = useState({ w: 0, h: 0 });
  const [, bump] = useState(0);

  useEffect(() => {
    const el = wrap.current; if (!el) return;
    const ro = new ResizeObserver(() => setBox({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el); setBox({ w: el.clientWidth, h: el.clientHeight });
    return () => ro.disconnect();
  }, []);

  const meta = viewer.meta;
  const scale = box.w && box.h ? Math.min(box.w / meta.w, box.h / meta.h) : 0;
  const cssW = Math.floor(meta.w * scale), cssH = Math.floor(meta.h * scale);

  useEffect(() => {
    const canvas = cv.current; if (!canvas || !scale) return;
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    const pw = Math.max(1, Math.round(cssW * dpr)), ph = Math.max(1, Math.round(cssH * dpr));
    canvas.width = pw; canvas.height = ph;
    const ctx = canvas.getContext('2d')!;
    const base = document.createElement('canvas'); base.width = pw; base.height = ph;
    const bctx = base.getContext('2d')!;
    const k = (pw / meta.w);   // logical → device pixels

    const paths = new Map<string, { sig: string; path: Path2D }>();
    const active = new Map<string, { g: StrokeGeometry; fed: number; rev: number }>();
    const onBase = new Set<string>();
    let needBase = true, raf = 0;

    const pathFor = (r: StrokeRec) => {
      const sig = `${r.rev}:${r.points.length}`;
      const hit = paths.get(r.head.id);
      if (hit && hit.sig === sig) return hit.path;
      const path = outlinePath(geometryFromPoints(r.points, optsFor(r.head)).outline());
      paths.set(r.head.id, { sig, path });
      return path;
    };
    const drawBase = () => {
      bctx.setTransform(1, 0, 0, 1, 0, 0); bctx.clearRect(0, 0, pw, ph);
      bctx.setTransform(k, 0, 0, k, 0, 0);
      drawTemplate(bctx, meta.w, meta.h, meta.bg as TemplateId);
      onBase.clear();
      const live = new Set<string>();
      for (const r of viewer.store.strokes.values()) {
        live.add(r.head.id);
        if (r.done) { paint(bctx, r.head, pathFor(r)); onBase.add(r.head.id); }
      }
      for (const id of Array.from(paths.keys())) if (!live.has(id)) paths.delete(id);
      for (const id of Array.from(active.keys())) if (!live.has(id)) active.delete(id);
      needBase = false;
    };
    const frame = () => {
      raf = 0;
      if (needBase) drawBase();
      const pending: StrokeRec[] = [];
      for (const r of viewer.store.strokes.values()) {
        if (r.done) {
          if (!onBase.has(r.head.id)) { paint(bctx, r.head, pathFor(r)); onBase.add(r.head.id); active.delete(r.head.id); }
        } else pending.push(r);
      }
      ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, pw, ph);
      ctx.drawImage(base, 0, 0);
      ctx.setTransform(k, 0, 0, k, 0, 0);
      for (const r of pending) {
        let a = active.get(r.head.id);
        if (!a || a.rev !== r.rev || a.fed > r.points.length / 3) { a = { g: new StrokeGeometry(optsFor(r.head)), fed: 0, rev: r.rev }; active.set(r.head.id, a); }
        for (let i = a.fed, n = r.points.length / 3; i < n; i++) a.g.push(r.points[i * 3], r.points[i * 3 + 1], r.points[i * 3 + 2]);
        a.fed = r.points.length / 3;
        if (a.g.count) paint(ctx, r.head, outlinePath(a.g.outline()));
      }
    };
    const ask = () => { if (!raf) raf = requestAnimationFrame(frame); };
    const off = viewer.onChange((c) => { if (c.kind === 'full') needBase = true; ask(); });
    ask();
    return () => { off(); if (raf) cancelAnimationFrame(raf); };
  }, [viewer, scale, cssW, cssH, meta.w, meta.h, meta.bg]);

  // the sheet size / paper can change when a snapshot arrives
  useEffect(() => viewer.onState(() => bump((n) => n + 1)), [viewer]);

  return (
    <div ref={wrap} className={className} style={{ display: 'grid', placeItems: 'center', width: '100%', height: '100%' }}>
      <canvas ref={cv} role="img" aria-label="Live handwriting" style={{ width: cssW, height: cssH, background: '#fff', borderRadius: 6, boxShadow: '0 8px 30px rgba(47,43,69,.14), 0 0 0 1px rgba(0,0,0,.05)', touchAction: 'manipulation' }} />
    </div>
  );
}
