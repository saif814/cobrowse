import { describe, expect, it } from 'vitest';
import { modifierMask, normalizePoint, wheelToPixels } from './coords';
import { toKeyPayload } from './keys';
import { normalizeCode, parseRoomRef, validateDisplayName } from './validate';

describe('normalizePoint', () => {
  const rect = { left: 100, top: 50, width: 800, height: 450 };
  it('maps corners and centre to 0..1', () => {
    expect(normalizePoint(100, 50, rect)).toEqual({ x: 0, y: 0 });
    expect(normalizePoint(900, 500, rect)).toEqual({ x: 1, y: 1 });
    expect(normalizePoint(500, 275, rect)).toEqual({ x: 0.5, y: 0.5 });
  });
  it('is independent of element size: the same relative spot gives the same result after a resize', () => {
    const small = { left: 0, top: 0, width: 320, height: 180 };
    const large = { left: 40, top: 10, width: 1600, height: 900 };
    expect(normalizePoint(80, 45, small)).toEqual(normalizePoint(40 + 400, 10 + 225, large));
  });
  it('clamps pointer positions outside the element (captured drags) and tolerates zero size', () => {
    expect(normalizePoint(-50, 9999, rect)).toEqual({ x: 0, y: 1 });
    expect(normalizePoint(10, 10, { left: 0, top: 0, width: 0, height: 0 })).toEqual({ x: 0, y: 0 });
  });
});

describe('input helpers', () => {
  it('builds the modifier bitmask', () => {
    expect(modifierMask({ altKey: false, ctrlKey: false, metaKey: false, shiftKey: false })).toBe(0);
    expect(modifierMask({ altKey: true, ctrlKey: true, metaKey: true, shiftKey: true })).toBe(15);
    expect(modifierMask({ altKey: false, ctrlKey: true, metaKey: false, shiftKey: true })).toBe(10);
  });
  it('converts wheel units to pixels', () => {
    expect(wheelToPixels(100, 0, 700)).toBe(100);
    expect(wheelToPixels(3, 1, 700)).toBe(48);
    expect(wheelToPixels(1, 2, 700)).toBe(700);
  });
  it('maps keyboard events and drops unsupported ones', () => {
    const base = { altKey: false, ctrlKey: false, metaKey: false, shiftKey: false };
    expect(toKeyPayload({ ...base, key: 'Enter' }, 'down')).toEqual({ type: 'down', key: 'Enter', modifiers: 0 });
    expect(toKeyPayload({ ...base, key: 'a', ctrlKey: true }, 'down')).toEqual({ type: 'down', key: 'a', modifiers: 2 });
    expect(toKeyPayload({ ...base, key: ' ' }, 'up')).toEqual({ type: 'up', key: ' ', modifiers: 0 });
    expect(toKeyPayload({ ...base, key: 'é' }, 'down')?.key).toBe('é');
    expect(toKeyPayload({ ...base, key: 'Dead' }, 'down')).toBeNull();
    expect(toKeyPayload({ ...base, key: 'F13' }, 'down')).toBeNull();
    expect(toKeyPayload({ ...base, key: 'a', isComposing: true }, 'down')).toBeNull();
  });
});

describe('validation', () => {
  it('validates display names like the server does', () => {
    expect(validateDisplayName('Ann')).toBeNull();
    expect(validateDisplayName("Zoë O'Neil-2")).toBeNull();
    expect(validateDisplayName('')).not.toBeNull();
    expect(validateDisplayName('   ')).not.toBeNull();
    expect(validateDisplayName('a'.repeat(33))).not.toBeNull();
    expect(validateDisplayName('<b>x</b>')).not.toBeNull();
  });
  it('normalises room codes', () => {
    expect(normalizeCode('abcd-efgh')).toBe('ABCDEFGH');
    expect(normalizeCode('abcd efg')).toBeNull();
    expect(normalizeCode('ABCD-EFG0')).toBeNull();
  });
  it('parses invitation URLs, ids, and codes; rejects junk', () => {
    const id = 'A'.repeat(22);
    expect(parseRoomRef(`https://cobrowse.example/r/${id}`)).toEqual({ kind: 'id', value: id });
    expect(parseRoomRef(`http://localhost:5173/r/${id}/`)).toEqual({ kind: 'id', value: id });
    expect(parseRoomRef(id)).toEqual({ kind: 'id', value: id });
    expect(parseRoomRef('abcdefgh')).toEqual({ kind: 'code', value: 'ABCD-EFGH' });
    expect(parseRoomRef('abcd-efgh')).toEqual({ kind: 'code', value: 'ABCD-EFGH' });
    expect(parseRoomRef('')).toBeNull();
    expect(parseRoomRef('hello world')).toBeNull();
    expect(parseRoomRef('https://evil.example/other')).toBeNull();
  });
});
