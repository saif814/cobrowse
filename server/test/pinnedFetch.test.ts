import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { NavigationBlockedError, type NetPolicy, type Resolver } from '../src/security/netguard.js';
import { pinnedFetch, pinnedFetchFollow } from '../src/security/pinnedFetch.js';

let server: http.Server;
let port = 0;
const hits: { url: string; host: string; cookie?: string }[] = [];
const policy: NetPolicy = { allowedAddresses: ['127.0.0.1'], allowedPorts: null };
const opts = (resolver: Resolver, maxBytes = 1_000_000) => ({ policy, resolver, maxBytes, timeoutMs: 3000 });

beforeAll(async () => {
  server = http.createServer((req, res) => {
    hits.push({ url: req.url!, host: String(req.headers.host), cookie: req.headers.cookie });
    if (req.url === '/redir-internal') { res.writeHead(302, { location: 'http://10.0.0.9/x' }); return void res.end(); }
    if (req.url === '/redir-self') { res.writeHead(302, { location: '/final' }); return void res.end(); }
    if (req.url === '/redir-loop') { res.writeHead(302, { location: '/redir-loop' }); return void res.end(); }
    if (req.url === '/big') { res.writeHead(200); return void res.end('x'.repeat(10_000)); }
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('ok:' + req.url);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  port = (server.address() as AddressInfo).port;
});
afterAll(async () => { await new Promise((r) => server.close(r)); });

describe('pinnedFetch', () => {
  it('connects to the validated IP and resolves the hostname exactly once (DNS rebinding cannot flip it)', async () => {
    let calls = 0;
    // First answer is allowed; any later answer would be an internal IP. A rebinding attack needs a second lookup.
    const rebinding: Resolver = async () => (++calls === 1 ? [{ address: '127.0.0.1', family: 4 }] : [{ address: '10.0.0.5', family: 4 }]);
    hits.length = 0;
    const res = await pinnedFetch({ url: `http://rebind.test:${port}/hello`, method: 'GET', headers: {} }, opts(rebinding));
    expect(res.body.toString()).toBe('ok:/hello');
    expect(calls).toBe(1);
    expect(hits[0]!.host).toBe(`rebind.test:${port}`); // original Host preserved for virtual hosting
  });

  it('refuses to connect when validation fails (server is never contacted)', async () => {
    hits.length = 0;
    const strict: NetPolicy = { allowedAddresses: [], allowedPorts: null };
    await expect(pinnedFetch({ url: `http://127.0.0.1:${port}/x`, method: 'GET', headers: {} }, { ...opts(async () => []), policy: strict })).rejects.toThrow(NavigationBlockedError);
    await expect(pinnedFetch({ url: `http://sneaky.test:${port}/x`, method: 'GET', headers: {} }, { ...opts(async () => [{ address: '127.0.0.1', family: 4 }]), policy: strict })).rejects.toThrow(NavigationBlockedError);
    expect(hits).toHaveLength(0);
  });

  it('does not follow redirects itself', async () => {
    const res = await pinnedFetch({ url: `http://127.0.0.1:${port}/redir-internal`, method: 'GET', headers: {} }, opts(async () => []));
    expect(res.status).toBe(302);
    expect(res.headers['location']).toBe('http://10.0.0.9/x');
  });

  it('enforces the response size cap', async () => {
    await expect(pinnedFetch({ url: `http://127.0.0.1:${port}/big`, method: 'GET', headers: {} }, opts(async () => [], 1000))).rejects.toThrow('too large');
  });

  it('strips hop-by-hop request headers', async () => {
    const res = await pinnedFetch({ url: `http://127.0.0.1:${port}/h`, method: 'GET', headers: { Connection: 'keep-alive', 'X-Test': '1' } }, opts(async () => []));
    expect(res.status).toBe(200);
  });
});

describe('pinnedFetchFollow', () => {
  it('follows same-origin redirects', async () => {
    const res = await pinnedFetchFollow({ url: `http://127.0.0.1:${port}/redir-self`, method: 'GET', headers: {} }, opts(async () => []));
    expect(res.body.toString()).toBe('ok:/final');
  });
  it('re-validates each hop and blocks a redirect into a private range', async () => {
    await expect(pinnedFetchFollow({ url: `http://127.0.0.1:${port}/redir-internal`, method: 'GET', headers: {} }, opts(async () => []))).rejects.toThrow(NavigationBlockedError);
  });
  it('gives up on redirect loops', async () => {
    await expect(pinnedFetchFollow({ url: `http://127.0.0.1:${port}/redir-loop`, method: 'GET', headers: {} }, opts(async () => []))).rejects.toThrow('Too many redirects');
  });
});
