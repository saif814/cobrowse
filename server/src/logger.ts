export type Fields = Record<string, unknown>;
export interface Logger {
  debug(msg: string, f?: Fields): void;
  info(msg: string, f?: Fields): void;
  warn(msg: string, f?: Fields): void;
  error(msg: string, f?: Fields): void;
}

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 } as const;
const SENSITIVE = /token|secret|password|authorization|cookie/i;

function render(f?: Fields): string {
  if (!f) return '';
  return Object.entries(f)
    .map(([k, v]) => `${k}=${SENSITIVE.test(k) ? '[redacted]' : typeof v === 'string' ? JSON.stringify(v) : String(v)}`)
    .join(' ');
}

export function createLogger(level: keyof typeof LEVELS = 'info'): Logger {
  const min = LEVELS[level] ?? LEVELS.info;
  const make = (name: keyof typeof LEVELS) => (msg: string, f?: Fields) => {
    if (LEVELS[name] < min) return;
    const line = `${new Date().toISOString()} ${name.toUpperCase().padEnd(5)} ${msg} ${render(f)}`.trimEnd();
    (name === 'error' || name === 'warn' ? console.error : console.log)(line);
  };
  return { debug: make('debug'), info: make('info'), warn: make('warn'), error: make('error') };
}

export const silentLogger: Logger = { debug() {}, info() {}, warn() {}, error() {} };
