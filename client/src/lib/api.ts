export interface CreatedRoom {
  roomId: string;
  code: string;
  hostToken: string;
}
export interface Lookup {
  found: boolean;
  ended?: boolean;
  roomId?: string;
  hostName?: string | null;
  participantCount?: number;
}

const base = (import.meta.env.VITE_SERVER_URL as string | undefined) ?? '';

export async function createRoom(): Promise<CreatedRoom> {
  const r = await fetch(`${base}/api/rooms`, { method: 'POST' });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((body as { message?: string }).message ?? 'Could not create the room.');
  return body as CreatedRoom;
}

export async function lookupRoom(ref: string): Promise<Lookup> {
  const r = await fetch(`${base}/api/rooms/lookup?room=${encodeURIComponent(ref)}`);
  if (r.status === 429) throw new Error('Too many attempts. Wait a moment and try again.');
  return (await r.json().catch(() => ({ found: false }))) as Lookup;
}
