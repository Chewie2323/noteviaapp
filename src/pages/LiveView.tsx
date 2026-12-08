import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Radio, WifiOff, Loader2, CircleSlash } from 'lucide-react';
import { Lockup } from '@/components/common';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { LiveViewer } from '@/live/viewer';
import { LiveSheet } from '@/live/LiveSheet';
import { openTransport } from '@/live/transport';
import { cleanCode } from '@/live/protocol';
import { cn } from '@/lib/utils';

/** Public page: anyone with the code or link can watch. Nothing is stored; leaving the page drops everything this viewer holds. */
export function LiveJoin() {
  const nav = useNavigate();
  const [v, setV] = useState('');
  const code = cleanCode(v);
  return (
    <Shell>
      <div className="mx-auto mt-16 max-w-md rounded-2xl border border-border bg-card p-6 text-center shadow-soft">
        <div className="mx-auto mb-3 grid size-11 place-items-center rounded-xl bg-secondary text-lavender-ink"><Radio className="size-5" /></div>
        <h1 className="text-xl font-semibold">Watch a live session</h1>
        <p className="mt-1 text-sm text-muted-foreground">Enter the code you were given. You will see the handwriting appear as it is written.</p>
        <form className="mt-4 flex gap-2" onSubmit={(e) => { e.preventDefault(); if (code.length === 10) nav(`/live/${code}`); }}>
          <Input autoFocus value={v} onChange={(e) => setV(e.target.value)} placeholder="K7M2Q-9XWPA" aria-label="Session code" className="text-center uppercase tracking-widest" />
          <Button type="submit" disabled={code.length !== 10}>Watch</Button>
        </form>
      </div>
    </Shell>
  );
}

export default function LiveView() {
  const { code: raw = '' } = useParams();
  const code = cleanCode(raw);
  const valid = code.length === 10;
  const [viewer, setViewer] = useState<LiveViewer | null>(null);
  const holder = useRef<{ code: string; v: LiveViewer; kill: any } | null>(null);
  // created in an effect (not during render) and closed with a deferred cleanup, so React StrictMode's double mount in development
  // keeps one live viewer instead of closing it
  useEffect(() => {
    if (!valid) { setViewer(null); return; }
    let h = holder.current;
    if (h && h.code === code) { clearTimeout(h.kill); h.kill = null; }
    else { h = { code, v: new LiveViewer(openTransport(code)), kill: null }; holder.current = h; }
    setViewer(h.v);
    const mine = h;
    return () => { mine.kill = setTimeout(() => { mine.v.close(); if (holder.current === mine) holder.current = null; }, 0); };
  }, [code, valid]);
  const st = useSyncExternalStore(
    (cb) => (viewer ? viewer.onState(cb) : () => {}),
    () => (viewer ? viewer.getState() : null),
  );
  if (!viewer || !st) return <Shell><Notice icon={<CircleSlash />} title="That code does not look right" body="Check it and try again." action={<Link to="/live"><Button>Enter a code</Button></Link>} /></Shell>;
  if (st.phase === 'ended') return <Shell><Notice icon={<CircleSlash />} title="This live session has ended" body="The handwriting is gone. Live ink is never saved." action={<Link to="/live"><Button variant="outline">Join another session</Button></Link>} /></Shell>;

  const chip = st.link === 'offline' ? { cls: 'bg-red-500/10 text-red-700 dark:text-red-300', text: 'Reconnecting… your view catches up on its own', icon: <WifiOff className="size-3.5" /> }
    : !st.synced ? { cls: 'bg-amber-500/15 text-amber-700 dark:text-amber-300', text: st.link === 'connecting' ? 'Connecting…' : 'Waiting for the writer…', icon: <Loader2 className="size-3.5 animate-spin" /> }
      : !st.writerOnline ? { cls: 'bg-amber-500/15 text-amber-700 dark:text-amber-300', text: 'Writer is reconnecting…', icon: <Loader2 className="size-3.5 animate-spin" /> }
        : { cls: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300', text: 'Live', icon: <span className="size-2 animate-pulse rounded-full bg-emerald-500" /> };
  return (
    <Shell right={<span className={cn('inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium', chip.cls)} role="status">{chip.icon}{chip.text}</span>}>
      <div className="min-h-0 flex-1 p-3"><LiveSheet viewer={viewer} /></div>
      <p className="pb-2 text-center text-[11px] text-muted-foreground">Live view: nothing is saved</p>
    </Shell>
  );
}

function Shell({ children, right }: { children: React.ReactNode; right?: React.ReactNode }) {
  return (
    <div className="fixed inset-0 flex flex-col bg-ivory dark:bg-background">
      <header className="flex items-center gap-3 px-4 py-2.5"><Link to="/" aria-label="Notevia"><Lockup size={26} /></Link><div className="flex-1" />{right}</header>
      {children}
    </div>
  );
}
function Notice({ icon, title, body, action }: { icon: React.ReactNode; title: string; body: string; action?: React.ReactNode }) {
  return (
    <div className="mx-auto mt-24 max-w-sm px-4 text-center">
      <div className="mx-auto mb-3 grid size-12 place-items-center rounded-2xl bg-muted text-muted-foreground [&_svg]:size-6">{icon}</div>
      <h1 className="text-lg font-semibold">{title}</h1><p className="mt-1 text-sm text-muted-foreground">{body}</p>
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}
