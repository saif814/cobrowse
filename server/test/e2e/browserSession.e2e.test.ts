/**
 * Drives a REAL Chromium through BrowserSession against a local fixture site.
 * The fixture lives on 127.0.0.1, which is exempted via policy.allowedAddresses; everything else
 * (127.0.0.2, 10.x, 169.254.x, names resolving to private IPs) stays blocked, which is what the tests probe.
 */
import http from 'node:http';
import zlib from 'node:zlib';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BrowserSession } from '../../src/browser/BrowserSession.js';
import type { Frame, NavState } from '../../src/browser/types.js';
import { silentLogger } from '../../src/logger.js';
import type { Resolver } from '../../src/security/netguard.js';

let server: http.Server;
let port = 0;
let session: BrowserSession;
const seenHosts: string[] = [];
const wsAttempts: string[] = [];
let lastCookieHeader = '';
const frames: Frame[] = [];
let nav: NavState = { url: '', title: '', canGoBack: false, canGoForward: false, loading: false };

const resolver: Resolver = async (h) => {
  if (h === 'site.test') return [{ address: '127.0.0.1', family: 4 }];
  if (h === 'evil.test') return [{ address: '10.0.0.5', family: 4 }];
  throw new Error('NXDOMAIN');
};

const page = () => (session as unknown as { page: import('playwright').Page }).page;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitFor<T>(fn: () => Promise<T> | T, ms = 8000): Promise<T> {
  const end = Date.now() + ms;
  let last: unknown;
  while (Date.now() < end) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (e) {
      last = e;
    }
    await sleep(50);
  }
  throw new Error('waitFor timed out' + (last ? `: ${(last as Error).message}` : ''));
}
const url = (p: string) => `http://127.0.0.1:${port}${p}`;
const text = () => page().evaluate(() => document.body.innerText);

async function clickSelector(sel: string) {
  const r = await page().evaluate((s) => {
    const b = document.querySelector(s)!.getBoundingClientRect();
    return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  }, sel);
  const nx = r.x / 1279, ny = r.y / 719;
  await session.mouse({ type: 'move', x: nx, y: ny });
  await session.mouse({ type: 'down', x: nx, y: ny, button: 'left', buttons: 1, clickCount: 1 });
  await session.mouse({ type: 'up', x: nx, y: ny, button: 'left', buttons: 0, clickCount: 1 });
}
async function type(s: string) {
  for (const ch of s) {
    await session.key({ type: 'down', key: ch });
    await session.key({ type: 'up', key: ch });
  }
}

