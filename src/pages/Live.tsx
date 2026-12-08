import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Radio, ArrowLeft, Users, Wifi, WifiOff, Copy, Share2, Undo2, Redo2, Eraser, Hand, PenTool, Pen, Pencil, Highlighter, Trash2, StopCircle, ScanLine, Info } from 'lucide-react';
import { useApp, ask } from '@/lib/app';
import { InkCanvas, DEFAULT_TOOLS, type ToolState } from '@/canvas/InkCanvas';
import { PEN_DEFAULTS } from '@/canvas/strokes';
import { applyUpdate, useHistory, type ObjUpdate } from '@/canvas/useInk';
import { LiveWriter, type WriterState } from '@/live/writer';
import { newCode, prettyCode, cleanCode } from '@/live/protocol';
import { openTransport, LIVE_ACROSS_DEVICES } from '@/live/transport';
import type { CanvasObject, PenKind, StrokeObj, TemplateId } from '@/lib/types';
import { Button } from '@/components/ui/button';
import { Input, NativeSelect } from '@/components/ui/input';
import { Popover, PopoverAnchor, PopoverContent, Slider, Tooltip } from '@/components/ui/misc';
import { PageHeader } from '@/components/common';
import { cn, HIGHLIGHTS, INK } from '@/lib/utils';
import { isNative } from '@/lib/native';

type Orientation = 'landscape' | 'portrait';
const SHEET: Record<Orientation, { w: number; h: number }> = { landscape: { w: 1600, h: 1200 }, portrait: { w: 1200, h: 1600 } };
const PAPERS: { id: TemplateId; label: string }[] = [{ id: 'blank', label: 'Blank' }, { id: 'lined', label: 'Lined' }, { id: 'grid', label: 'Grid' }, { id: 'dotted', label: 'Dotted' }];
const PEN_ICONS: Record<PenKind, any> = { ballpoint: PenTool, fountain: Pen, pencil: Pencil, highlighter: Highlighter };

/** Where viewers open the session. Native apps have no web address of their own, so set VITE_PUBLIC_URL for share links from the app. */
export function liveLink(code: string) {
  const base = (import.meta.env.VITE_PUBLIC_URL as string | undefined) || (isNative() ? '' : location.origin);
  return base ? `${base.replace(/\/$/, '')}/live/${code}` : '';
}

export default function Live() {
  const nav = useNavigate();
  const [orientation, setOrientation] = useState<Orientation>('landscape');
  const [paper, setPaper] = useState<TemplateId>('blank');
  const [session, setSession] = useState<{ code: string; orientation: Orientation; paper: TemplateId } | null>(null);
  const [join, setJoin] = useState('');
  if (session) return <LiveSession key={session.code} {...session} onEnded={() => setSession(null)} />;
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader icon={<Radio />} title="Live ink" subtitle="Write with your Apple Pencil and let other people watch your handwriting appear on their own screens, as you write." />
      <div className="grid gap-5 rounded-2xl border border-border bg-card p-6 shadow-soft">
        <div className="flex items-start gap-3 rounded-xl bg-secondary/60 p-3 text-sm">
          <Info className="mt-0.5 size-4 shrink-0 text-lavender-deep" />
          <p><b className="font-medium">Live ink is temporary.</b> Nothing you write here is saved to your notebooks, your account or any server. It exists only while the session is open, and disappears when you clear the sheet or end the session.</p>
        </div>
        {!LIVE_ACROSS_DEVICES && <p className="rounded-xl border border-dashed border-border p-3 text-sm text-muted-foreground">Demo mode: viewers can watch from other tabs or windows of this browser. Connect Supabase (see README) to share with other devices.</p>}
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="grid gap-1.5 text-sm font-medium">Sheet
            <NativeSelect value={orientation} onChange={(e) => setOrientation(e.target.value as Orientation)} aria-label="Sheet orientation"><option value="landscape">Landscape (4:3)</option><option value="portrait">Portrait (3:4)</option></NativeSelect>
          </label>
          <label className="grid gap-1.5 text-sm font-medium">Paper
            <NativeSelect value={paper} onChange={(e) => setPaper(e.target.value as TemplateId)} aria-label="Paper">{PAPERS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}</NativeSelect>
          </label>
        </div>
        <div><Button size="lg" onClick={() => setSession({ code: newCode(), orientation, paper })}><Radio /> Start live session</Button></div>
        <div className="border-t border-border pt-4">
          <p className="mb-2 text-sm font-medium">Watching someone else?</p>
          <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); const c = cleanCode(join); if (c.length === 10) nav(`/live/${c}`); }}>
            <Input value={join} onChange={(e) => setJoin(e.target.value)} placeholder="Session code, e.g. K7M2Q-9XWPA" aria-label="Session code" className="max-w-xs uppercase" />
            <Button type="submit" variant="outline" disabled={cleanCode(join).length !== 10}>Join</Button>
          </form>
        </div>
      </div>
    </div>
  );
}

