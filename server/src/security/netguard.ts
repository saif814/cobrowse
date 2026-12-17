/**
 * Destination validation for the remote browser (SSRF defence).
 *
 * Rules:
 *  - only http/https, no embedded credentials, limited ports
 *  - hostname deny-list (localhost, *.local, *.internal, cloud metadata names)
 *  - every resolved IP must be globally routable. If ANY answer is blocked the request is rejected.
 *  - IPv6 is allow-list based (2000::/3 minus special-purpose ranges); v4-mapped addresses are unwrapped.
 *
 * String checks alone are not sufficient; see pinnedFetch.ts for how the validated IP is the one actually connected to.
 */
import { BlockList, isIP } from 'node:net';
import dns from 'node:dns/promises';

export interface NetPolicy {
  /** DEV/TEST ONLY: exact IPs exempt from the range block. */
  allowedAddresses: string[];
  /** null = any port. */
  allowedPorts: number[] | null;
}

export interface ResolvedAddress {
  address: string;
  family: 4 | 6;
}
export type Resolver = (hostname: string) => Promise<ResolvedAddress[]>;

export interface ValidatedTarget {
  url: URL;
  hostname: string;
  port: number;
  addresses: ResolvedAddress[];
}

/** Reason strings are safe to show to end users (they never contain resolved IPs). */
export class NavigationBlockedError extends Error {
  constructor(public readonly reason: string) {
    super(reason);
    this.name = 'NavigationBlockedError';
  }
}

const v4Blocked = new BlockList();
for (const [net, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  v4Blocked.addSubnet(net, prefix, 'ipv4');
}

const v6Global = new BlockList();
v6Global.addSubnet('2000::', 3, 'ipv6');
const v6Blocked = new BlockList();
for (const [net, prefix] of [
  ['2001::', 23], // IETF protocol assignments incl. Teredo
  ['2001:db8::', 32], // documentation
  ['2002::', 16], // 6to4 (embeds IPv4)
  ['3fff::', 20], // documentation
  ['5f00::', 16], // SRv6
] as const) {
  v6Blocked.addSubnet(net, prefix, 'ipv6');
}

/** Parses any textual IPv6 form into 8 hextets, or null. */
export function parseV6(input: string): number[] | null {
  let s = input.toLowerCase();
  const zone = s.indexOf('%');
  if (zone >= 0) s = s.slice(0, zone);
  const lastColon = s.lastIndexOf(':');
  if (lastColon < 0) return null;
  const tail = s.slice(lastColon + 1);
  if (tail.includes('.')) {
    if (isIP(tail) !== 4) return null;
    const o = tail.split('.').map(Number) as [number, number, number, number];
    s = s.slice(0, lastColon + 1) + ((o[0] << 8) | o[1]).toString(16) + ':' + ((o[2] << 8) | o[3]).toString(16);
  }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const rest = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  let groups: string[];
  if (halves.length === 1) {
    if (head.length !== 8) return null;
    groups = head;
  } else {
    const missing = 8 - head.length - rest.length;
    if (missing < 1) return null;
    groups = [...head, ...Array<string>(missing).fill('0'), ...rest];
  }
  const out: number[] = [];
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    out.push(parseInt(g, 16));
  }
  return out.length === 8 ? out : null;
}

export function canonicalIp(ip: string): string | null {
  const fam = isIP(ip);
  if (fam === 4) return ip;
  if (fam === 6) return parseV6(ip)?.map((h) => h.toString(16)).join(':') ?? null;
  return null;
}

export function isAllowedAddress(ip: string, policy: NetPolicy): boolean {
  const canon = canonicalIp(ip);
  if (!canon) return false;
  const exempt = policy.allowedAddresses.map(canonicalIp);
  if (exempt.includes(canon)) return true;

  if (isIP(ip) === 4) return !v4Blocked.check(ip, 'ipv4');

  const g = parseV6(ip)!;
  if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) {
    const v4 = `${g[6]! >> 8}.${g[6]! & 255}.${g[7]! >> 8}.${g[7]! & 255}`;
    return isAllowedAddress(v4, policy);
  }
  return v6Global.check(canon, 'ipv6') && !v6Blocked.check(canon, 'ipv6');
}

