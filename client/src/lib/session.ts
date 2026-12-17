// sessionStorage is per-tab: the host token never reaches another tab, a URL, or the server logs of a guest.
export interface HostCreds {
  token: string;
  code: string;
  name: string;
}
const hostKey = (roomId: string) => `cobrowse:host:${roomId}`;

export function saveHostCreds(roomId: string, c: HostCreds): void {
  try { sessionStorage.setItem(hostKey(roomId), JSON.stringify(c)); } catch { /* storage unavailable */ }
}
export function loadHostCreds(roomId: string): HostCreds | null {
  try {
    const raw = sessionStorage.getItem(hostKey(roomId));
    const v = raw ? (JSON.parse(raw) as HostCreds) : null;
    return v && typeof v.token === 'string' ? v : null;
  } catch { return null; }
}
export function clearHostCreds(roomId: string): void {
  try { sessionStorage.removeItem(hostKey(roomId)); } catch { /* ignore */ }
}
export const loadName = (): string => { try { return sessionStorage.getItem('cobrowse:name') ?? ''; } catch { return ''; } };
export const saveName = (n: string): void => { try { sessionStorage.setItem('cobrowse:name', n); } catch { /* ignore */ } };

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  }
}
