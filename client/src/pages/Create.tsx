import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import NameForm from '../components/NameForm';
import { Page } from '../components/Shell';
import { createRoom } from '../lib/api';
import { loadName, saveHostCreds, saveName } from '../lib/session';

export default function Create() {
  const nav = useNavigate();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function go(name: string) {
    setBusy(true);
    setError(null);
    try {
      const r = await createRoom();
      saveName(name);
      saveHostCreds(r.roomId, { token: r.hostToken, code: r.code, name }); // tab-scoped; never put in a URL
      nav(`/r/${r.roomId}`, { replace: true });
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  return (
    <Page narrow>
      <h1 className="text-xl font-semibold tracking-tight">Create a room</h1>
      <p className="mt-2 mb-6 text-sm text-muted">You will be the host. A fresh Chromium browser is started for this room and only you can control it.</p>
      <div className="rounded-lg border border-line bg-surface p-5 shadow-card">
        <NameForm initial={loadName()} submitLabel="Create room" busy={busy} error={error} onSubmit={go} />
      </div>
    </Page>
  );
}
