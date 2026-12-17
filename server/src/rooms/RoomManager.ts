import { EventEmitter } from 'node:events';
import { randomBytes } from 'node:crypto';
import type { BrowserSessionLike, Frame, NavState } from '../browser/types.js';
import type { Logger } from '../logger.js';
import { generateHostToken, generateRoomCode, generateRoomId, hashToken, normalizeCode, verifyToken } from '../security/tokens.js';

export type RoomStatus = 'active' | 'host-away' | 'ended';
export type RoomErrorCode = 'not_found' | 'ended' | 'full' | 'forbidden' | 'capacity' | 'already_joined' | 'rate_limited' | 'browser_failed';

const PUBLIC_MESSAGES: Record<RoomErrorCode, string> = {
  not_found: 'That room does not exist.',
  ended: 'This session has ended.',
  full: 'This room is full.',
  forbidden: 'You are not allowed to do that.',
  capacity: 'The server is at capacity. Try again later.',
  already_joined: 'You are already in a room.',
  rate_limited: 'Too many requests. Slow down.',
  browser_failed: 'Could not start the shared browser.',
};

export class RoomError extends Error {
  constructor(public readonly code: RoomErrorCode) {
    super(code);
    this.name = 'RoomError';
  }
  get publicMessage(): string {
    return PUBLIC_MESSAGES[this.code];
  }
}

export interface Participant {
  id: string;
  socketId: string;
  name: string;
  role: 'host' | 'guest';
  joinedAt: number;
}
export interface PublicParticipant {
  id: string;
  name: string;
  role: 'host' | 'guest';
}

export interface Room {
  id: string;
  code: string;
  hostTokenHash: Buffer;
  createdAt: number;
  lastActivityAt: number;
  status: RoomStatus;
  session: BrowserSessionLike;
  participants: Map<string, Participant>; // key: socketId
  hostSocketId: string | null;
  hostName: string | null;
  hostAwaySince: number | null;
  nav: NavState;
  lastFrame: Frame | null;
}

export interface RoomSnapshot {
  roomId: string;
  status: RoomStatus;
  hostName: string | null;
  participants: PublicParticipant[];
  participantCount: number;
  nav: NavState;
  viewport: { width: number; height: number };
}

export interface RoomLimits {
  maxRooms: number;
  maxParticipantsPerRoom: number;
  roomIdleTtlMs: number;
  roomMaxAgeMs: number;
  hostGraceMs: number;
  sweepIntervalMs: number;
  viewport: { width: number; height: number };
}

export interface RoomManagerOptions {
  limits: RoomLimits;
  sessionFactory: (roomId: string) => BrowserSessionLike;
  logger: Logger;
  now?: () => number;
}

export interface CreatedRoom {
  roomId: string;
  code: string;
  hostToken: string;
}

const TOMBSTONE_MS = 10 * 60_000;

/**
 * Emits: 'state'(roomId) | 'frame'(roomId, Frame) | 'ended'(roomId, reason)
 * All authorization decisions live here, keyed by socket id. A role is never taken from client input.
 */
export class RoomManager extends EventEmitter {
  private rooms = new Map<string, Room>();
  private codes = new Map<string, string>(); // normalised code -> room id
  private socketRoom = new Map<string, string>();
  private tombstones = new Map<string, number>(); // ended room ids and codes
  private pending = 0;
  private timer: NodeJS.Timeout | null = null;
  private readonly now: () => number;

  constructor(private readonly o: RoomManagerOptions) {
    super();
    this.now = o.now ?? Date.now;
  }