function LiveSession({ code, orientation, paper, onEnded }: { code: string; orientation: Orientation; paper: TemplateId; onEnded: () => void }) {
  const app = useApp();
  const dims = SHEET[orientation];
  const [writer, setWriter] = useState<LiveWriter | null>(null);
  const holder = useRef<{ w: LiveWriter; kill: any } | null>(null);
  // React StrictMode mounts effects twice in development; the deferred cleanup keeps ONE writer alive across that
  useEffect(() => {
    if (holder.current) { clearTimeout(holder.current.kill); setWriter(holder.current.w); }
    else { const w = new LiveWriter(openTransport(code), { w: dims.w, h: dims.h, bg: paper }); holder.current = { w, kill: null }; setWriter(w); }
    return () => { const h = holder.current; if (h) h.kill = setTimeout(() => { h.w.endSession(); if (holder.current === h) holder.current = null; }, 0); };
  }, [code]);

  const [st, setSt] = useState<WriterState>({ status: 'connecting', viewers: 0, strokes: 0, ended: false });
  useEffect(() => {
    if (!writer) return;
    const read = () => setSt(writer.state());
    read();
    const off = writer.subscribe(read);
    const t = setInterval(read, 3000);
    return () => { off(); clearInterval(t); };
  }, [writer]);

  // warn before a refresh or tab close would end the session
  useEffect(() => {
    const h = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', h);
    return () => window.removeEventListener('beforeunload', h);
  }, []);

  // ---- ink: in memory only. It lives in this component's state and is gone when the session ends.
  const [objects, setObjects] = useState<CanvasObject[]>([]);
  const objRef = useRef(objects); objRef.current = objects;
  const [selected, setSelected] = useState<string[]>([]);
  const hist = useHistory();
  const [tools, setTools] = useState<ToolState>({ ...DEFAULT_TOOLS, tool: 'pen', pen: 'fountain' });
  const strokes = (o: CanvasObject[]) => o.filter((x): x is StrokeObj => x.type === 'stroke');
  const commit = useCallback((u: ObjUpdate, record = true) => {
    const next = applyUpdate(u, objRef.current);   // always built from the CURRENT sheet, never a stale render
    if (next === objRef.current) return;
    if (record) hist.push('live', objRef.current);
    objRef.current = next; setObjects(next);
    writer?.reconcile(strokes(next));
  }, [writer, hist]);
  const undo = () => { const v = hist.undo('live', objRef.current); if (v) commit(v, false); };
  const redo = () => { const v = hist.redo('live', objRef.current); if (v) commit(v, false); };
  const clear = () => { if (objRef.current.length) commit([]); };

  // ---- fit the sheet to the screen (and refit when the iPad is rotated), until the writer pinches to zoom
  const box = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState(0.5);
  const [fit, setFit] = useState(true);
  useEffect(() => {
    const el = box.current; if (!el) return;
    const apply = () => { if (fit) setZoom(Math.max(0.2, Math.min(2, Math.min((el.clientWidth - 32) / dims.w, (el.clientHeight - 32) / dims.h)))); };
    apply();
    const ro = new ResizeObserver(apply); ro.observe(el);
    return () => ro.disconnect();
  }, [fit, dims.w, dims.h]);

  const [share, setShare] = useState(true);
  const link = liveLink(code);
  const endSession = async () => {
    if (!(await ask.confirm('End live session?', 'Everyone watching is disconnected and the handwriting is discarded. It cannot be recovered.', 'End session'))) return;
    holder.current && clearTimeout(holder.current.kill);
    writer?.endSession(); holder.current = null;
    setObjects([]); onEnded();
  };

  const linkState = st.status === 'online' ? { icon: <Wifi className="size-3.5" />, text: 'Live', cls: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300' }
    : st.status === 'connecting' ? { icon: <Wifi className="size-3.5" />, text: 'Connecting…', cls: 'bg-amber-500/15 text-amber-700 dark:text-amber-300' }
      : { icon: <WifiOff className="size-3.5" />, text: 'Offline: keep writing, viewers catch up when you reconnect', cls: 'bg-red-500/10 text-red-700 dark:text-red-300' };

  return (
    <div className="fixed inset-0 z-[80] flex flex-col bg-ivory dark:bg-background">
      <div className="flex flex-wrap items-center gap-2 px-3 py-2">
        <Tooltip content="End session"><Button size="icon" variant="ghost" aria-label="End session" onClick={endSession}><ArrowLeft /></Button></Tooltip>
        <span className={cn('inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium', linkState.cls)} role="status">{linkState.icon}{linkState.text}</span>
        <span className="inline-flex items-center gap-1.5 rounded-full bg-muted px-2.5 py-1 text-xs text-muted-foreground" title="People watching right now"><Users className="size-3.5" /> {st.viewers} watching</span>
        <div className="flex-1" />
        <Popover open={share} onOpenChange={setShare}>
          <PopoverAnchor asChild><Button size="sm" variant="secondary" onClick={() => setShare((s) => !s)}><Share2 /> Invite</Button></PopoverAnchor>
          <PopoverContent align="end" className="w-80 p-4" onOpenAutoFocus={(e) => e.preventDefault()}>
            <p className="text-xs text-muted-foreground">Session code</p>
            <p className="select-all text-2xl font-semibold tracking-widest tabular-nums">{prettyCode(code)}</p>
            {link ? <p className="mt-2 break-all text-xs text-muted-foreground">{link}</p> : <p className="mt-2 text-xs text-muted-foreground">Viewers open Notevia in a browser, go to <b>/live</b> and type the code.</p>}
            <div className="mt-3 flex gap-2">
              <Button size="sm" onClick={() => { navigator.clipboard?.writeText(link || prettyCode(code)); app.toast(link ? 'Link copied' : 'Code copied'); }}><Copy /> {link ? 'Copy link' : 'Copy code'}</Button>
              {typeof navigator.share === 'function' && link && <Button size="sm" variant="outline" onClick={() => navigator.share({ title: 'Watch my handwriting live', url: link }).catch(() => {})}><Share2 /> Share</Button>}
            </div>
            {!LIVE_ACROSS_DEVICES && <p className="mt-3 text-[11px] text-muted-foreground">Demo mode: only tabs of this browser can join.</p>}
          </PopoverContent>
        </Popover>
        <Button size="sm" variant="ghost" onClick={() => setFit(true)} title="Fit the sheet to the screen"><ScanLine /> Fit</Button>
        <Button size="sm" variant="destructive" onClick={endSession}><StopCircle /> End</Button>
      </div>

      <div className="px-3"><LiveToolbar tools={tools} setTools={setTools} canUndo={hist.canUndo('live')} canRedo={hist.canRedo('live')} onUndo={undo} onRedo={redo} onClear={clear} /></div>

      <div ref={box} data-scroll className="mt-2 min-h-0 flex-1 overflow-auto [-webkit-overflow-scrolling:touch] [overscroll-behavior:contain]">
        <div className="flex min-h-full min-w-fit items-center justify-center p-4">
          {writer && (
            <div className="overflow-hidden rounded-md shadow-lift ring-1 ring-black/5">
              <InkCanvas width={dims.w} height={dims.h} zoom={zoom} onZoom={(z) => { setFit(false); setZoom(z); }} objects={objects} onCommit={(o) => commit(o)}
                selected={selected} onSelect={setSelected} tools={tools} background={{ kind: 'template', template: paper }}
                pencilOnly={!!app.user.settings?.pencil_only} onUndo={undo} onRedo={redo} tapUndo={app.user.settings?.tap_undo === true} live={writer} />
            </div>
          )}
        </div>
      </div>
      <p className="px-4 pb-2 text-center text-[11px] text-muted-foreground">Temporary ink: not saved anywhere. Clearing the sheet or ending the session discards it.</p>
    </div>
  );
}

function TB({ active, title, onClick, children, disabled }: { active?: boolean; title: string; onClick?: () => void; children: React.ReactNode; disabled?: boolean }) {
  return (
    <Tooltip content={title}>
      <button type="button" aria-label={title} aria-pressed={active} onClick={onClick} disabled={disabled}
        className={cn('grid h-9 w-9 shrink-0 place-items-center rounded-xl transition disabled:opacity-35 [&_svg]:size-[18px]', active ? 'bg-[#B9A5E8] text-charcoal shadow-sm' : 'text-white/75 hover:bg-white/10 hover:text-white')}>{children}</button>
    </Tooltip>
  );
}

/** Pens, colour, thickness, eraser, undo/redo, clear: only what live writing needs. */
function LiveToolbar({ tools, setTools, canUndo, canRedo, onUndo, onRedo, onClear }: { tools: ToolState; setTools: (t: ToolState) => void; canUndo: boolean; canRedo: boolean; onUndo: () => void; onRedo: () => void; onClear: () => void }) {
  const set = (p: Partial<ToolState>) => setTools({ ...tools, ...p });
  const [panel, setPanel] = useState<PenKind | null>(null);
  const pens = Object.keys(PEN_ICONS) as PenKind[];
  return (
    <div className="flex items-center gap-0.5 overflow-x-auto no-scrollbar rounded-[22px] bg-charcoal px-2 py-1.5 text-white shadow-lift" role="toolbar" aria-label="Live ink tools">
      {pens.map((id) => {
        const Ic = PEN_ICONS[id], active = tools.tool === 'pen' && tools.pen === id;
        const palette = id === 'highlighter' ? HIGHLIGHTS : INK;
        return (
          <Popover key={id} open={panel === id} onOpenChange={(o) => !o && setPanel(null)}>
            <PopoverAnchor asChild>
              <span className="relative inline-flex shrink-0">
                <TB title={`${PEN_DEFAULTS[id].label}${active ? ': tap again for colour & thickness' : ''}`} active={active} onClick={() => { if (active) setPanel(panel === id ? null : id); else { set({ tool: 'pen', pen: id }); setPanel(null); } }}>
                  <span className="relative"><Ic /><span className="absolute -bottom-1 left-1/2 h-1 w-3 -translate-x-1/2 rounded-full" style={{ background: tools.colors[id] }} /></span>
                </TB>
              </span>
            </PopoverAnchor>
            <PopoverContent align="start" className="w-72 p-3" onOpenAutoFocus={(e) => e.preventDefault()}>
              <div className="flex flex-wrap items-center gap-2">
                {palette.map((c) => (
                  <button key={c} type="button" aria-label={`Colour ${c}`} onClick={() => set({ colors: { ...tools.colors, [id]: c } })}
                    className={cn('h-7 w-7 rounded-full border border-black/5 transition ring-offset-2 ring-offset-popover', tools.colors[id].toLowerCase() === c.toLowerCase() && 'scale-110 ring-2 ring-primary')} style={{ background: c }} />
                ))}
              </div>
              <div className="mt-3 flex items-center gap-2 text-xs text-muted-foreground">Thickness
                <Slider className="w-32" min={id === 'highlighter' ? 8 : 1} max={id === 'highlighter' ? 44 : 24} step={0.5} value={[tools.sizes[id]]} onValueChange={([v]) => set({ sizes: { ...tools.sizes, [id]: v } })} aria-label="Thickness" />
                <span className="w-8 tabular-nums">{tools.sizes[id]}</span>
              </div>
            </PopoverContent>
          </Popover>
        );
      })}
      <TB title="Eraser" active={tools.tool === 'eraser'} onClick={() => set({ tool: 'eraser' })}><Eraser /></TB>
      <TB title="Pan / scroll" active={tools.tool === 'hand'} onClick={() => set({ tool: 'hand' })}><Hand /></TB>
      <span className="mx-1 h-6 w-px shrink-0 bg-white/20" />
      <TB title="Undo" disabled={!canUndo} onClick={onUndo}><Undo2 /></TB>
      <TB title="Redo" disabled={!canRedo} onClick={onRedo}><Redo2 /></TB>
      <span className="mx-1 h-6 w-px shrink-0 bg-white/20" />
      <TB title="Clear the sheet (you can undo)" onClick={onClear}><Trash2 /></TB>
      <div className="flex-1" />
      {tools.tool === 'eraser' && <span className="shrink-0 px-2 text-xs text-white/60">Erases whole strokes you touch</span>}
    </div>
  );
}
