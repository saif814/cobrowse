import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import express, { type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import type { Config } from '../config.js';
import type { Logger } from '../logger.js';
import { RoomError, type RoomManager } from '../rooms/RoomManager.js';
import type { RateLimiter } from '../security/rateLimiter.js';

export interface AppDeps {
  manager: RoomManager;
  config: Config;
  limiter: RateLimiter;
  logger: Logger;
}

export function createApp({ manager, config, limiter, logger }: AppDeps) {
  const app = express();
  app.disable('x-powered-by');
  if (config.trustProxy) app.set('trust proxy', 1);

  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'"],
          styleSrcAttr: ["'unsafe-inline'"], // React inline style attributes (aspect ratio, sizes)
          imgSrc: ["'self'", 'data:', 'blob:'],
          connectSrc: ["'self'"],
          objectSrc: ["'none'"],
          baseUri: ["'self'"],
          formAction: ["'self'"],
          frameAncestors: ["'none'"],
        },
      },
      crossOriginEmbedderPolicy: false,
    }),
  );
  app.use(express.json({ limit: '1kb' }));

  const originAllowed = (req: Request) => !req.headers.origin || config.clientOrigins.includes(req.headers.origin);
  const ipOf = (req: Request) => req.ip ?? 'unknown';

  app.get('/api/health', (_req, res) => void res.json({ ok: true }));

  app.post('/api/rooms', async (req: Request, res: Response) => {
    if (!originAllowed(req)) return void res.status(403).json({ error: 'forbidden_origin' });
    if (!limiter.take(ipOf(req), 'create', { capacity: 5, refillPerSec: 5 / 60 })) {
      return void res.status(429).json({ error: 'rate_limited', message: 'Too many rooms created. Try again in a minute.' });
    }
    try {
      const created = await manager.createRoom();
      res.set('Cache-Control', 'no-store').status(201).json(created); // the ONLY place the host token is ever sent
    } catch (e) {
      if (e instanceof RoomError) return void res.status(e.code === 'capacity' ? 503 : 500).json({ error: e.code, message: e.publicMessage });
      logger.error('create room failed', { error: (e as Error).message });
      res.status(500).json({ error: 'internal', message: 'Something went wrong.' });
    }
  });

  app.get('/api/rooms/lookup', (req: Request, res: Response) => {
    const ref = typeof req.query.room === 'string' ? req.query.room : '';
    if (!/^[A-Za-z0-9_\- ]{4,64}$/.test(ref)) return void res.status(400).json({ found: false, error: 'invalid_room' });
    if (!limiter.take(ipOf(req), 'lookup', { capacity: 30, refillPerSec: 0.5 })) {
      return void res.status(429).json({ found: false, error: 'rate_limited' });
    }
    const room = manager.resolve(ref);
    res.set('Cache-Control', 'no-store');
    if (!room) return void res.status(404).json({ found: false, ended: manager.hasEnded(ref) });
    const snap = manager.snapshot(room);
    res.json({ found: true, roomId: room.id, hostName: snap.hostName, participantCount: snap.participantCount, status: snap.status });
  });

  // Production: serve the built client from this process (same origin => no CORS needed).
  const clientDist = fileURLToPath(new URL('../../../client/dist', import.meta.url));
  if (fs.existsSync(clientDist)) {
    app.use(express.static(clientDist, { index: false, maxAge: '1h' }));
    app.get(/^\/(?!api\/|socket\.io\/).*/, (_req, res) => void res.sendFile('index.html', { root: clientDist }));
  }

  app.use('/api', (_req, res) => void res.status(404).json({ error: 'not_found' }));
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  app.use((err: Error & { type?: string }, _req: Request, res: Response, _next: NextFunction) => {
    if (err.type === 'entity.parse.failed' || err.type === 'entity.too.large') return void res.status(400).json({ error: 'bad_request' });
    logger.error('unhandled http error', { error: err.message });
    res.status(500).json({ error: 'internal' });
  });
  return app;
}