  get roomCount(): number {
    return this.rooms.size;
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.sweep(), this.o.limits.sweepIntervalMs);
    this.timer.unref();
  }

  async shutdown(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await Promise.all([...this.rooms.keys()].map((id) => this.endRoom(id, 'server-shutdown')));
  }

  // ---- creation -----------------------------------------------------------------------------------------------

  async createRoom(): Promise<CreatedRoom> {
    if (this.rooms.size + this.pending >= this.o.limits.maxRooms) throw new RoomError('capacity');
    this.pending++;
    let session: BrowserSessionLike | undefined;
    try {
      let id = generateRoomId();
      while (this.rooms.has(id)) id = generateRoomId();
      let code = generateRoomCode();
      while (this.codes.has(normalizeCode(code)!) || this.tombstones.has(normalizeCode(code)!)) code = generateRoomCode();

      session = this.o.sessionFactory(id);
      await session.start();

      const hostToken = generateHostToken();
      const t = this.now();
      const room: Room = {
        id, code, hostTokenHash: hashToken(hostToken), createdAt: t, lastActivityAt: t, status: 'active',
        session, participants: new Map(), hostSocketId: null, hostName: null, hostAwaySince: t,
        nav: session.nav, lastFrame: null,
      };
      room.status = 'host-away'; // until the creator's socket attaches
      this.rooms.set(id, room);
      this.codes.set(normalizeCode(code)!, id);

      session.on('frame', (f) => {
        room.lastFrame = f;
        this.emit('frame', room.id, f);
      });
      session.on('nav', (n) => {
        room.nav = n;
        this.emit('state', room.id);
      });
      session.on('crash', (reason) => {
        this.o.logger.error('browser crashed', { room: room.id.slice(0, 6), reason });
        void this.endRoom(room.id, 'browser-crashed');
      });
      this.o.logger.info('room created', { room: id.slice(0, 6), rooms: this.rooms.size });
      return { roomId: id, code, hostToken };
    } catch (e) {
      await session?.close().catch(() => {});
      if (e instanceof RoomError) throw e;
      this.o.logger.error('room creation failed', { error: (e as Error).message });
      throw new RoomError('browser_failed');
    } finally {
      this.pending--;
    }
  }

  // ---- lookup -------------------------------------------------------------------------------------------------

  /** Accepts a room id (invitation URL) or a short code. */
  resolve(ref: string): Room | undefined {
    const direct = this.rooms.get(ref);
    if (direct) return direct;
    const c = normalizeCode(ref);
    const id = c ? this.codes.get(c) : undefined;
    return id ? this.rooms.get(id) : undefined;
  }

  hasEnded(ref: string): boolean {
    const c = normalizeCode(ref);
    return this.tombstones.has(ref) || (c !== null && this.tombstones.has(c));
  }

  private requireJoinable(ref: string): Room {
    const room = this.resolve(ref);
    if (!room) throw new RoomError(this.hasEnded(ref) ? 'ended' : 'not_found');
    if (room.status === 'ended') throw new RoomError('ended');
    return room;
  }

  roomOfSocket(socketId: string): Room | undefined {
    const id = this.socketRoom.get(socketId);
    return id ? this.rooms.get(id) : undefined;
  }

  // ---- membership ---------------------------------------------------------------------------------------------

  joinGuest(ref: string, socketId: string, name: string): { room: Room; participant: Participant } {
    const room = this.requireJoinable(ref);
    if (this.socketRoom.has(socketId)) throw new RoomError('already_joined');
    // One slot is always reserved for the host.
    if (room.participants.size >= this.o.limits.maxParticipantsPerRoom - (room.hostSocketId ? 0 : 1)) throw new RoomError('full');
    const participant = this.add(room, socketId, name, 'guest');
    this.touch(room);
    this.emit('state', room.id);
    return { room, participant };
  }

  /** Presenting the host token takes over from any existing host connection (e.g. a page refresh). */
  joinHost(ref: string, socketId: string, token: string, name: string): { room: Room; participant: Participant; replacedSocketId: string | null } {
    const room = this.requireJoinable(ref);
    if (!verifyToken(token, room.hostTokenHash)) {
      this.o.logger.warn('host token rejected', { room: room.id.slice(0, 6) });
      throw new RoomError('forbidden');
    }
    if (this.socketRoom.has(socketId)) throw new RoomError('already_joined');
    let replaced: string | null = null;
    if (room.hostSocketId && room.hostSocketId !== socketId) {
      replaced = room.hostSocketId;
      this.remove(room, replaced);
    }
    const participant = this.add(room, socketId, name, 'host');
    room.hostSocketId = socketId;
    room.hostName = name;
    room.status = 'active';
    room.hostAwaySince = null;
    this.touch(room);
    this.emit('state', room.id);
    return { room, participant, replacedSocketId: replaced };
  }

  leave(socketId: string): string | undefined {
    const room = this.roomOfSocket(socketId);
    if (!room) return undefined;
    this.remove(room, socketId);
    if (room.hostSocketId === socketId) {
      room.hostSocketId = null;
      room.status = 'host-away';
      room.hostAwaySince = this.now();
      this.o.logger.info('host disconnected', { room: room.id.slice(0, 6) });
    }
    this.emit('state', room.id);
    return room.id;
  }

  private add(room: Room, socketId: string, name: string, role: 'host' | 'guest'): Participant {
    const p: Participant = { id: randomBytes(6).toString('base64url'), socketId, name, role, joinedAt: this.now() };
    room.participants.set(socketId, p);
    this.socketRoom.set(socketId, room.id);
    return p;
  }
  private remove(room: Room, socketId: string): void {
    room.participants.delete(socketId);
    this.socketRoom.delete(socketId);
  }

  // ---- authorization ------------------------------------------------------------------------------------------

  isHost(socketId: string): boolean {
    const room = this.roomOfSocket(socketId);
    return !!room && room.status !== 'ended' && room.hostSocketId === socketId;
  }

  /** Throws unless this socket is the room's current, token-authenticated host. */
  requireHost(socketId: string): Room {
    const room = this.roomOfSocket(socketId);
    if (!room || room.status === 'ended' || room.hostSocketId !== socketId) throw new RoomError('forbidden');
    return room;
  }

  touch(room: Room): void {
    room.lastActivityAt = this.now();
  }

  snapshot(room: Room): RoomSnapshot {
    const participants = [...room.participants.values()]
      .sort((a, b) => (a.role === b.role ? a.joinedAt - b.joinedAt : a.role === 'host' ? -1 : 1))
      .map((p) => ({ id: p.id, name: p.name, role: p.role }));
    return {
      roomId: room.id, status: room.status, hostName: room.hostName, participants,
      participantCount: participants.length, nav: room.nav, viewport: this.o.limits.viewport,
    };
  }
  snapshotById(roomId: string): RoomSnapshot | undefined {
    const r = this.rooms.get(roomId);
    return r && this.snapshot(r);
  }

  // ---- teardown -----------------------------------------------------------------------------------------------

  async endRoom(roomId: string, reason: string): Promise<void> {
    const room = this.rooms.get(roomId);
    if (!room || room.status === 'ended') return;
    room.status = 'ended';
    this.rooms.delete(roomId);
    this.codes.delete(normalizeCode(room.code)!);
    this.tombstones.set(roomId, this.now());
    this.tombstones.set(normalizeCode(room.code)!, this.now());
    this.emit('ended', roomId, reason);
    for (const sid of room.participants.keys()) this.socketRoom.delete(sid);
    room.participants.clear();
    room.hostSocketId = null;
    try {
      await room.session.close();
    } catch (e) {
      this.o.logger.error('session close failed', { room: roomId.slice(0, 6), error: (e as Error).message });
    }
    this.o.logger.info('room ended', { room: roomId.slice(0, 6), reason, rooms: this.rooms.size });
  }

  /** Expires rooms by age, idleness, and host absence. Exposed so tests can drive it with a fake clock. */
  async sweep(): Promise<void> {
    const t = this.now();
    const { roomMaxAgeMs, roomIdleTtlMs, hostGraceMs } = this.o.limits;
    for (const room of [...this.rooms.values()]) {
      if (t - room.createdAt > roomMaxAgeMs) await this.endRoom(room.id, 'expired');
      else if (t - room.lastActivityAt > roomIdleTtlMs) await this.endRoom(room.id, 'idle');
      else if (room.status === 'host-away' && room.hostAwaySince !== null && t - room.hostAwaySince > hostGraceMs) {
        await this.endRoom(room.id, 'host-left');
      }
    }
    for (const [k, at] of this.tombstones) if (t - at > TOMBSTONE_MS) this.tombstones.delete(k);
  }
}
