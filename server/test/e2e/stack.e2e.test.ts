/**
 * Full-stack acceptance test: real Express + Socket.IO + real Chromium, one host and several guests.
 * Mirrors the acceptance workflow: create room, join by code, host navigates, everyone sees the same state and
 * frames, guests are rejected, bad input is rejected, host reconnects, session ends and browser is torn down.
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { io as connect, type Socket } from 'socket.io-client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BrowserSession } from '../../src/browser/BrowserSession.js';
import { loadConfig } from '../../src/config.js';
import { silentLogger } from '../../src/logger.js';
import { buildServer } from '../../src/server.js';

let fixture: http.Server;
let fixturePort = 0;
let app: ReturnType<typeof buildServer>;
let base = '';
const sessions: BrowserSession[] = [];
const sockets: Socket[] = [];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(fn: () => T | undefined | false, ms = 10000): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = fn(); if (v) return v; await sleep(25); }
  throw new Error('until() timed out');
}
const ack = (s: Socket, event: string, payload?: unknown) =>
  new Promise<Record<string, any>>((res, rej) => {
    const t = setTimeout(() => rej(new Error(`ack timeout for ${event}`)), 8000);
    s.emit(event, payload ?? {}, (r: Record<string, any>) => { clearTimeout(t); res(r); });
  });

interface Client { socket: Socket; frames: number; state: any; ended: boolean; replaced: boolean }
function client(): Client {
  const socket = connect(base, { transports: ['websocket'], forceNew: true, reconnection: false });
  const c: Client = { socket, frames: 0, state: null, ended: false, replaced: false };
  socket.on('frame', () => c.frames++);
  socket.on('room:state', (s) => (c.state = s));
  socket.on('room:ended', () => (c.ended = true));
  socket.on('room:replaced', () => (c.replaced = true));
  sockets.push(socket);
  return c;
}
async function connected(c: Client) { await until(() => c.socket.connected); return c; }
const fx = (p: string) => `http://127.0.0.1:${fixturePort}${p}`;

beforeAll(async () => {
  fixture = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(req.url === '/page2' ? '<title>Two</title><h1>two</h1>' : '<title>One</title><a href="/page2">next</a><div style="height:4000px"></div>');
  });
  await new Promise<void>((r) => fixture.listen(0, '127.0.0.1', r));
  fixturePort = (fixture.address() as AddressInfo).port;

  const config = loadConfig({
    ALLOWED_ADDRESSES: '127.0.0.1', ALLOWED_PORTS: '*', CHROMIUM_NO_SANDBOX: 'true',
    HOST_GRACE_MS: '1500', SWEEP_INTERVAL_MS: '100', MAX_ROOMS: '3', MAX_PARTICIPANTS_PER_ROOM: '5',
  });
  app = buildServer(config, silentLogger, {
    sessionFactory: () => {
      const s = new BrowserSession({
        viewport: config.viewport, screencast: config.screencast, net: config.net, maxResponseBytes: config.maxResponseBytes,
        navTimeoutMs: config.navTimeoutMs, noSandbox: true, logger: silentLogger,
      });
      sessions.push(s);
      return s;
    },
  });
  await new Promise<void>((r) => app.httpServer.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(app.httpServer.address() as AddressInfo).port}`;
});

afterAll(async () => {
  for (const s of sockets) s.close();
  await app.shutdown();
  await new Promise((r) => fixture.close(r));
});

async function createRoom() {
  const r = await fetch(`${base}/api/rooms`, { method: 'POST' });
  expect(r.status).toBe(201);
  return (await r.json()) as { roomId: string; code: string; hostToken: string };
}

describe('CoBrowse full stack', () => {
  let room: Awaited<ReturnType<typeof createRoom>>;
  let host: Client, g1: Client, g2: Client;

  it('creates a room and resolves it by id and by code; rejects invalid codes', async () => {
    room = await createRoom();
    expect(room.hostToken.length).toBeGreaterThan(40);
    const byCode = await (await fetch(`${base}/api/rooms/lookup?room=${room.code}`)).json() as any;
    expect(byCode.found).toBe(true);
    expect(byCode.roomId).toBe(room.roomId);
    expect(JSON.stringify(byCode).includes(room.hostToken)).toBe(false);
    expect((await fetch(`${base}/api/rooms/lookup?room=ZZZZ-ZZZZ`)).status).toBe(404);
    expect((await fetch(`${base}/api/rooms/lookup?room=../../etc`)).status).toBe(400);
  });

  it('host and two guests join; everyone sees the same participant list; no credentials leak', async () => {
    host = await connected(client());
    const h = await ack(host.socket, 'room:join', { room: room.roomId, name: 'Hana', hostToken: room.hostToken });
    expect(h.ok).toBe(true);
    expect(h.role).toBe('host');

    g1 = await connected(client());
    g2 = await connected(client());
    const a = await ack(g1.socket, 'room:join', { room: room.code, name: 'Gus' });
    const b = await ack(g2.socket, 'room:join', { room: room.roomId, name: 'Gia' });
    expect(a.role).toBe('guest');
    expect(b.role).toBe('guest');
    expect(JSON.stringify(a).includes(room.hostToken)).toBe(false);

    await until(() => host.state?.participantCount === 3 && g1.state?.participantCount === 3 && g2.state?.participantCount === 3);
    expect(g2.state.hostName).toBe('Hana');
    expect(g2.state.participants.map((p: any) => p.role).sort()).toEqual(['guest', 'guest', 'host']);
    for (const c of [host, g1, g2]) expect(JSON.stringify(c.state).includes(room.hostToken)).toBe(false);
  });

  it('a wrong host token is refused', async () => {
    const x = await connected(client());
    const r = await ack(x.socket, 'room:join', { room: room.roomId, name: 'Mallory', hostToken: 'x'.repeat(43) });
    expect(r.ok).toBe(false);
    expect(r.error).toBe('forbidden');
  });

  it('host navigation reaches every participant: same URL, same frames', async () => {
    const f0 = [host.frames, g1.frames, g2.frames];
    const r = await ack(host.socket, 'nav:goto', { url: fx('/') });
    expect(r.ok).toBe(true);
    await until(() => [host, g1, g2].every((c) => c.state?.nav.url === fx('/') && c.state.nav.title === 'One'));
    await until(() => host.frames > f0[0]! && g1.frames > f0[1]! && g2.frames > f0[2]!);
  });

  it('host scroll and clicks propagate; Back/Forward synchronise', async () => {
    await ack(host.socket, 'input:mouse', { type: 'wheel', x: 0.5, y: 0.5, deltaX: 0, deltaY: 500 });
    const scrollY = () => (sessions[0] as any).page.evaluate(() => window.scrollY) as Promise<number>;
    for (let i = 0; i < 100 && (await scrollY()) <= 100; i++) await sleep(50);
    expect(await scrollY()).toBeGreaterThan(100);

    await ack(host.socket, 'nav:goto', { url: fx('/page2') });
    await until(() => [host, g1, g2].every((c) => c.state?.nav.url === fx('/page2')));
    await ack(host.socket, 'nav:back');
    await until(() => [host, g1, g2].every((c) => c.state?.nav.url === fx('/') && c.state.nav.canGoForward));
    await ack(host.socket, 'nav:forward');
    await until(() => [host, g1, g2].every((c) => c.state?.nav.url === fx('/page2')));
  });

  it('guests are REJECTED by the backend for every control event, and nothing changes', async () => {
    const before = host.state.nav.url;
    const events: [string, unknown][] = [
      ['nav:goto', { url: fx('/') }], ['nav:back', {}], ['nav:forward', {}], ['nav:reload', {}],
      ['input:mouse', { type: 'move', x: 0.1, y: 0.1 }], ['input:key', { type: 'down', key: 'a' }], ['room:end', {}],
    ];
    for (const [ev, payload] of events) {
      const r = await ack(g1.socket, ev, payload);
      expect(r.ok).toBe(false);
      expect(r.error).toBe('forbidden');
    }
    await sleep(300);
    expect(host.state.nav.url).toBe(before);
    expect(g1.ended).toBe(false);
  });

  it('refuses SSRF targets and bad schemes from the host', async () => {
    for (const url of ['http://169.254.169.254/latest/meta-data/', 'http://localhost:3001/', 'http://10.0.0.1/', 'javascript:alert(1)', 'file:///etc/passwd', 'http://[::1]/']) {
      await sleep(1100); // navigation rate limit
      const r = await ack(host.socket, 'nav:goto', { url });
      expect(r.ok).toBe(false);
      expect(r.error).toBe('blocked');
    }
  });

  it('rejects invalid payloads without crashing the server', async () => {
    for (const [ev, payload] of [['input:mouse', { type: 'move', x: 5, y: 0 }], ['input:key', { type: 'down', key: 'NotAKey' }], ['nav:goto', { url: 42 }], ['room:join', { room: '!!', name: 'x' }]] as const) {
      const r = await ack(host.socket, ev, payload);
      expect(r.ok).toBe(false);
      expect(r.error).toBe('invalid_payload');
    }
    expect((await ack(host.socket, 'nav:reload')).ok).toBe(true);
  });

  it('drops connections that send oversized messages', async () => {
    const x = await connected(client());
    let closed = false;
    x.socket.on('disconnect', () => (closed = true));
    x.socket.emit('nav:goto', { url: 'a'.repeat(40_000) });
    await until(() => closed);
  });

  it('host reconnects with the token and takes over; the old tab is displaced', async () => {
    const tab2 = await connected(client());
    const r = await ack(tab2.socket, 'room:join', { room: room.roomId, name: 'Hana', hostToken: room.hostToken });
    expect(r.ok).toBe(true);
    await until(() => host.replaced);
    await until(() => !host.socket.connected);
    expect((await ack(tab2.socket, 'nav:reload')).ok).toBe(true);
    await until(() => g1.state?.participantCount === 3);
    host = tab2;
  });

  it('host disconnect keeps the room for guests during the grace period, then ends it and cleans up the browser', async () => {
    const browser = (sessions[0] as any).browser;
    host.socket.close();
    await until(() => g1.state?.status === 'host-away');
    await until(() => g1.ended && g2.ended, 8000);
    expect(app.manager.roomCount).toBe(0);
    await until(() => !browser.isConnected(), 8000); expect(browser.isConnected()).toBe(false);
  });

  it('refuses joins after the session ended', async () => {
    const x = await connected(client());
    const r = await ack(x.socket, 'room:join', { room: room.code, name: 'Late' });
    expect(r.ok).toBe(false);
    expect(r.error).toBe('ended');
    const lookup = (await (await fetch(`${base}/api/rooms/lookup?room=${room.roomId}`)).json()) as any;
    expect(lookup.ended).toBe(true);
  });

  it('host can end the session explicitly; everyone is disconnected and the browser is gone', async () => {
    const r = await createRoom();
    const h = await connected(client());
    const g = await connected(client());
    await ack(h.socket, 'room:join', { room: r.roomId, name: 'H', hostToken: r.hostToken });
    await ack(g.socket, 'room:join', { room: r.code, name: 'G' });
    const browser = (sessions[sessions.length - 1] as any).browser;
    expect((await ack(h.socket, 'room:end')).ok).toBe(true);
    await until(() => g.ended);
    await until(() => !g.socket.connected);
    expect(app.manager.roomCount).toBe(0);
    await until(() => !browser.isConnected());
  });

  it('enforces the room capacity', async () => {
    const rooms = await Promise.all([createRoom(), createRoom(), createRoom()]);
    const r = await fetch(`${base}/api/rooms`, { method: 'POST' });
    expect([503, 429]).toContain(r.status);
    for (const x of rooms) await app.manager.endRoom(x.roomId, 'test-cleanup');
  });
});
