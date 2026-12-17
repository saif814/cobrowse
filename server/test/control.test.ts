import { describe, expect, it } from 'vitest';
import { silentLogger } from '../src/logger.js';
import { NavigationBlockedError, type NetPolicy, type Resolver } from '../src/security/netguard.js';
import { RateLimiter } from '../src/security/rateLimiter.js';
import { ControlService, CONTROL_LIMITS } from '../src/rooms/ControlService.js';
import { RoomError } from '../src/rooms/RoomManager.js';
import { makeManager } from './helpers.js';

const policy: NetPolicy = { allowedAddresses: [], allowedPorts: [80, 443] };
const resolver: Resolver = async (h) => (h === 'example.com' ? [{ address: '93.184.216.34', family: 4 }] : [{ address: '10.0.0.5', family: 4 }]);

async function setup() {
  const ctx = makeManager({ maxParticipantsPerRoom: 10 });
  const r = await ctx.manager.createRoom();
  ctx.manager.joinHost(r.roomId, 'host', r.hostToken, 'Host');
  ctx.manager.joinGuest(r.roomId, 'g1', 'G1');
  ctx.manager.joinGuest(r.roomId, 'g2', 'G2');
  const limiter = new RateLimiter();
  const control = new ControlService(ctx.manager, { policy, resolver, limiter, logger: silentLogger });
  return { ...ctx, control, limiter, session: ctx.sessions[0]!, room: r };
}
const mouseMove = { kind: 'mouse', ev: { type: 'move', x: 0.5, y: 0.5 } } as const;

describe('ControlService authorization', () => {
  it('lets the host drive the browser', async () => {
    const { control, session } = await setup();
    await control.handle('host', mouseMove);
    await control.handle('host', { kind: 'key', ev: { type: 'down', key: 'a' } });
    await control.handle('host', { kind: 'back' });
    await control.handle('host', { kind: 'forward' });
    await control.handle('host', { kind: 'reload' });
    await control.handle('host', { kind: 'goto', url: 'example.com' });
    expect(session.calls).toEqual(['mouse:move', 'key:a', 'back', 'forward', 'reload', 'goto:https://example.com/']);
  });
  it('REJECTS every control action from guests, and the browser is never touched', async () => {
    const { control, session } = await setup();
    const actions = [
      mouseMove,
      { kind: 'mouse', ev: { type: 'down', x: 0.1, y: 0.1, button: 'left' } },
      { kind: 'key', ev: { type: 'down', key: 'a' } },
      { kind: 'goto', url: 'https://example.com' },
      { kind: 'back' }, { kind: 'forward' }, { kind: 'reload' },
    ] as const;
    for (const a of actions) {
      for (const sock of ['g1', 'g2', 'unknown-socket']) {
        await expect(control.handle(sock, a)).rejects.toThrow(RoomError);
      }
    }
    expect(session.calls).toHaveLength(0);
  });
  it('a displaced host (old tab) loses control immediately; the new tab gains it', async () => {
    const { control, manager, session, room } = await setup();
    manager.joinHost(room.roomId, 'host-tab2', room.hostToken, 'Host');
    await expect(control.handle('host', { kind: 'reload' })).rejects.toThrow(RoomError);
    expect(session.calls).toHaveLength(0);
    await control.handle('host-tab2', { kind: 'reload' });
    expect(session.calls).toEqual(['reload']);
  });
  it('a host who disconnected cannot keep controlling the browser', async () => {
    const { control, manager, session } = await setup();
    manager.leave('host');
    await expect(control.handle('host', { kind: 'reload' })).rejects.toThrow(RoomError);
    expect(session.calls).toHaveLength(0);
  });
  it('no control after the room has ended', async () => {
    const { control, manager, session } = await setup();
    const room = manager.roomOfSocket('host')!;
    await manager.endRoom(room.id, 'host-ended');
    await expect(control.handle('host', { kind: 'reload' })).rejects.toThrow(RoomError);
    expect(session.calls).toHaveLength(0);
  });
});

describe('ControlService navigation policy', () => {
  it('rejects unsupported schemes without calling the browser', async () => {
    const { control, session, limiter } = await setup();
    for (const url of ['javascript:alert(1)', 'file:///etc/passwd', 'data:text/html,x', 'chrome://settings', 'about:blank', 'ftp://example.com']) {
      limiter.forget('host');
      await expect(control.handle('host', { kind: 'goto', url })).rejects.toThrow(NavigationBlockedError);
    }
    expect(session.calls).toHaveLength(0);
  });
  it('rejects localhost, private IPs, metadata endpoints and names that resolve inward', async () => {
    const { control, session, limiter } = await setup();
    const urls = ['http://localhost/', 'http://127.0.0.1/', 'http://10.0.0.1/', 'http://192.168.1.1/', 'http://169.254.169.254/latest/meta-data/',
      'http://[::1]/', 'http://internal.corp/', 'http://example.com:22/'];
    for (const [i, url] of urls.entries()) {
      limiter.forget('host'); // isolate the policy check from the navigation rate limit
      await expect(control.handle('host', { kind: 'goto', url })).rejects.toThrow(NavigationBlockedError);
      void i;
    }
    expect(session.calls).toHaveLength(0);
  });
});

describe('ControlService rate limiting', () => {
  it('silently drops excess mouse-move events', async () => {
    const { control } = await setup();
    const results: string[] = [];
    for (let i = 0; i < CONTROL_LIMITS.move!.capacity + 20; i++) results.push(await control.handle('host', mouseMove));
    expect(results.filter((r) => r === 'dropped').length).toBeGreaterThan(0);
    expect(results[0]).toBe('ok');
  });
  it('rejects bursts of navigation commands with rate_limited', async () => {
    const { control } = await setup();
    let limited = 0;
    for (let i = 0; i < 20; i++) {
      try { await control.handle('host', { kind: 'reload' }); } catch (e) { if ((e as RoomError).code === 'rate_limited') limited++; }
    }
    expect(limited).toBeGreaterThan(0);
  });
});