const BLOCKED_SUFFIXES = ['.localhost', '.local', '.internal', '.localdomain', '.home.arpa', '.lan', '.intranet'];
const BLOCKED_NAMES = new Set(['localhost', 'metadata', 'instance-data', 'ip6-localhost', 'ip6-loopback']);

function bareHostname(url: URL): string {
  let h = url.hostname.toLowerCase();
  if (h.startsWith('[') && h.endsWith(']')) h = h.slice(1, -1);
  if (h.endsWith('.')) h = h.slice(0, -1);
  return h;
}

/** Turns what a person types into an absolute URL string. Bare hosts get https://. */
export function normalizeUserInput(input: string): string {
  const t = input.trim();
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(t)) return t;
  if (/^(javascript|data|file|about|chrome|chrome-extension|blob|view-source|mailto|tel|ws|wss|ftp):/i.test(t)) return t;
  return 'https://' + t;
}

export function checkUrlSyntax(raw: string, policy: NetPolicy): URL {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 2048) throw new NavigationBlockedError('Invalid URL');
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new NavigationBlockedError('Invalid URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new NavigationBlockedError('Only http and https addresses can be opened');
  }
  if (url.username || url.password) throw new NavigationBlockedError('Addresses with embedded credentials are not allowed');
  const host = bareHostname(url);
  if (!host) throw new NavigationBlockedError('Invalid URL');
  if (!isIP(host) && (BLOCKED_NAMES.has(host) || BLOCKED_SUFFIXES.some((s) => host.endsWith(s)))) {
    throw new NavigationBlockedError('This address points to a private or local network and is blocked');
  }
  const port = Number(url.port || (url.protocol === 'https:' ? 443 : 80));
  if (policy.allowedPorts && !policy.allowedPorts.includes(port)) {
    throw new NavigationBlockedError('This port is not allowed');
  }
  return url;
}

export const systemResolver: Resolver = async (hostname) => {
  const res = await dns.lookup(hostname, { all: true, verbatim: true });
  return res.map((r) => ({ address: r.address, family: r.family === 6 ? 6 : 4 }));
};

/**
 * Short-lived DNS cache. Results are still validated on every request, and the validated IP is what gets
 * connected to, so caching cannot weaken the rebinding defence; it only avoids a lookup per subresource.
 */
export function cachedResolver(inner: Resolver, ttlMs = 30_000, maxEntries = 500): Resolver {
  const cache = new Map<string, { exp: number; addrs: ResolvedAddress[] }>();
  return async (hostname) => {
    const now = Date.now();
    const hit = cache.get(hostname);
    if (hit && hit.exp > now) return hit.addrs;
    const addrs = await inner(hostname);
    if (cache.size >= maxEntries) cache.delete(cache.keys().next().value as string);
    cache.set(hostname, { exp: now + ttlMs, addrs });
    return addrs;
  };
}

/** Strict: input must already be an absolute URL. Validates syntax AND every resolved address. */
export async function validateUrl(raw: string, policy: NetPolicy, resolver: Resolver = systemResolver): Promise<ValidatedTarget> {
  const url = checkUrlSyntax(raw, policy);
  const hostname = bareHostname(url);
  const port = Number(url.port || (url.protocol === 'https:' ? 443 : 80));
  let addresses: ResolvedAddress[];
  const fam = isIP(hostname);
  if (fam) {
    addresses = [{ address: hostname, family: fam === 6 ? 6 : 4 }];
  } else {
    try {
      addresses = await resolver(hostname);
    } catch {
      throw new NavigationBlockedError('The address could not be resolved');
    }
  }
  if (addresses.length === 0) throw new NavigationBlockedError('The address could not be resolved');
  if (!addresses.every((a) => isAllowedAddress(a.address, policy))) {
    throw new NavigationBlockedError('This address points to a private or local network and is blocked');
  }
  return { url, hostname, port, addresses };
}

/** For text typed in the address bar. */
export function validateUserNavigation(input: string, policy: NetPolicy, resolver: Resolver = systemResolver) {
  return validateUrl(normalizeUserInput(input), policy, resolver);
}
