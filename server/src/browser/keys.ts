const FN = Array.from({ length: 12 }, (_, i) => `F${i + 1}`);
export const NAMED_KEYS = new Set([
  'Enter', 'Tab', 'Backspace', 'Escape', 'Delete', 'Insert',
  'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown',
  'Home', 'End', 'PageUp', 'PageDown',
  'Shift', 'Control', 'Alt', 'Meta', 'CapsLock',
  ...FN,
]);

/** 'named' = special key from the allow-list, 'char' = exactly one printable code point, null = rejected. */
export function classifyKey(key: string): 'named' | 'char' | null {
  if (NAMED_KEYS.has(key)) return 'named';
  const cps = [...key];
  if (cps.length !== 1) return null;
  const cp = cps[0]!.codePointAt(0)!;
  if (cp < 32 || cp === 127 || (cp >= 0x80 && cp < 0xa0)) return null;
  return 'char';
}
export const isAllowedKey = (key: string): boolean => classifyKey(key) !== null;
