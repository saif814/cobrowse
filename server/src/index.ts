import { loadConfig } from './config.js';
import { createLogger } from './logger.js';
import { buildServer } from './server.js';

const config = loadConfig();
const logger = createLogger(config.logLevel);
const { httpServer, shutdown } = buildServer(config, logger);

if (config.net.allowedAddresses.length) {
  logger.warn('ALLOWED_ADDRESSES is set: these IPs bypass the private-network block. Development only.', {
    addresses: config.net.allowedAddresses.join(','),
  });
}

httpServer.listen(config.port, config.host, () => {
  logger.info('CoBrowse server listening', { url: `http://${config.host}:${config.port}`, maxRooms: config.maxRooms });
});

let stopping = false;
async function stop(signal: string) {
  if (stopping) return;
  stopping = true;
  logger.info('shutting down', { signal });
  const force = setTimeout(() => process.exit(1), 15_000);
  force.unref();
  await shutdown().catch((e) => logger.error('shutdown error', { error: (e as Error).message }));
  httpServer.close(() => process.exit(0));
}
process.on('SIGINT', () => void stop('SIGINT'));
process.on('SIGTERM', () => void stop('SIGTERM'));
process.on('unhandledRejection', (e) => logger.error('unhandled rejection', { error: String(e) }));
