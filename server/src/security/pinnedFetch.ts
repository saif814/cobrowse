/**
 * Performs an HTTP(S) request with the destination IP PINNED to the address that was validated.
 *
 * This closes the DNS-rebinding window: the hostname is resolved exactly once, every answer is checked,
 * and the socket is opened to that checked IP (via a custom `lookup`). TLS still verifies the certificate
 * against the original hostname. Redirects are NOT followed here; the caller hands the 3xx back to the
 * browser, whose follow-up request is intercepted and validated again.
 */
import http from 'node:http';
import https from 'node:https';
import zlib from 'node:zlib';
import { promisify } from 'node:util';
import { isIP } from 'node:net';
import { validateUrl, type NetPolicy, type Resolver, systemResolver } from './netguard.js';

export interface PinnedRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: Buffer | null;
}
export interface PinnedResponse {
  status: number;
  statusText: string;
  headers: Record<string, string | string[]>;
  body: Buffer;
}
export interface PinnedOptions {
  policy: NetPolicy;
  resolver?: Resolver;
  maxBytes: number;
  timeoutMs: number;
  /** Optional per-session keep-alive agents. Without them every request opens a fresh connection. */
  agents?: PinnedAgents;
}
export interface PinnedAgents {
  http: http.Agent;
  https: https.Agent;
}

/** One pair per browser session, so connections are never shared between rooms. */
export function createAgents(): PinnedAgents {
  const o = { keepAlive: true, keepAliveMsecs: 10_000, maxSockets: 32, maxFreeSockets: 8 };
  return { http: new http.Agent(o), https: new https.Agent(o) };
}

const STRIP_REQUEST = new Set([
  'host', 'connection', 'keep-alive', 'proxy-authorization', 'proxy-connection', 'te', 'trailer',
  'transfer-encoding', 'upgrade', 'content-length', 'accept-encoding',
]);

const gunzip = promisify(zlib.gunzip);
const inflate = promisify(zlib.inflate);
const brotli = promisify(zlib.brotliDecompress);

// Async so a large body never blocks the event loop (which also carries every room's input and frames).
async function decode(body: Buffer, encoding: string | undefined, max: number): Promise<Buffer> {
  if (!encoding) return body;
  const e = encoding.trim().toLowerCase();
  const o = { maxOutputLength: max };
  if (e === 'identity') return body;
  if (e === 'gzip' || e === 'x-gzip') return gunzip(body, o);
  if (e === 'deflate') return inflate(body, o);
  if (e === 'br') return brotli(body, o);
  throw new Error('Unsupported content-encoding');
}

export async function pinnedFetch(req: PinnedRequest, opts: PinnedOptions): Promise<PinnedResponse> {
  try {
    return await pinnedFetchOnce(req, opts);
  } catch (e) {
    // A kept-alive socket may have been closed by the server while idle. Safe to retry once for idempotent requests.
    const code = (e as NodeJS.ErrnoException).code;
    if (opts.agents && (req.method === 'GET' || req.method === 'HEAD') && (code === 'ECONNRESET' || code === 'EPIPE')) {
      return pinnedFetchOnce(req, opts);
    }
    throw e;
  }
}

async function pinnedFetchOnce(req: PinnedRequest, opts: PinnedOptions): Promise<PinnedResponse> {
  const target = await validateUrl(req.url, opts.policy, opts.resolver ?? systemResolver);
  const pinned = target.addresses[0]!;
  const lib = target.url.protocol === 'https:' ? https : http;

  const headers: Record<string, string> = { 'accept-encoding': 'gzip, deflate, br' };
  for (const [k, v] of Object.entries(req.headers)) {
    const key = k.toLowerCase();
    if (key.startsWith(':') || STRIP_REQUEST.has(key)) continue;
    headers[key] = v;
  }
  if (req.body && req.body.length) headers['content-length'] = String(req.body.length);

  return new Promise<PinnedResponse>((resolve, reject) => {
    let done = false;
    let timer: NodeJS.Timeout | undefined;
    const finish = (fn: () => void) => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      fn();
    };
    const r = lib.request(
      {
        protocol: target.url.protocol,
        host: target.hostname,
        port: target.port,
        path: target.url.pathname + target.url.search,
        method: req.method,
        headers,
        agent: opts.agents ? (target.url.protocol === 'https:' ? opts.agents.https : opts.agents.http) : false,
        servername: isIP(target.hostname) ? undefined : target.hostname,
        // The only DNS answer this socket will ever see is the one we already validated.
        lookup: ((_h: string, o: { all?: boolean }, cb: (...a: unknown[]) => void) =>
          o && o.all ? cb(null, [{ address: pinned.address, family: pinned.family }]) : cb(null, pinned.address, pinned.family)) as never,
      },
      (res) => {
        const chunks: Buffer[] = [];
        let total = 0;
        res.on('data', (c: Buffer) => {
          total += c.length;
          if (total > opts.maxBytes) {
            res.destroy();
            finish(() => reject(new Error('Response too large')));
            return;
          }
          chunks.push(c);
        });
        res.on('error', (e) => finish(() => reject(e)));
        res.on('end', () => {
          void (async () => {
            try {
              const raw = Buffer.concat(chunks);
              const enc = res.headers['content-encoding'];
              const body = await decode(raw, Array.isArray(enc) ? enc.join(',') : enc, opts.maxBytes);
              const out: Record<string, string | string[]> = {};
              for (const [k, v] of Object.entries(res.headers)) if (v !== undefined) out[k] = v;
              finish(() => resolve({ status: res.statusCode ?? 502, statusText: res.statusMessage ?? '', headers: out, body }));
            } catch (e) {
              finish(() => reject(e));
            }
          })();
        });
      },
    );
    timer = setTimeout(() => {
      r.destroy(new Error('Request timed out'));
      finish(() => reject(new Error('Request timed out')));
    }, opts.timeoutMs);
    r.on('error', (e) => finish(() => reject(e)));
    if (req.body && req.body.length) r.write(req.body);
    r.end();
  });
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/**
 * Follows redirects on the server, re-validating and re-pinning EVERY hop (used for subresources).
 * Cookies and Authorization are dropped when a hop changes origin so they cannot leak cross-site.
 */
export async function pinnedFetchFollow(req: PinnedRequest, opts: PinnedOptions, maxRedirects = 5): Promise<PinnedResponse> {
  let cur: PinnedRequest = { ...req, headers: Object.fromEntries(Object.entries(req.headers).map(([k, v]) => [k.toLowerCase(), v])) };
  for (let hop = 0; ; hop++) {
    const res = await pinnedFetch(cur, opts);
    const loc = res.headers['location'];
    if (!REDIRECT_STATUSES.has(res.status) || typeof loc !== 'string') return res;
    if (hop >= maxRedirects) throw new Error('Too many redirects');
    const next = new URL(loc, cur.url);
    const headers = { ...cur.headers };
    if (next.origin !== new URL(cur.url).origin) {
      delete headers['cookie'];
      delete headers['authorization'];
    }
    const toGet = res.status === 303 || ((res.status === 301 || res.status === 302) && cur.method === 'POST');
    if (toGet) delete headers['content-type'];
    cur = { url: next.href, method: toGet ? 'GET' : cur.method, headers, body: toGet ? null : cur.body };
  }
}