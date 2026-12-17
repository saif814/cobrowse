import { Link } from 'react-router-dom';
import { Page } from '../components/Shell';

const STEPS = [
  ['01', 'Open a room', 'One click starts a private browser on the server. You get an invitation link and a short code.'],
  ['02', 'Invite people', 'Anyone with the link or code joins as a guest. No accounts and nothing to install.'],
  ['03', 'Browse together', 'You click, scroll and type. Guests see every change as it happens and cannot take over.'],
];

function Specimen() {
  return (
    <div className="overflow-hidden rounded-lg border border-ink bg-night" aria-hidden>
      <div className="flex h-9 items-center justify-between border-b border-white/10 px-4 font-mono text-[11px] text-white/55">
        <span className="flex items-center gap-2"><span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />LIVE</span>
        <span>3 PEOPLE</span>
      </div>
      <div className="flex items-center gap-2 border-b border-white/10 bg-night2 px-3 py-2">
        <span className="px-1 font-mono text-[13px] text-white/50">←  →  ↻</span>
        <div className="flex-1 rounded border border-white/10 bg-night px-3 py-1.5 font-mono text-[12px] text-white/70">
          https://docs.example.org/guide/getting-started
        </div>
      </div>
      <div className="relative bg-white px-10 py-9">
        <div className="mb-5 h-3.5 w-2/5 bg-ink/85" />
        <div className="space-y-2.5">
          <div className="h-2 w-full bg-sunken" /><div className="h-2 w-11/12 bg-sunken" />
          <div className="h-2 w-5/6 bg-sunken" /><div className="h-2 w-2/3 bg-sunken" />
        </div>
        <div className="mt-6 h-16 border border-line bg-canvas" />
        <svg className="absolute right-24 top-20" width="22" height="22" viewBox="0 0 24 24" fill="#0b6e4f" stroke="#fff" strokeWidth="1.5">
          <path d="M4 3l16 7-7 2.5L10 20z" />
        </svg>
      </div>
    </div>
  );
}

export default function Home() {
  return (
    <Page>
      <section className="pb-16 pt-6">
        <h1 className="max-w-2xl text-[44px] font-medium leading-[1.08] tracking-[-0.02em]">
          Browse together, from one window.
        </h1>
        <p className="mt-5 max-w-xl text-[17px] leading-relaxed text-muted">
          CoBrowse runs a real browser on a server. The host drives it, and everyone else watches the same page,
          scroll and clicks live.
        </p>
        <div className="mt-8 flex flex-wrap gap-3">
          <Link to="/create" className="btn-primary h-10 px-5">Create a room</Link>
          <Link to="/join" className="btn-secondary h-10 px-5">Join a room</Link>
        </div>
      </section>

      <Specimen />

      <section id="how-it-works" className="mt-20 scroll-mt-8">
        <h2 className="mb-6 font-mono text-[11px] uppercase tracking-wider text-muted">How it works</h2>
        <ol>
          {STEPS.map(([n, title, text]) => (
            <li key={n} className="grid grid-cols-[3rem_1fr] gap-x-6 gap-y-1 border-t border-line py-5 md:grid-cols-[3rem_14rem_1fr]">
              <span className="font-mono text-[13px] text-muted">{n}</span>
              <h3 className="text-[15px] font-medium">{title}</h3>
              <p className="col-start-2 text-[15px] leading-relaxed text-muted md:col-start-3">{text}</p>
            </li>
          ))}
          <li className="grid grid-cols-[3rem_1fr] gap-x-6 border-t border-line py-5 md:grid-cols-[3rem_14rem_1fr]">
            <span className="font-mono text-[13px] text-muted">→</span>
            <h3 className="text-[15px] font-medium">Good to know</h3>
            <p className="col-start-2 text-[15px] leading-relaxed text-muted md:col-start-3">
              The shared browser runs on our server, not in your own Chrome. Each room is isolated and cannot reach private networks.
            </p>
          </li>
        </ol>
      </section>
    </Page>
  );
}