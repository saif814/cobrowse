import { Link, useNavigate, useParams } from 'react-router-dom';
import { useEffect, useMemo, useState } from 'react';
import BrowserViewport from '../components/BrowserViewport';
import CopyButton from '../components/CopyButton';
import Logo from '../components/Logo';
import NameForm from '../components/NameForm';
import Participants from '../components/Participants';
import { Page } from '../components/Shell';
import Toolbar from '../components/Toolbar';
import { useRoom, type ConnStatus } from '../hooks/useRoom';
import { clearHostCreds, loadHostCreds, loadName, saveName } from '../lib/session';

export default function Room() {
  const { ref = '' } = useParams();
  const creds = useMemo(() => loadHostCreds(ref), [ref]);
  const [name, setName] = useState<string | null>(creds?.name ?? null);

  if (!name) {
    return (
      <Page narrow>
        <h1 className="text-2xl font-medium tracking-tight">Join this session</h1>
        <p className="mb-6 mt-2 text-[14px] leading-relaxed text-muted">
          Pick a name so others can see who is watching. You will see the host’s browser live; only the host can control it.
        </p>
        <div className="rounded-lg border border-line bg-surface p-5">
          <NameForm initial={loadName()} submitLabel="Join" onSubmit={(n) => { saveName(n); setName(n); }} />
        </div>
      </Page>
    );
  }
  return <Workspace roomRef={ref} name={name} hostToken={creds?.token} code={creds?.code} />;
}

const STATUS_LABEL: Record<ConnStatus, { text: string; dot: string }> = {
  connecting: { text: 'Connecting', dot: 'bg-amber-400' },
  connected: { text: 'Live', dot: 'bg-emerald-400' },
  reconnecting: { text: 'Reconnecting', dot: 'bg-amber-400' },
  ended: { text: 'Ended', dot: 'bg-white/40' },
  error: { text: 'Disconnected', dot: 'bg-red-400' },
};

function Workspace({ roomRef, name, hostToken, code }: { roomRef: string; name: string; hostToken?: string; code?: string }) {
  const navigate = useNavigate();
  const r = useRoom({ room: roomRef, name, hostToken });
  const isHost = r.role === 'host';
  const inviteUrl = `${window.location.origin}/r/${roomRef}`;

  useEffect(() => { document.title = r.state?.nav.title ? `${r.state.nav.title} · CoBrowse` : 'CoBrowse'; }, [r.state?.nav.title]);

  if (r.status === 'ended' || r.status === 'error') {
    return (
      <Page narrow>
        <h1 className="text-2xl font-medium tracking-tight">{r.status === 'ended' ? 'Session ended' : 'Could not stay connected'}</h1>
        <p className="mt-2 text-[14px] text-muted">{r.message ?? 'This session is no longer available.'}</p>
        <div className="mt-6 flex gap-2">
          <Link to="/" className="btn-primary" onClick={() => clearHostCreds(roomRef)}>Back to home</Link>
          {r.status === 'error' && <button className="btn-secondary" onClick={() => window.location.reload()}>Try again</button>}
        </div>
      </Page>
    );
  }

  const nav = r.state?.nav ?? { url: '', title: '', canGoBack: false, canGoForward: false, loading: false };
  const size = r.state?.viewport ?? { width: 1280, height: 720 };
  const live = r.status === 'connected';
  const st = STATUS_LABEL[r.status];
  const count = r.state?.participantCount ?? 0;

  async function go(url: string): Promise<string | null> {
    const a = await r.request('nav:goto', { url });
    return a.ok ? null : (a.message ?? 'Could not open that address.');
  }
  async function end() {
    if (!window.confirm('End the session for everyone? The shared browser will be closed.')) return;
    await r.request('room:end');
    clearHostCreds(roomRef);
    navigate('/');
  }

  return (
    <div className="flex h-full flex-col bg-night text-white">
      <header className="flex h-12 shrink-0 items-center justify-between border-b border-white/10 px-4">
        <div className="flex items-center gap-5">
          <Logo />
          <span className="hidden items-center gap-2 font-mono text-[11px] uppercase tracking-wider text-white/60 sm:inline-flex" role="status">
            <span className={`h-1.5 w-1.5 rounded-full ${st.dot}`} aria-hidden /> {st.text}
          </span>
        </div>
        <div className="flex items-center gap-2">
          <span className="mr-2 hidden font-mono text-[11px] uppercase tracking-wider text-white/60 md:inline">{count} {count === 1 ? 'person' : 'people'}</span>
          {isHost && <CopyButton text={inviteUrl} label="Copy invitation" className="btn-dark h-8" />}
          {isHost
            ? <button className="btn-dark-danger h-8" onClick={end}>End session</button>
            : <Link to="/" className="btn-dark h-8">Leave</Link>}
        </div>
      </header>

      <Toolbar
        nav={nav} isHost={isHost} disabled={!live}
        onBack={() => void r.request('nav:back')} onForward={() => void r.request('nav:forward')} onReload={() => void r.request('nav:reload')}
        onGo={go}
      />

      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-auto bg-night3 p-4 lg:flex-row">
        <div className="flex min-w-0 flex-1 items-start justify-center">
          <BrowserViewport
            canvasRef={r.canvasRef} interactive={isHost && live} send={r.send} size={size} status={r.status}
            loading={nav.loading} hostAway={r.state?.status === 'host-away'} hasFrame={r.hasFrame} isHost={isHost} hasUrl={!!nav.url}
          />
        </div>

        <aside className="w-full shrink-0 space-y-4 lg:w-72">
          <section className="rounded-lg border border-white/10 bg-night2 p-4" aria-labelledby="people">
            <h2 id="people" className="font-mono text-[11px] uppercase tracking-wider text-white/60">People · {count}</h2>
            <p className="mb-2 mt-1 text-[13px] text-white/50">{r.state?.hostName ? `Hosted by ${r.state.hostName}` : 'Waiting for the host'}</p>
            <Participants list={r.state?.participants ?? []} youId={r.youId} />
          </section>

          {isHost && (
            <section className="rounded-lg border border-white/10 bg-night2 p-4" aria-labelledby="invite">
              <h2 id="invite" className="mb-3 font-mono text-[11px] uppercase tracking-wider text-white/60">Invite</h2>
              <p className="mb-1.5 text-[11px] uppercase tracking-wider text-white/45">Room code</p>
              <div className="mb-4 flex items-center justify-between gap-2">
                <code className="font-mono text-[20px] tracking-[0.12em] text-white">{code ?? '—'}</code>
                {code && <CopyButton text={code} label="Copy" className="btn-dark h-8 px-2.5" />}
              </div>
              <p className="mb-1.5 text-[11px] uppercase tracking-wider text-white/45">Link</p>
              <input readOnly className="field-dark text-[12px]" value={inviteUrl} onFocus={(e) => e.currentTarget.select()} aria-label="Invitation link" />
              <p className="mt-3 text-[12px] leading-relaxed text-white/45">Anyone with the link or code can watch. Only you can control the browser.</p>
            </section>
          )}

          {isHost && <p className="px-1 text-[12px] text-white/40">Click inside the browser to give it keyboard focus, then type as usual.</p>}
        </aside>
      </div>
    </div>
  );
}