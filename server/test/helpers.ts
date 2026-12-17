import { EventEmitter } from 'node:events';
import type { BrowserSessionLike, Frame, KeyInput, MouseInput, NavState } from '../src/browser/types.js';
import { silentLogger } from '../src/logger.js';
import { RoomManager, type RoomLimits } from '../src/rooms/RoomManager.js';

export class FakeSession extends EventEmitter implements BrowserSessionLike {
  started = false;
  closed = false;
  calls: string[] = [];
  nav: NavState = { url: '', title: '', canGoBack: false, canGoForward: false, loading: false };
  failStart = false;
  async start() { if (this.failStart) throw new Error('boom'); this.started = true; }
  async close() { this.closed = true; }
  async goto(url: string) { this.calls.push(`goto:${url}`); }
  async back() { this.calls.push('back'); }
  async forward() { this.calls.push('forward'); }
  async reload() { this.calls.push('reload'); }
  async mouse(ev: MouseInput) { this.calls.push(`mouse:${ev.type}`); }
  async key(ev: KeyInput) { this.calls.push(`key:${ev.key}`); }
  emitFrame(f: Frame) { this.emit('frame', f); }
  override on(event: string, cb: (...a: any[]) => void): this { return super.on(event as never, cb as never); }
}

export const LIMITS: RoomLimits = {
  maxRooms: 3, maxParticipantsPerRoom: 4, roomIdleTtlMs: 60_000, roomMaxAgeMs: 600_000,
  hostGraceMs: 10_000, sweepIntervalMs: 1000, viewport: { width: 1280, height: 720 },
};

export function makeManager(over: Partial<RoomLimits> = {}) {
  const sessions: FakeSession[] = [];
  let clock = 1_000_000;
  const manager = new RoomManager({
    limits: { ...LIMITS, ...over },
    logger: silentLogger,
    now: () => clock,
    sessionFactory: () => { const s = new FakeSession(); sessions.push(s); return s; },
  });
  return { manager, sessions, advance: (ms: number) => { clock += ms; }, get now() { return clock; } };
}
