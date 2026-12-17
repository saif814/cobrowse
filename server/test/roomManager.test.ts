import { describe, expect, it } from 'vitest';
import { RoomError } from '../src/rooms/RoomManager.js';
import { makeManager } from './helpers.js';

const code = (e: unknown) => (e as RoomError).code;
async function rejectsWith(p: Promise<unknown> | (() => unknown), c: string) {
  try { await (typeof p === 'function' ? p() : p); } catch (e) { expect(code(e)).toBe(c); return; }
  throw new Error(`expected RoomError(${c})`);
}

describe('room creation', () => {
  it('creates a room with an id, short code and host token, and starts a browser session', async () => {
    const { manager, sessions } = makeManager();
    const r = await manager.createRoom();
    expect(r.roomId).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(r.code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    expect(r.hostToken.length).toBeGreaterThan(40);
    expect(sessions).toHaveLength(1);
    expect(sessions[0]!.started).toBe(true);
    expect(manager.roomCount).toBe(1);
  });
  it('never stores the raw host token on the room, nor exposes it in snapshots', async () => {
    const { manager } = makeManager();
    const r = await manager.createRoom();
    const room = manager.resolve(r.roomId)!;
    expect(JSON.stringify(manager.snapshot(room)).includes(r.hostToken)).toBe(false);
    expect(room.hostTokenHash.toString('base64url')).not.toBe(r.hostToken);
  });
  it('produces unique room ids and codes', async () => {
    const { manager } = makeManager({ maxRooms: 50 });
    const rs = await Promise.all(Array.from({ length: 40 }, () => manager.createRoom()));
    expect(new Set(rs.map((r) => r.roomId)).size).toBe(40);
    expect(new Set(rs.map((r) => r.code)).size).toBe(40);
  });
  it('enforces the room capacity, including rooms still starting up', async () => {
    const { manager } = makeManager({ maxRooms: 2 });
    const results = await Promise.allSettled([manager.createRoom(), manager.createRoom(), manager.createRoom()]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(2);
    const rejected = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(code(rejected.reason)).toBe('capacity');
  });
  it('cleans up the session if it fails to start', async () => {
    const { manager, sessions } = makeManager();
    // Next created session will fail.
    const orig = (manager as unknown as { o: { sessionFactory: (id: string) => unknown } }).o.sessionFactory;
    (manager as unknown as { o: { sessionFactory: (id: string) => unknown } }).o.sessionFactory = (id: string) => { const s = orig(id) as { failStart: boolean }; s.failStart = true; return s; };
    await rejectsWith(manager.createRoom(), 'browser_failed');
    expect(sessions[0]!.closed).toBe(true);
    expect(manager.roomCount).toBe(0);
  });
});

describe('joining', () => {
  it('lets guests join by room id or by short code (any case / separators)', async () => {
    const { manager } = makeManager();
    const r = await manager.createRoom();
    manager.joinGuest(r.roomId, 's1', 'Ann');
    manager.joinGuest(r.code.toLowerCase(), 's2', 'Bob');
    manager.joinGuest(r.code.replace('-', ' '), 's3', 'Cy');
    expect(manager.snapshot(manager.resolve(r.roomId)!).participantCount).toBe(3);
  });
  it('rejects unknown and malformed room references', async () => {
    const { manager } = makeManager();
    await manager.createRoom();
    for (const bad of ['', 'nope', 'ABCD-EFGH', '../../x', 'A'.repeat(22), 'AAAA-AAAA'])
      await rejectsWith(() => manager.joinGuest(bad, 'sx', 'X'), 'not_found');
  });
  it('supports many guests in one room and gives them all the same room snapshot', async () => {
    const { manager } = makeManager({ maxParticipantsPerRoom: 10 });
    const r = await manager.createRoom();
    manager.joinHost(r.roomId, 'h', r.hostToken, 'Host');
    for (let i = 0; i < 5; i++) manager.joinGuest(r.roomId, `g${i}`, `Guest${i}`);
    const snap = manager.snapshot(manager.resolve(r.roomId)!);
    expect(snap.participantCount).toBe(6);
    expect(snap.participants[0]!.role).toBe('host');
    expect(snap.participants.filter((p) => p.role === 'guest')).toHaveLength(5);
  });
  it('enforces the participant limit and keeps one slot for the host', async () => {
    const { manager } = makeManager({ maxParticipantsPerRoom: 3 });
    const r = await manager.createRoom();
    manager.joinGuest(r.roomId, 'g1', 'A');
    manager.joinGuest(r.roomId, 'g2', 'B');
    await rejectsWith(() => manager.joinGuest(r.roomId, 'g3', 'C'), 'full'); // 3rd slot reserved for the host
    manager.joinHost(r.roomId, 'h', r.hostToken, 'Host');
    await rejectsWith(() => manager.joinGuest(r.roomId, 'g3', 'C'), 'full');
  });
  it('refuses a second room for the same socket', async () => {
    const { manager } = makeManager();
    const a = await manager.createRoom();
    const b = await manager.createRoom();
    manager.joinGuest(a.roomId, 's1', 'A');
    await rejectsWith(() => manager.joinGuest(b.roomId, 's1', 'A'), 'already_joined');
  });
  it('does not allow joining after the room ended, and says so', async () => {
    const { manager } = makeManager();
    const r = await manager.createRoom();
    await manager.endRoom(r.roomId, 'host-ended');
    await rejectsWith(() => manager.joinGuest(r.roomId, 's1', 'A'), 'ended');
    await rejectsWith(() => manager.joinGuest(r.code, 's1', 'A'), 'ended');
    await rejectsWith(() => manager.joinHost(r.roomId, 's2', r.hostToken, 'H'), 'ended');
  });
});

describe('host authorization (enforced server-side)', () => {
  it('accepts the real token, rejects wrong and empty tokens', async () => {
    const { manager } = makeManager();
    const r = await manager.createRoom();
    await rejectsWith(() => manager.joinHost(r.roomId, 's1', 'wrong-token-wrong-token-wrong-token', 'H'), 'forbidden');
    await rejectsWith(() => manager.joinHost(r.roomId, 's1', '', 'H'), 'forbidden');
    manager.joinHost(r.roomId, 's2', r.hostToken, 'H');
    expect(manager.isHost('s2')).toBe(true);
  });
  it('a guest can never pass requireHost, whatever it claims', async () => {
    const { manager } = makeManager();
    const r = await manager.createRoom();
    manager.joinHost(r.roomId, 'h', r.hostToken, 'Host');
    manager.joinGuest(r.roomId, 'g', 'Guest');
    expect(manager.requireHost('h').id).toBe(r.roomId);
    expect(() => manager.requireHost('g')).toThrow(RoomError);
    expect(() => manager.requireHost('stranger')).toThrow(RoomError);
  });
  it('a guest cannot use another room\'s host token', async () => {
    const { manager } = makeManager();
    const a = await manager.createRoom();
    const b = await manager.createRoom();
    await rejectsWith(() => manager.joinHost(a.roomId, 's', b.hostToken, 'H'), 'forbidden');
  });
  it('only one host: re-authenticating takes over and the old connection loses control', async () => {
    const { manager } = makeManager();
    const r = await manager.createRoom();
    manager.joinHost(r.roomId, 'tab1', r.hostToken, 'Host');
    const res = manager.joinHost(r.roomId, 'tab2', r.hostToken, 'Host');
    expect(res.replacedSocketId).toBe('tab1');
    expect(manager.isHost('tab1')).toBe(false);
    expect(manager.isHost('tab2')).toBe(true);
    expect(manager.leave('tab1')).toBeUndefined(); // late disconnect of the old tab is a no-op
    expect(manager.isHost('tab2')).toBe(true);
    expect(manager.snapshot(manager.resolve(r.roomId)!).participants.filter((p) => p.role === 'host')).toHaveLength(1);
  });
});

describe('leaving, host disconnect, expiry', () => {
  it('removes guests on leave and updates the count', async () => {
    const { manager } = makeManager();
    const r = await manager.createRoom();
    manager.joinHost(r.roomId, 'h', r.hostToken, 'Host');
    manager.joinGuest(r.roomId, 'g1', 'A');
    manager.joinGuest(r.roomId, 'g2', 'B');
    manager.leave('g1');
    expect(manager.snapshot(manager.resolve(r.roomId)!).participantCount).toBe(2);
    expect(manager.roomOfSocket('g1')).toBeUndefined();
  });
  it('emits state changes for joins and leaves', async () => {
    const { manager } = makeManager();
    const r = await manager.createRoom();
    let n = 0;
    manager.on('state', () => n++);
    manager.joinGuest(r.roomId, 'g', 'A');
    manager.leave('g');
    expect(n).toBe(2);
  });
  it('host disconnect marks the room host-away; the host can return with the token within the grace period', async () => {
    const { manager, advance } = makeManager({ hostGraceMs: 10_000 });
    const r = await manager.createRoom();
    manager.joinHost(r.roomId, 'h1', r.hostToken, 'Host');
    manager.joinGuest(r.roomId, 'g', 'A');
    manager.leave('h1');
    const room = manager.resolve(r.roomId)!;
    expect(room.status).toBe('host-away');
    expect(() => manager.requireHost('h1')).toThrow(RoomError);
    advance(5000);
    await manager.sweep();
    expect(manager.resolve(r.roomId)).toBeTruthy();
    manager.joinHost(r.roomId, 'h2', r.hostToken, 'Host');
    expect(room.status).toBe('active');
    expect(manager.isHost('h2')).toBe(true);
  });
  it('ends the room and closes the browser when the host stays away past the grace period', async () => {
    const { manager, sessions, advance } = makeManager({ hostGraceMs: 10_000 });
    const r = await manager.createRoom();
    manager.joinHost(r.roomId, 'h', r.hostToken, 'Host');
    manager.joinGuest(r.roomId, 'g', 'A');
    const ended: string[] = [];
    manager.on('ended', (_id: string, reason: string) => ended.push(reason));
    manager.leave('h');
    advance(10_001);
    await manager.sweep();
    expect(ended).toEqual(['host-left']);
    expect(sessions[0]!.closed).toBe(true);
    expect(manager.roomCount).toBe(0);
    expect(manager.roomOfSocket('g')).toBeUndefined();
  });
  it('expires idle rooms, and activity resets the idle clock', async () => {
    const { manager, advance } = makeManager({ roomIdleTtlMs: 60_000, hostGraceMs: 1e9 });
    const r = await manager.createRoom();
    manager.joinHost(r.roomId, 'h', r.hostToken, 'Host');
    advance(50_000);
    manager.touch(manager.resolve(r.roomId)!);
    advance(50_000);
    await manager.sweep();
    expect(manager.roomCount).toBe(1);
    advance(20_000);
    await manager.sweep();
    expect(manager.roomCount).toBe(0);
  });
  it('expires rooms past their maximum age even if active', async () => {
    const { manager, sessions, advance } = makeManager({ roomMaxAgeMs: 100_000, roomIdleTtlMs: 1e9, hostGraceMs: 1e9 });
    const r = await manager.createRoom();
    manager.joinHost(r.roomId, 'h', r.hostToken, 'Host');
    advance(100_001);
    await manager.sweep();
    expect(manager.roomCount).toBe(0);
    expect(sessions[0]!.closed).toBe(true);
  });
  it('a room whose host never connects is reaped', async () => {
    const { manager, advance } = makeManager({ hostGraceMs: 10_000 });
    await manager.createRoom();
    advance(10_001);
    await manager.sweep();
    expect(manager.roomCount).toBe(0);
  });
  it('endRoom notifies listeners once, is idempotent, and clears participants', async () => {
    const { manager, sessions } = makeManager();
    const r = await manager.createRoom();
    manager.joinGuest(r.roomId, 'g', 'A');
    let n = 0;
    manager.on('ended', () => n++);
    await manager.endRoom(r.roomId, 'host-ended');
    await manager.endRoom(r.roomId, 'host-ended');
    expect(n).toBe(1);
    expect(sessions[0]!.closed).toBe(true);
    expect(manager.roomOfSocket('g')).toBeUndefined();
  });
  it('ends the room when the browser crashes', async () => {
    const { manager, sessions } = makeManager();
    const r = await manager.createRoom();
    sessions[0]!.emit('crash', 'page-crashed');
    await new Promise((res) => setTimeout(res, 10));
    expect(manager.resolve(r.roomId)).toBeUndefined();
    expect(manager.hasEnded(r.roomId)).toBe(true);
  });
  it('caches the latest frame for late joiners and re-emits frames', async () => {
    const { manager, sessions } = makeManager();
    const r = await manager.createRoom();
    const got: number[] = [];
    manager.on('frame', (_id: string, f: { width: number }) => got.push(f.width));
    sessions[0]!.emitFrame({ jpeg: Buffer.from([1]), width: 1280, height: 720 });
    expect(got).toEqual([1280]);
    expect(manager.resolve(r.roomId)!.lastFrame?.width).toBe(1280);
  });
  it('shutdown ends every room', async () => {
    const { manager, sessions } = makeManager();
    await manager.createRoom();
    await manager.createRoom();
    await manager.shutdown();
    expect(manager.roomCount).toBe(0);
    expect(sessions.every((s) => s.closed)).toBe(true);
  });
});
