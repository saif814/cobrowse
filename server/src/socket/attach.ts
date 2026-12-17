import type { Server } from 'socket.io';
import type { z } from 'zod';
import type { Logger } from '../logger.js';
import type { ControlAction, ControlService } from '../rooms/ControlService.js';
import { RoomError, type RoomManager } from '../rooms/RoomManager.js';
import { NavigationBlockedError } from '../security/netguard.js';
import type { RateLimiter } from '../security/rateLimiter.js';
import { emptySchema, gotoSchema, joinSchema, keySchema, mouseSchema } from './schemas.js';

type Ack = (r: Record<string, unknown>) => void;
const channel = (roomId: string) => `room:${roomId}`;
const MAX_VIOLATIONS = 10;

/**
 * Wires Socket.IO to the room manager. Rules:
 *  - The client never states its role. Role/permission is looked up from the socket id on the server.
 *  - Sockets only enter a room channel after a successful room:join, so nobody can subscribe to frames otherwise.
 *  - Only events registered below exist; unknown events are ignored by Socket.IO.
 *  - Every payload is parsed with zod (.strict(): unknown keys are rejected). Repeated violations disconnect.
 */
export function attachSocketServer(io: Server, manager: RoomManager, control: ControlService, limiter: RateLimiter, logger: Logger): void {
  manager.on('state', (roomId: string) => {
    const snap = manager.snapshotById(roomId);
    if (snap) io.to(channel(roomId)).emit('room:state', snap);
  });
  // volatile: if a client is slow, drop frames for it instead of queueing them in memory.
  manager.on('frame', (roomId: string, f: { width: number; height: number; jpeg: Buffer }) => {
    io.to(channel(roomId)).volatile.emit('frame', { width: f.width, height: f.height, jpeg: f.jpeg });
  });
  manager.on('ended', (roomId: string, reason: string) => {
    io.to(channel(roomId)).emit('room:ended', { reason });
    setTimeout(() => io.in(channel(roomId)).disconnectSockets(true), 100).unref();
  });

  io.on('connection', (socket) => {
    let violations = 0;
    const strike = (why: string) => {
      if (++violations >= MAX_VIOLATIONS) {
        logger.warn('disconnecting socket after repeated violations', { why });
        socket.disconnect(true);
      }
    };

    const fail = (ack: Ack, e: unknown, event: string) => {
      if (e instanceof NavigationBlockedError) return ack({ ok: false, error: 'blocked', message: e.reason });
      if (e instanceof RoomError) {
        if (e.code === 'forbidden') {
          strike('forbidden');
          logger.warn('forbidden event', { event, room: manager.roomOfSocket(socket.id)?.id.slice(0, 6) });
        }
        return ack({ ok: false, error: e.code, message: e.publicMessage });
      }
      logger.error('handler error', { event, error: (e as Error).message });
      return ack({ ok: false, error: 'internal', message: 'Something went wrong.' });
    };

    function on<S extends z.ZodTypeAny>(event: string, schema: S, handler: (payload: z.infer<S>, ack: Ack) => Promise<void> | void): void {
      socket.on(event, async (...args: unknown[]) => {
        const last = args[args.length - 1];
        const ack: Ack = typeof last === 'function' ? (last as Ack) : () => {};
        const raw = typeof args[0] === 'function' ? undefined : args[0];
        const parsed = schema.safeParse(raw);
        if (!parsed.success) {
          strike('invalid_payload');
          return ack({ ok: false, error: 'invalid_payload', message: 'Invalid request.' });
        }
        try {
          await handler(parsed.data, ack);
        } catch (e) {
          fail(ack, e, event);
        }
      });
    }

    on('room:join', joinSchema, async (p, ack) => {
      if (!limiter.take(socket.id, 'join', { capacity: 5, refillPerSec: 0.2 })) throw new RoomError('rate_limited');
      const res = p.hostToken
        ? manager.joinHost(p.room, socket.id, p.hostToken, p.name)
        : manager.joinGuest(p.room, socket.id, p.name);
      if (res.room && 'replacedSocketId' in res && res.replacedSocketId) {
        const old = io.sockets.sockets.get(res.replacedSocketId as string);
        old?.emit('room:replaced');
        old?.disconnect(true);
      }
      await socket.join(channel(res.room.id));
      socket.emit('room:state', manager.snapshot(res.room));
      ack({ ok: true, role: res.participant.role, participantId: res.participant.id, state: manager.snapshot(res.room) });
      const f = res.room.lastFrame;
      if (f) socket.emit('frame', { width: f.width, height: f.height, jpeg: f.jpeg });
    });

    const hostEvent = <S extends z.ZodTypeAny>(event: string, schema: S, toAction: (p: z.infer<S>) => ControlAction) =>
      on(event, schema, async (p, ack) => {
        const r = await control.handle(socket.id, toAction(p));
        ack({ ok: true, dropped: r === 'dropped' });
      });

    hostEvent('input:mouse', mouseSchema, (ev) => ({ kind: 'mouse', ev }));
    hostEvent('input:key', keySchema, (ev) => ({ kind: 'key', ev }));
    hostEvent('nav:goto', gotoSchema, (p) => ({ kind: 'goto', url: p.url }));
    hostEvent('nav:back', emptySchema, () => ({ kind: 'back' }));
    hostEvent('nav:forward', emptySchema, () => ({ kind: 'forward' }));
    hostEvent('nav:reload', emptySchema, () => ({ kind: 'reload' }));

    on('room:end', emptySchema, async (_p, ack) => {
      const room = manager.requireHost(socket.id);
      ack({ ok: true });
      await manager.endRoom(room.id, 'host-ended');
    });

    socket.on('disconnect', () => {
      manager.leave(socket.id);
      limiter.forget(socket.id);
    });
  });
}
