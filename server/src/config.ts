import type { NetPolicy } from './security/netguard.js';

export interface Config {
  port: number;
  host: string;
  clientOrigins: string[];
  isProd: boolean;
  trustProxy: boolean;
  maxRooms: number;
  maxParticipantsPerRoom: number;
  roomIdleTtlMs: number;
  roomMaxAgeMs: number;
  hostGraceMs: number;
  sweepIntervalMs: number;
  viewport: { width: number; height: number };
  screencast: { quality: number; maxFps: number };
  net: NetPolicy;
  maxResponseBytes: number;
  navTimeoutMs: number;
  noSandbox: boolean;
  chromiumPath?: string;
  logLevel: 'debug' | 'info' | 'warn' | 'error';
}

function int(env: NodeJS.ProcessEnv, name: string, def: number, min: number, max: number): number {
  const raw = env[name];
  if (raw === undefined || raw === '') return def;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) throw new Error(`${name} must be an integer between ${min} and ${max}`);
  return n;
}
const bool = (env: NodeJS.ProcessEnv, name: string, def = false) => (env[name] === undefined || env[name] === '' ? def : /^(1|true|yes)$/i.test(env[name]!));
const list = (v: string | undefined, def: string[]) => (v ? v.split(',').map((s) => s.trim()).filter(Boolean) : def);

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const ports = env.ALLOWED_PORTS?.trim() ?? '80,443,8080,8443';
  const logLevel = (env.LOG_LEVEL ?? 'info') as Config['logLevel'];
  return {
    port: int(env, 'PORT', 3001, 1, 65535),
    host: env.HOST || '127.0.0.1',
    clientOrigins: list(env.CLIENT_ORIGINS, [
      'http://localhost:5173', 'http://127.0.0.1:5173', 'http://localhost:3001', 'http://127.0.0.1:3001',
    ]),
    isProd: env.NODE_ENV === 'production',
    trustProxy: bool(env, 'TRUST_PROXY'),
    maxRooms: int(env, 'MAX_ROOMS', 5, 1, 100),
    maxParticipantsPerRoom: int(env, 'MAX_PARTICIPANTS_PER_ROOM', 10, 2, 100),
    roomIdleTtlMs: int(env, 'ROOM_IDLE_TTL_MS', 15 * 60_000, 1000, 86_400_000),
    roomMaxAgeMs: int(env, 'ROOM_MAX_AGE_MS', 2 * 3_600_000, 1000, 7 * 86_400_000),
    hostGraceMs: int(env, 'HOST_GRACE_MS', 120_000, 0, 3_600_000),
    sweepIntervalMs: int(env, 'SWEEP_INTERVAL_MS', 10_000, 100, 600_000),
    viewport: { width: int(env, 'VIEWPORT_WIDTH', 1280, 320, 3840), height: int(env, 'VIEWPORT_HEIGHT', 720, 240, 2160) },
    screencast: { quality: int(env, 'SCREENCAST_QUALITY', 60, 10, 100), maxFps: int(env, 'SCREENCAST_MAX_FPS', 20, 1, 60) },
    net: {
      allowedAddresses: list(env.ALLOWED_ADDRESSES, []),
      allowedPorts: ports === '*' ? null : ports.split(',').map((p) => Number(p.trim())).filter((n) => Number.isInteger(n) && n > 0 && n < 65536),
    },
    maxResponseBytes: int(env, 'MAX_RESPONSE_BYTES', 50 * 1024 * 1024, 1024, 500 * 1024 * 1024),
    navTimeoutMs: int(env, 'NAV_TIMEOUT_MS', 20_000, 1000, 120_000),
    noSandbox: bool(env, 'CHROMIUM_NO_SANDBOX'),
    chromiumPath: env.CHROMIUM_PATH || undefined,
    logLevel: ['debug', 'info', 'warn', 'error'].includes(logLevel) ? logLevel : 'info',
  };
}
