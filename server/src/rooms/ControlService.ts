import type { KeyInput, MouseInput } from '../browser/types.js';
import type { Logger } from '../logger.js';
import { validateUserNavigation, type NetPolicy, type Resolver, systemResolver } from '../security/netguard.js';
import type { BucketConfig, RateLimiter } from '../security/rateLimiter.js';
import { RoomError, type RoomManager } from './RoomManager.js';

export type ControlAction =
  | { kind: 'mouse'; ev: MouseInput }
  | { kind: 'key'; ev: KeyInput }
  | { kind: 'goto'; url: string }
  | { kind: 'back' }
  | { kind: 'forward' }
  | { kind: 'reload' };

export const CONTROL_LIMITS: Record<string, BucketConfig> = {
  move: { capacity: 40, refillPerSec: 60 },
  click: { capacity: 30, refillPerSec: 30 },
  wheel: { capacity: 40, refillPerSec: 60 },
  key: { capacity: 80, refillPerSec: 80 },
  nav: { capacity: 6, refillPerSec: 1 },
};

export interface ControlOptions {
  policy: NetPolicy;
  resolver?: Resolver;
  limiter: RateLimiter;
  logger: Logger;
}

/**
 * The single choke point for anything that drives the remote browser. Order matters:
 * authorise (backend-side, by socket id) -> rate-limit -> validate destination -> execute.
 */
export class ControlService {
  constructor(private readonly manager: RoomManager, private readonly o: ControlOptions) {}

  async handle(socketId: string, action: ControlAction): Promise<'ok' | 'dropped'> {
    const room = this.manager.requireHost(socketId); // throws RoomError('forbidden') for guests / strangers

    const bucket =
      action.kind === 'mouse' ? (action.ev.type === 'move' ? 'move' : action.ev.type === 'wheel' ? 'wheel' : 'click')
      : action.kind === 'key' ? 'key' : 'nav';
    if (!this.o.limiter.take(socketId, bucket, CONTROL_LIMITS[bucket]!)) {
      if (bucket === 'move' || bucket === 'wheel') return 'dropped'; // lossy by design
      throw new RoomError('rate_limited');
    }

    this.manager.touch(room);
    const s = room.session;
    switch (action.kind) {
      case 'mouse': await s.mouse(action.ev); break;
      case 'key': await s.key(action.ev); break;
      case 'back': await s.back(); break;
      case 'forward': await s.forward(); break;
      case 'reload': await s.reload(); break;
      case 'goto': {
        // Throws NavigationBlockedError (safe message) for bad schemes, private/loopback/metadata targets, etc.
        const target = await validateUserNavigation(action.url, this.o.policy, this.o.resolver ?? systemResolver);
        await s.goto(target.url.href);
        break;
      }
    }
    return 'ok';
  }
}
