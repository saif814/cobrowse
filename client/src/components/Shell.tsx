import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import Logo from './Logo';

export function Header() {
  return (
    <header className="border-b border-line">
      <div className="mx-auto flex h-14 max-w-5xl items-center justify-between px-6">
        <div className="text-ink"><Logo /></div>
        <nav className="flex items-center gap-5 text-[13px]">
          <a href="/#how-it-works" className="text-muted hover:text-ink">How it works</a>
          <Link to="/join" className="text-muted hover:text-ink">Join</Link>
          <Link to="/create" className="btn-primary h-8 px-3.5">Create room</Link>
        </nav>
      </div>
    </header>
  );
}

export function Footer() {
  return (
    <footer className="border-t border-line">
      <div className="mx-auto flex max-w-5xl flex-col gap-1 px-6 py-6 font-mono text-[11px] text-muted sm:flex-row sm:justify-between">
        <p>CoBrowse. Portfolio project.</p>
        <p>Sessions live in memory and are deleted when they end.</p>
      </div>
    </footer>
  );
}

export function Page({ children, narrow = false }: { children: ReactNode; narrow?: boolean }) {
  return (
    <div className="flex min-h-full flex-col">
      <Header />
      <main className={`mx-auto w-full flex-1 px-6 py-14 ${narrow ? 'max-w-md' : 'max-w-5xl'}`}>{children}</main>
      <Footer />
    </div>
  );
}