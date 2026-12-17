import { describe, expect, it } from 'vitest';
import { CODE_ALPHABET, generateHostToken, generateRoomCode, generateRoomId, hashToken, normalizeCode, verifyToken } from '../src/security/tokens.js';

describe('tokens', () => {
  it('generates unique, unguessable-length room ids', () => {
    const ids = new Set(Array.from({ length: 5000 }, generateRoomId));
    expect(ids.size).toBe(5000);
    for (const id of ids) expect(id).toMatch(/^[A-Za-z0-9_-]{22}$/); // 128 bits, base64url
  });
  it('generates codes from the unambiguous alphabet, formatted XXXX-XXXX', () => {
    for (let i = 0; i < 500; i++) {
      const c = generateRoomCode();
      expect(c).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
      for (const ch of c.replace('-', '')) expect(CODE_ALPHABET.includes(ch)).toBe(true);
    }
  });
  it('normalises codes and rejects malformed ones', () => {
    expect(normalizeCode('abcd-efgh')).toBe('ABCDEFGH');
    expect(normalizeCode(' abcd efgh ')).toBe('ABCDEFGH');
    expect(normalizeCode('ABCD-EFG')).toBeNull();
    expect(normalizeCode('ABCD-EFG0')).toBeNull(); // 0 is not in the alphabet
    expect(normalizeCode('')).toBeNull();
    expect(normalizeCode('../../etc/passwd')).toBeNull();
  });
  it('verifies host tokens against the stored hash only', () => {
    const t = generateHostToken();
    const h = hashToken(t);
    expect(h.equals(Buffer.from(t))).toBe(false); // stored value is a hash, not the token
    expect(verifyToken(t, h)).toBe(true);
    expect(verifyToken(t + 'x', h)).toBe(false);
    expect(verifyToken('', h)).toBe(false);
    expect(verifyToken(generateHostToken(), h)).toBe(false);
  });
});