beforeAll(async () => {
  server = http.createServer((req, res) => {
    seenHosts.push(String(req.headers.host));
    const u = new URL(req.url!, 'http://x');
    const html = (b: string, extra: Record<string, string> = {}) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...extra });
      res.end(b);
    };
    switch (u.pathname) {
      case '/':
        return html(`<title>Home</title><body style="margin:0"><a id="next" href="/page2" style="display:block;margin:40px">Go to page two</a>
          <button id="btn" onclick="document.title='clicked'" style="margin:40px">Click me</button>
          <input id="box" style="margin:40px;width:300px">
          <a id="pop" href="/page2" target="_blank" style="display:block;margin:40px">Open in new tab</a>
          <div style="height:5000px"></div></body>`);
      case '/sub-redir':
        return html(`<title>x</title><script>
          const add = (t) => { document.title += ' ' + t; };
          fetch('/redir').then(() => add('redir-OPEN'), () => add('redir-blocked'));
          fetch('/redir-ok').then(r => r.text()).then(t => add(t.includes('Page two') ? 'redir-followed' : 'redir-wrong'), () => add('redir-ok-failed'));
        </script>`);
      case '/page2': return html('<title>Page Two</title><h1>Page two</h1>');
      case '/redir': res.writeHead(302, { location: `http://127.0.0.2:${port}/secret` }); return void res.end();
      case '/redir-ok': res.writeHead(302, { location: '/page2' }); return void res.end();
      case '/sub':
        return html(`<title>sub</title><script>
          const add = (t) => { document.title += ' ' + t; };
          const img = new Image(); img.onerror = () => add('img-blocked'); img.src = 'http://10.0.0.1/x.png';
          fetch('http://169.254.169.254/latest/meta-data/').then(() => add('fetch-OPEN'), () => add('fetch-blocked'));
          try { const ws = new WebSocket('ws://127.0.0.1:${port}/ws'); ws.onopen = () => add('ws-OPEN'); ws.onclose = () => add('ws-closed'); } catch { add('ws-threw'); }
        </script>`);
      case '/cookie-set': return html('<h1>set</h1>', { 'set-cookie': ['c1=one; Path=/', 'c2=two; Path=/'] as unknown as string });
      case '/cookie-check': lastCookieHeader = String(req.headers.cookie ?? ''); return html(`<h1>cookies: ${lastCookieHeader}</h1>`);
      case '/download': res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-disposition': 'attachment; filename=x.bin' }); return void res.end('bin');
      case '/gzip': res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-encoding': 'gzip' }); return void res.end(zlib.gzipSync('<h1>gzip-decoded</h1>'));
      default: res.writeHead(404); res.end('nf');
    }
  });
  server.on('upgrade', (req, socket) => { wsAttempts.push(String(req.url)); socket.destroy(); });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  port = (server.address() as AddressInfo).port;

  session = new BrowserSession({
    viewport: { width: 1280, height: 720 },
    screencast: { quality: 60, maxFps: 20 },
    net: { allowedAddresses: ['127.0.0.1'], allowedPorts: null },
    resolver,
    maxResponseBytes: 5_000_000,
    navTimeoutMs: 15000,
    noSandbox: true, // this sandbox runs as root; not needed on a normal Windows/Linux desktop
    logger: silentLogger,
    label: 'e2e',
  });
  session.on('frame', (f) => { frames.push(f); if (frames.length > 50) frames.shift(); });
  session.on('nav', (n) => (nav = n));
  await session.start();
});

afterAll(async () => {
  const browser = (session as unknown as { browser: import('playwright').Browser }).browser;
  await session.close();
  expect(browser.isConnected()).toBe(false);
  await new Promise((r) => server.close(r));
});

