import { describe, expect, it } from 'vitest';
import { emptySchema, gotoSchema, joinSchema, keySchema, mouseSchema } from '../src/socket/schemas.js';

const ok = (s: { safeParse: (v: unknown) => { success: boolean } }, v: unknown) => expect(s.safeParse(v).success).toBe(true);
const bad = (s: { safeParse: (v: unknown) => { success: boolean } }, v: unknown) => expect(s.safeParse(v).success).toBe(false);

describe('Socket.IO payload schemas', () => {
  it('accepts well-formed join requests', () => {
    ok(joinSchema, { room: 'ABCD-EFGH', name: 'Ann' });
    ok(joinSchema, { room: 'a'.repeat(22), name: "Zoë O'Neil-2", hostToken: 'a'.repeat(43) });
    ok(joinSchema, { room: 'abcd efgh', name: '日本語' });
  });
  it('rejects malformed join requests', () => {
    bad(joinSchema, {});
    bad(joinSchema, { room: 'x', name: 'Ann' });
    bad(joinSchema, { room: 'ABCD-EFGH', name: '' });
    bad(joinSchema, { room: 'ABCD-EFGH', name: '   ' });
    bad(joinSchema, { room: 'ABCD-EFGH', name: 'a'.repeat(33) });
    bad(joinSchema, { room: 'ABCD-EFGH', name: '<script>alert(1)</script>' });
    bad(joinSchema, { room: '../../etc/passwd', name: 'Ann' });
    bad(joinSchema, { room: 'ABCD-EFGH', name: 'Ann', hostToken: 'short' });
    bad(joinSchema, { room: 'ABCD-EFGH', name: 'Ann', role: 'host' }); // clients cannot claim a role
    bad(joinSchema, { room: 'ABCD-EFGH', name: 'Ann', isHost: true });
    bad(joinSchema, 'ABCD-EFGH');
    bad(joinSchema, null);
  });
  it('validates mouse events', () => {
    ok(mouseSchema, { type: 'move', x: 0.5, y: 0.25 });
    ok(mouseSchema, { type: 'down', x: 0, y: 1, button: 'left', buttons: 1, clickCount: 2 });
    ok(mouseSchema, { type: 'wheel', x: 0.5, y: 0.5, deltaX: 0, deltaY: -120 });
    bad(mouseSchema, { type: 'move', x: 1.5, y: 0 });
    bad(mouseSchema, { type: 'move', x: -0.1, y: 0 });
    bad(mouseSchema, { type: 'move', x: NaN, y: 0 });
    bad(mouseSchema, { type: 'move', x: Infinity, y: 0 });
    bad(mouseSchema, { type: 'move', x: '0.5', y: 0 });
    bad(mouseSchema, { type: 'down', x: 0, y: 0 }); // button required
    bad(mouseSchema, { type: 'down', x: 0, y: 0, button: 'back' });
    bad(mouseSchema, { type: 'wheel', x: 0, y: 0, deltaX: 0, deltaY: 1e9 });
    bad(mouseSchema, { type: 'teleport', x: 0, y: 0 });
    bad(mouseSchema, { type: 'move', x: 0, y: 0, extra: 1 });
  });
  it('validates key events against the allow-list', () => {
    ok(keySchema, { type: 'down', key: 'Enter' });
    ok(keySchema, { type: 'up', key: 'a', modifiers: 2 });
    ok(keySchema, { type: 'down', key: 'é' });
    bad(keySchema, { type: 'down', key: 'F13' });
    bad(keySchema, { type: 'down', key: 'a'.repeat(100) });
    bad(keySchema, { type: 'down', key: '' });
    bad(keySchema, { type: 'press', key: 'a' });
    bad(keySchema, { type: 'down', key: 'a', modifiers: 99 });
  });
  it('validates navigation and empty payloads', () => {
    ok(gotoSchema, { url: 'https://example.com' });
    bad(gotoSchema, { url: '' });
    bad(gotoSchema, { url: 'x'.repeat(2049) });
    bad(gotoSchema, { url: 5 });
    bad(gotoSchema, { url: 'https://example.com', extra: 1 });
    ok(emptySchema, undefined);
    ok(emptySchema, {});
    bad(emptySchema, { anything: 1 });
    bad(emptySchema, 'x');
  });
});
