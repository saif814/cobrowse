import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { Page } from '../components/Shell';
import { lookupRoom } from '../lib/api';
import { parseRoomRef } from '../lib/validate';

export default function JoinCode() {
  const nav = useNavigate();
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const ref = parseRoomRef(value);
    if (!ref) return setError('Enter a room code such as K7QM-4WXP, or paste an invitation link.');
    setBusy(true);
    setError(null);
    try {
      const r = await lookupRoom(ref.value);
      if (!r.found || !r.roomId) setError(r.ended ? 'That session has ended.' : 'No room matches that code.');
      else nav(`/r/${r.roomId}`);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Page narrow>
      <h1 className="text-xl font-semibold tracking-tight">Join a room</h1>
      <p className="mt-2 mb-6 text-sm text-muted">Enter the room code from the host, or paste their invitation link.</p>
      <form onSubmit={submit} noValidate className="space-y-4 rounded-lg border border-line bg-surface p-5 shadow-card">
        <div>
          <label htmlFor="code" className="label">Room code or invitation link</label>
          <input id="code" className="field font-mono uppercase placeholder:normal-case placeholder:font-sans" value={value} autoFocus autoComplete="off" spellCheck={false}
            onChange={(e) => setValue(e.target.value)} placeholder="K7QM-4WXP" aria-invalid={!!error} />
        </div>
        {error && <p role="alert" className="rounded border border-red-200 bg-red-50 px-3 py-2 text-sm text-danger">{error}</p>}
        <button className="btn-primary w-full" disabled={busy}>{busy ? 'Looking up…' : 'Continue'}</button>
      </form>
    </Page>
  );
}
