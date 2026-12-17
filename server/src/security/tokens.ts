import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';

/** 128-bit unguessable room identifier (used in the invitation URL). */
export const generateRoomId = (): string => randomBytes(16).toString('base64url');

/** 256-bit host capability. Returned once to the creator; only its SHA-256 is stored. */
export const generateHostToken = (): string => randomBytes(32).toString('base64url');

export const hashToken = (token: string): Buffer => createHash('sha256').update(token, 'utf8').digest();

/** Constant-time comparison of a presented token against a stored hash. */
export function verifyToken(presented: string, storedHash: Buffer): boolean {
  const a = hashToken(presented);
  return a.length === storedHash.length && timingSafeEqual(a, storedHash);
}

// No 0/O/1/I/L: easy to read aloud. 31^8 is roughly 2^39.6 combinations.
export const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

/** Short human-friendly join code, formatted XXXX-XXXX. */
export function generateRoomCode(): string {
  let s = '';
  for (let i = 0; i < 8; i++) s += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  return `${s.slice(0, 4)}-${s.slice(4)}`;
}

/** Uppercases and strips separators; returns null if it cannot be a code. */
export function normalizeCode(input: string): string | null {
  const c = input.toUpperCase().replace(/[\s-]/g, '');
  if (c.length !== 8) return null;
  for (const ch of c) if (!CODE_ALPHABET.includes(ch)) return null;
  return c;
}
