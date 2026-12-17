import { Eye, Loader2, WifiOff } from 'lucide-react';
import { useCallback, useEffect, useRef, type RefObject } from 'react';
import { DOM_BUTTONS, modifierMask, normalizePoint, wheelToPixels } from '../lib/coords';
import { toKeyPayload } from '../lib/keys';
import type { ConnStatus } from '../hooks/useRoom';

interface Props {
  canvasRef: RefObject<HTMLCanvasElement | null>;
  interactive: boolean; // true only for the host; the server enforces it independently
  send: (event: string, payload: unknown) => void;
  size: { width: number; height: number };
  status: ConnStatus;
  loading: boolean;
  hostAway: boolean;
  hasFrame: boolean;
  isHost: boolean;
  hasUrl: boolean;
}

const MOVE_INTERVAL_MS = 33; // ~30 Hz; the server also rate-limits
const WHEEL_INTERVAL_MS = 16;

export default function BrowserViewport(p: Props) {
  const box = useRef<HTMLDivElement>(null);
  const pressed = useRef(new Set<string>());
  const lastMove = useRef(0);
  const click = useRef({ t: 0, x: 0, y: 0, n: 0 });
  const wheel = useRef({ dx: 0, dy: 0, timer: 0 as unknown as ReturnType<typeof setTimeout> | 0, x: 0.5, y: 0.5, mods: 0 });
  const { interactive, send } = p;

  const point = useCallback((cx: number, cy: number) => normalizePoint(cx, cy, box.current!.getBoundingClientRect()), []);

  // React registers wheel listeners as passive, so preventDefault only works on a native non-passive listener.
  useEffect(() => {
    const el = box.current;
    if (!el || !interactive) return;
    const flush = () => {
      const w = wheel.current;
      w.timer = 0;
      if (w.dx || w.dy) send('input:mouse', { type: 'wheel', x: w.x, y: w.y, deltaX: w.dx, deltaY: w.dy, modifiers: w.mods });
      w.dx = w.dy = 0;
    };
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const w = wheel.current;
      const pt = point(e.clientX, e.clientY);
      const h = el.getBoundingClientRect().height;
      w.x = pt.x; w.y = pt.y; w.mods = modifierMask(e);
      w.dx = Math.max(-20000, Math.min(20000, w.dx + wheelToPixels(e.deltaX, e.deltaMode, h)));
      w.dy = Math.max(-20000, Math.min(20000, w.dy + wheelToPixels(e.deltaY, e.deltaMode, h)));
      if (!w.timer) w.timer = setTimeout(flush, WHEEL_INTERVAL_MS);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      el.removeEventListener('wheel', onWheel);
      if (wheel.current.timer) clearTimeout(wheel.current.timer);
      wheel.current.timer = 0;
    };
  }, [interactive, send, point]);

  const releaseKeys = useCallback(() => {
    for (const key of pressed.current) send('input:key', { type: 'up', key, modifiers: 0 });
    pressed.current.clear();
  }, [send]);

  useEffect(() => releaseKeys, [releaseKeys]);

  const handlers = !interactive ? {} : {
    onPointerDown: (e: React.PointerEvent) => {
      const button = DOM_BUTTONS[e.button];
      if (!button) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      (e.currentTarget as HTMLElement).focus();
      const pt = point(e.clientX, e.clientY);
      const c = click.current;
      const now = performance.now();
      c.n = now - c.t < 450 && Math.hypot(e.clientX - c.x, e.clientY - c.y) < 6 ? Math.min(3, c.n + 1) : 1;
      c.t = now; c.x = e.clientX; c.y = e.clientY;
      send('input:mouse', { type: 'down', ...pt, button, buttons: e.buttons, clickCount: c.n, modifiers: modifierMask(e) });
    },
    onPointerMove: (e: React.PointerEvent) => {
      const now = performance.now();
      if (now - lastMove.current < MOVE_INTERVAL_MS) return;
      lastMove.current = now;
      send('input:mouse', { type: 'move', ...point(e.clientX, e.clientY), buttons: e.buttons, modifiers: modifierMask(e) });
    },
    onPointerUp: (e: React.PointerEvent) => {
      const button = DOM_BUTTONS[e.button];
      if (!button) return;
      if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
      send('input:mouse', { type: 'up', ...point(e.clientX, e.clientY), button, buttons: e.buttons, clickCount: click.current.n, modifiers: modifierMask(e) });
    },
    onContextMenu: (e: React.MouseEvent) => e.preventDefault(),
    onKeyDown: (e: React.KeyboardEvent) => {
      const k = toKeyPayload(e, 'down');
      if (!k) return;
      e.preventDefault();
      pressed.current.add(k.key);
      send('input:key', k);
    },
    onKeyUp: (e: React.KeyboardEvent) => {
      const k = toKeyPayload(e, 'up');
      if (!k) return;
      e.preventDefault();
      pressed.current.delete(k.key);
      send('input:key', k);
    },
    onBlur: releaseKeys, // never leave a modifier stuck down in the remote browser
  };

  const reconnecting = p.status === 'reconnecting' || p.status === 'connecting';

  return (
    <div
      ref={box}
      {...handlers}
      tabIndex={interactive ? 0 : -1}
      role="application"
      aria-label={interactive ? 'Shared browser. You are the host: clicks and typing go to the remote browser.' : 'Shared browser, view only'}
      className={`relative w-full overflow-hidden rounded-lg border border-line bg-white shadow-card touch-none select-none ${interactive ? 'cursor-default focus:ring-2 focus:ring-accent/40' : ''}`}
      style={{ aspectRatio: `${p.size.width} / ${p.size.height}`, width: `min(100%, calc((100vh - 8.5rem) * ${p.size.width / p.size.height}))` }}
    >
      <canvas ref={p.canvasRef as React.RefObject<HTMLCanvasElement>} width={p.size.width} height={p.size.height} className="block h-full w-full" />

      {p.loading && <div className="absolute inset-x-0 top-0 h-0.5 animate-pulse bg-accent" aria-hidden />}

      {!p.hasFrame && !reconnecting && (
        <div className="absolute inset-0 grid place-items-center bg-white p-6 text-center">
          <div>
            <p className="text-sm font-medium">{p.isHost ? 'Enter an address above to start' : 'Waiting for the host to open a page'}</p>
            <p className="mt-1 text-xs text-muted">{p.isHost ? 'Everyone in the room will see the page you open.' : 'The page will appear here as soon as the host opens one.'}</p>
          </div>
        </div>
      )}

      {!p.isHost && p.hasFrame && (
        <span className="pointer-events-none absolute bottom-2 left-2 inline-flex items-center gap-1.5 rounded bg-ink/80 px-2 py-1 text-xs text-white">
          <Eye size={12} aria-hidden /> View only
        </span>
      )}

      {p.hostAway && !reconnecting && (
        <div className="absolute inset-x-0 top-0 flex items-center gap-2 border-b border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900" role="status">
          <Loader2 size={14} className="animate-spin" aria-hidden /> The host has disconnected. Waiting for them to return…
        </div>
      )}

      {reconnecting && (
        <div className="absolute inset-0 grid place-items-center bg-white/80 text-center" role="status">
          <div className="flex items-center gap-2 text-sm text-muted">
            {p.status === 'connecting' ? <Loader2 size={16} className="animate-spin" /> : <WifiOff size={16} />}
            {p.status === 'connecting' ? 'Connecting…' : 'Connection lost. Reconnecting…'}
          </div>
        </div>
      )}
    </div>
  );
}
