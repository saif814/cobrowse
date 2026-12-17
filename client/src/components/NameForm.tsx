import { useState, type FormEvent } from 'react';
import { validateDisplayName } from '../lib/validate';

interface Props {
  initial?: string;
  submitLabel: string;
  busy?: boolean;
  error?: string | null;
  onSubmit: (name: string) => void;
}

export default function NameForm({ initial = '', submitLabel, busy, error, onSubmit }: Props) {
  const [name, setName] = useState(initial);
  const [touched, setTouched] = useState(false);
  const problem = touched ? validateDisplayName(name) : null;

  function submit(e: FormEvent) {
    e.preventDefault();
    setTouched(true);
    if (validateDisplayName(name) === null) onSubmit(name.trim());
  }

  return (
    <form onSubmit={submit} noValidate className="space-y-4">
      <div>
        <label htmlFor="display-name" className="label">Display name</label>
        <input
          id="display-name" className="field" value={name} maxLength={40} autoComplete="nickname" autoFocus
          onChange={(e) => setName(e.target.value)} aria-invalid={!!problem} aria-describedby="name-help"
        />
        <p id="name-help" className={`mt-1.5 text-xs ${problem ? 'text-danger' : 'text-muted'}`}>
          {problem ?? 'Shown to everyone in the room.'}
        </p>
      </div>
      {error && <p role="alert" className="rounded border border-red-200 bg-red-50 px-3 py-2 text-sm text-danger">{error}</p>}
      <button type="submit" className="btn-primary w-full" disabled={busy}>{busy ? 'Please wait…' : submitLabel}</button>
    </form>
  );
}