describe('BrowserSession with real Chromium', () => {
  it('streams JPEG frames at the configured viewport size', async () => {
    await session.goto(url('/'));
    await waitFor(() => frames.length > 0);
    const f = frames[frames.length - 1]!;
    expect(f.jpeg[0]).toBe(0xff);
    expect(f.jpeg[1]).toBe(0xd8);
    expect(f.width).toBe(1280);
    expect(f.height).toBe(720);
  });

  it('keeps frame rate bounded by maxFps', async () => {
    const before = frames.length;
    const t0 = Date.now();
    // Force continuous repaints for ~1s.
    await page().evaluate(() => { let i = 0; const t = setInterval(() => { document.body.style.background = `hsl(${i++ * 20},50%,90%)`; if (i > 100) clearInterval(t); }, 8); });
    await sleep(1000);
    const rate = (frames.length - before) / ((Date.now() - t0) / 1000);
    expect(rate).toBeLessThan(26); // maxFps=20 plus timer slack
    expect(rate).toBeGreaterThan(3);
  });

  it('reports navigation state', async () => {
    await session.goto(url('/'));
    await waitFor(() => nav.url === url('/') && nav.title === 'Home');
    expect(nav.canGoBack === false || nav.canGoBack === true).toBe(true);
  });

  it('forwards mouse clicks using normalised coordinates', async () => {
    await clickSelector('#btn');
    expect(await waitFor(async () => (await page().title()) === 'clicked')).toBe(true);
  });

  it('follows links, then Back and Forward update navigation state', async () => {
    await session.goto(url('/'));
    await waitFor(() => nav.url === url('/'));
    await clickSelector('#next');
    await waitFor(() => nav.url === url('/page2') && nav.title === 'Page Two');
    expect(nav.canGoBack).toBe(true);
    await session.back();
    await waitFor(() => nav.url === url('/') && nav.canGoForward);
    await session.forward();
    await waitFor(() => nav.url === url('/page2'));
  });

  it('forwards wheel scrolling', async () => {
    await session.goto(url('/'));
    await waitFor(() => nav.url === url('/') && nav.title === 'Home');
    await session.mouse({ type: 'wheel', x: 0.5, y: 0.5, deltaX: 0, deltaY: 400 });
    expect(await waitFor(async () => (await page().evaluate(() => window.scrollY)) > 100)).toBe(true);
  });

  it('forwards keyboard input including space, backspace and non-ASCII text', async () => {
    await session.goto(url('/'));
    await waitFor(() => nav.title === 'Home' && nav.url === url('/'));
    await clickSelector('#box');
    await type('hi therex');
    await session.key({ type: 'down', key: 'Backspace' });
    await session.key({ type: 'up', key: 'Backspace' });
    await type('é');
    await waitFor(async () => (await page().inputValue('#box')) === 'hi thereé');
    expect(await page().inputValue('#box')).toBe('hi thereé');
  });

  it('ignores keys outside the allow-list', async () => {
    await session.goto(url('/'));
    await waitFor(() => nav.title === 'Home' && nav.url === url('/'));
    await clickSelector('#box');
    await session.key({ type: 'down', key: 'F13' });
    await session.key({ type: 'down', key: 'NotAKey' });
    expect(await page().inputValue('#box')).toBe('');
  });

  it('opens target=_blank links in the shared tab instead of a new tab', async () => {
    await session.goto(url('/'));
    await waitFor(() => nav.title === 'Home' && nav.url === url('/'));
    await clickSelector('#pop');
    await waitFor(() => nav.url === url('/page2'));
    expect(page().context().pages().length).toBe(1);
  });

  it('follows same-site redirects (each hop re-enters the interceptor)', async () => {
    await session.goto(url('/redir-ok'));
    await waitFor(async () => (await text()).includes('Page two'));
    expect(page().url()).toBe(url('/page2'));
  });

  it('BLOCKS a redirect to a non-allowed address and never contacts it', async () => {
    seenHosts.length = 0;
    await session.goto(url('/redir'));
    await waitFor(async () => (await text()).includes('can’t be opened'));
    expect(seenHosts.some((h) => h.startsWith('127.0.0.2'))).toBe(false);
  });

  it('follows subresource redirects server-side but blocks ones into forbidden ranges', async () => {
    await session.goto(url('/sub-redir'));
    const t = await waitFor(async () => {
      const x = await page().title();
      return x.includes('redir-blocked') && x.includes('redir-followed') ? x : '';
    });
    expect(t.includes('OPEN')).toBe(false);
  });

  it('BLOCKS navigation to a hostname that resolves to a private IP', async () => {
    await session.goto(`http://evil.test:${port}/`);
    await waitFor(async () => (await text()).includes('can’t be opened'));
  });

  it('BLOCKS subresources, fetch() and WebSockets to internal targets', async () => {
    wsAttempts.length = 0;
    await session.goto(url('/sub'));
    const title = await waitFor(async () => {
      const t = await page().title();
      return t.includes('img-blocked') && t.includes('fetch-blocked') && t.includes('ws-closed') ? t : '';
    });
    expect(title).toMatch(/img-blocked/);
    expect(title.includes('OPEN')).toBe(false);
    expect(wsAttempts).toHaveLength(0);
  });

  it('round-trips cookies through the interceptor', async () => {
    await session.goto(url('/cookie-set'));
    await waitFor(async () => (await text()).includes('set'));
    await session.goto(url('/cookie-check'));
    await waitFor(async () => (await text()).includes('c1=one'));
    expect(lastCookieHeader).toMatch(/c2=two/);
  });

  it('refuses downloads', async () => {
    await session.goto(url('/download'));
    await waitFor(async () => (await text()).includes('Downloads are disabled'));
  });

  it('decodes compressed responses', async () => {
    await session.goto(url('/gzip'));
    await waitFor(async () => (await text()).includes('gzip-decoded'));
  });

  it('page scripts cannot reach file: URLs', async () => {
    const r = await page().evaluate(() => fetch('file:///etc/passwd').then(() => 'open', () => 'blocked'));
    expect(r).toBe('blocked');
  });
});
