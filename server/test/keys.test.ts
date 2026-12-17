import { describe, expect, it } from 'vitest';
import { classifyKey } from '../src/browser/keys.js';

describe('classifyKey', () => {
  it('accepts named keys and single printable characters', () => {
    for (const k of ['Enter', 'Tab', 'Backspace', 'Escape', 'ArrowLeft', 'Shift', 'Control', 'Meta', 'F12']) expect(classifyKey(k)).toBe('named');
    for (const k of ['a', 'Z', '7', ' ', 'é', '€', '日', '😀']) expect(classifyKey(k)).toBe('char');
  });
  it('rejects everything else', () => {
    for (const k of ['', 'F13', 'NotAKey', 'ab', '\n', '\u0000', '\u007f', 'Dead', '<script>', 'Enter ']) expect(classifyKey(k)).toBeNull();
  });
});
