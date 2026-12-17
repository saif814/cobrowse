export interface RectLike {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * Maps a pointer position to 0..1 within the viewport element. The server scales to the real Chromium viewport,
 * so the host's window size, browser zoom, and layout never affect where a click lands.
 */
export function normalizePoint(clientX: number, clientY: number, rect: RectLike): { x: number; y: number } {
  if (rect.width <= 0 || rect.height <= 0) return { x: 0, y: 0 };
  const clamp = (v: number) => Math.min(1, Math.max(0, v));
  return { x: clamp((clientX - rect.left) / rect.width), y: clamp((clientY - rect.top) / rect.height) };
}

/** alt=1 ctrl=2 meta=4 shift=8 (matches CDP's modifier bitmask). */
export function modifierMask(e: { altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }): number {
  return (e.altKey ? 1 : 0) | (e.ctrlKey ? 2 : 0) | (e.metaKey ? 4 : 0) | (e.shiftKey ? 8 : 0);
}

/** Converts a DOM wheel event delta to pixels (lines ~16px, pages = viewport height). */
export function wheelToPixels(delta: number, deltaMode: number, pageHeight: number): number {
  return deltaMode === 1 ? delta * 16 : deltaMode === 2 ? delta * pageHeight : delta;
}

export const DOM_BUTTONS: Record<number, 'left' | 'middle' | 'right' | undefined> = { 0: 'left', 1: 'middle', 2: 'right' };
