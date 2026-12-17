const NAME_RE = /^[\p{L}\p{N} ._'-]+$/u;
const ID_RE = /^[A-Za-z0-9_-]{16,64}$/;
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

/** Returns an error message, or null when the name is acceptable. Mirrors the server's rules. */
export function validateDisplayName(raw: string): string | null {
  const n = raw.trim();
  if (!n) return 'Enter a display name.';
  if (n.length > 32) return 'Use 32 characters or fewer.';
  if (!NAME_RE.test(n)) return 'Use letters, numbers, spaces, and . _ - \' only.';
  return null;
}

export function normalizeCode(raw: string): string | null {
  const c = raw.toUpperCase().replace(/[\s-]/g, '');
  if (c.length !== 8) return null;
  for (const ch of c) if (!CODE_ALPHABET.includes(ch)) return null;
  return c;
}

/** Accepts an invitation URL, a bare room id, or a room code (any case, with or without the dash). */
export function parseRoomRef(input: string): { kind: 'id' | 'code'; value: string } | null {
  const t = input.trim();
  if (!t) return null;
  try {
    const u = new URL(t);
    const m = /^\/r\/([A-Za-z0-9_-]{16,64})\/?$/.exec(u.pathname);
    if (m) return { kind: 'id', value: m[1]! };
  } catch {
    /* not a URL */
  }
  const code = normalizeCode(t);
  if (code) return { kind: 'code', value: `${code.slice(0, 4)}-${code.slice(4)}` };
  if (ID_RE.test(t)) return { kind: 'id', value: t };
  return null;
}
