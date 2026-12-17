import { ArrowLeft, ArrowRight, Lock, RotateCw } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { NavState } from '../lib/types';

interface Props {
  nav: NavState;
  isHost: boolean;
  disabled: boolean;
  onBack: () => void;
  onForward: () => void;
  onReload: () => void;
  onGo: (url: string) => Promise<string | null>; // resolves to an error message or null
}

export default function Toolbar({ nav, isHost, disabled, onBack, onForward, onReload, onGo }: Props) {
  const [draft, setDraft] = useState('');
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // Show the live URL unless the host is typing; never clobber what they are typing.
  useEffect(() => {
    if (!editing) setDraft(nav.url);
  }, [nav.url, editing]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!isHost || !draft.trim()) return;
    setError(await onGo(draft.trim()));
    setEditing(false);
    inputRef.current?.blur();
  }

  const ctl = isHost && !disabled;
  return (
    <div className="border-b border-white/10 bg-night2 px-3 py-2">
      <div className="flex items-center gap-1">
        <button type="button" className="btn-icon-dark" onClick={onBack} disabled={!ctl || !nav.canGoBack} aria-label="Back" title="Back"><ArrowLeft size={17} /></button>
        <button type="button" className="btn-icon-dark" onClick={onForward} disabled={!ctl || !nav.canGoForward} aria-label="Forward" title="Forward"><ArrowRight size={17} /></button>
        <button type="button" className="btn-icon-dark" onClick={onReload} disabled={!ctl} aria-label="Reload" title="Reload"><RotateCw size={16} className={nav.loading ? 'animate-spin' : ''} /></button>
        <form onSubmit={submit} className="ml-1 flex-1">
          <label htmlFor="address" className="sr-only">Address</label>
          <div className="relative">
            {!isHost && <Lock size={13} className="absolute left-3 top-1/2 -translate-y-1/2 text-white/45" aria-hidden />}
            <input
              id="address" ref={inputRef} className={`field-dark ${!isHost ? 'pl-8' : ''}`} value={draft} spellCheck={false}
              placeholder={isHost ? 'Enter a web address' : 'Only the host can change the address'}
              readOnly={!isHost} disabled={disabled}
              onFocus={(e) => { setEditing(true); if (isHost) e.currentTarget.select(); }}
              onBlur={() => setEditing(false)}
              onChange={(e) => setDraft(e.target.value)}
              aria-invalid={!!error}
            />
          </div>
        </form>
      </div>
      {error && <p role="alert" className="mt-1.5 pl-1 text-xs text-red-300">{error}</p>}
    </div>
  );
}