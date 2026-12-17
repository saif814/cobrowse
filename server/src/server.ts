import http from 'node:http';
import { Server } from 'socket.io';
import { BrowserSession } from './browser/BrowserSession.js';
import type { BrowserSessionLike } from './browser/types.js';
import type { Config } from './config.js';
import { createApp } from './http/app.js';
import type { Logger } from './logger.js';
import { ControlService } from './rooms/ControlService.js';
import { RoomManager } from './rooms/RoomManager.js';
import type { Resolver } from './security/netguard.js';
import { RateLimiter } from './security/rateLimiter.js';
import { attachSocketServer } from './socket/attach.js';

export interface BuildOptions {
  sessionFactory?: (roomId: string) => BrowserSessionLike;
  resolver?: Resolver;
}

export function buildServer(config: Config, logger: Logger, opts: BuildOptions = {}) {
  const limiter = new RateLimiter();
  const manager = new RoomManager({
    logger,
    limits: config,
    sessionFactory:
      opts.sessionFactory ??
      ((roomId) =>
        new BrowserSession({
          viewport: config.viewport,
          screencast: config.screencast,
          net: config.net,
          resolver: opts.resolver,
          maxResponseBytes: config.maxResponseBytes,
          navTimeoutMs: config.navTimeoutMs,
          noSandbox: config.noSandbox,
          chromiumPath: config.chromiumPath,
          logger,
          label: roomId.slice(0, 6),
        })),
  });
  const control = new ControlService(manager, { policy: config.net, resolver: opts.resolver, limiter, logger });
  const app = createApp({ manager, config, limiter, logger });
  const httpServer = http.createServer(app);
  const io = new Server(httpServer, {
    serveClient: false,
    maxHttpBufferSize: 16 * 1024, // inbound messages are tiny; oversized ones are dropped by Socket.IO
    cors: { origin: config.clientOrigins, methods: ['GET', 'POST'] },
    // Browsers always send Origin on WebSocket upgrades; reject foreign sites. Non-browser clients (no Origin) carry no ambient credentials.
    allowRequest: (req, cb) => cb(null, !req.headers.origin || config.clientOrigins.includes(req.headers.origin)),
  });
  attachSocketServer(io, manager, control, limiter, logger);
  manager.start();
  const prune = setInterval(() => limiter.prune(10 * 60_000), 60_000);
  prune.unref();

  async function shutdown() {
    clearInterval(prune);
    await manager.shutdown();
    await io.close();
  }
  return { httpServer, io, manager, shutdown };
}
