import { modifierMask } from './coords';

const NAMED = new Set([
  'Enter', 'Tab', 'Backspace', 'Escape', 'Delete', 'Insert', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown',
  'Home', 'End', 'PageUp', 'PageDown', 'Shift', 'Control', 'Alt', 'Meta', 'CapsLock',
  ...Array.from({ length: 12 }, (_, i) => `F${i + 1}`),
]);

export interface KeyPayload {
  type: 'down' | 'up';
  key: string;
  modifiers: number;
}

/** Returns null for keys the server would refuse anyway (IME composition, F13+, dead keys, ...). */
export function toKeyPayload(
  e: { key: string; altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; isComposing?: boolean },
  type: 'down' | 'up',
): KeyPayload | null {
  if (e.isComposing) return null;
  const cps = [...e.key];
  const supported = NAMED.has(e.key) || (cps.length === 1 && cps[0]!.codePointAt(0)! >= 32 && cps[0]!.codePointAt(0)! !== 127);
  return supported ? { type, key: e.key, modifiers: modifierMask(e) } : null;
}
