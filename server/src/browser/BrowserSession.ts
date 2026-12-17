/**
 * One isolated Chromium per room.
 *
 * Network model (defence in depth):
 *  1. EVERY http(s) request from the page is intercepted (context.route) and executed by the server through
 *     pinnedFetch(): validated IPs, pinned connection, size/time caps. The bytes are handed to Chromium with
 *     route.fulfill(), so Chromium itself never opens a socket for page content. Redirects are resolved here
 *     (see handleRoute) so every hop is re-validated.
 *  2. Anything that bypasses interception (WebSocket, WebRTC, prefetch, ...) hits a dead proxy:
 *     --proxy-server=<unused port> with loopback NOT bypassed, so even 127.0.0.1 fails. WebSockets are also
 *     closed by routeWebSocket. No remote-debugging port is opened; Playwright talks to Chromium over a pipe.
 *  3. Downloads, permissions, service workers, dialogs and popups are disabled/handled.
 */
import { EventEmitter } from 'node:events';
import { chromium, type Browser, type BrowserContext, type CDPSession, type Page, type Route } from 'playwright';
import type { Logger } from '../logger.js';
import { NavigationBlockedError, cachedResolver, systemResolver, type NetPolicy, type Resolver } from '../security/netguard.js';
import { createAgents, pinnedFetch, pinnedFetchFollow } from '../security/pinnedFetch.js';
import { classifyKey } from './keys.js';
import type { BrowserSessionLike, Frame, KeyInput, MouseInput, NavState, SessionEvents } from './types.js';

export interface BrowserSessionOptions {
  viewport: { width: number; height: number };
  screencast: { quality: number; maxFps: number };
  net: NetPolicy;
  resolver?: Resolver;
  maxResponseBytes: number;
  navTimeoutMs: number;
  noSandbox: boolean;
  chromiumPath?: string;
  logger: Logger;
  label?: string;
}

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

function messagePage(title: string, reason: string, url: string): string {
  return `<!doctype html><meta charset="utf-8"><title>${escapeHtml(title)}</title>
<style>body{font:16px system-ui,"Segoe UI",sans-serif;color:#1f2328;background:#f6f5f3;margin:0;display:grid;place-items:center;min-height:100vh}
main{max-width:520px;padding:32px}h1{font-size:20px;margin:0 0 8px}p{margin:0 0 12px;line-height:1.5;color:#57606a}code{word-break:break-all;font-size:13px}</style>
<main><h1>${escapeHtml(title)}</h1><p>${escapeHtml(reason)}</p><p><code>${escapeHtml(url)}</code></p></main>`;
}

const DROP_RESPONSE_HEADERS = new Set(['content-length', 'content-encoding', 'transfer-encoding', 'connection', 'keep-alive']);

function toFulfillHeaders(h: Record<string, string | string[]>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(h)) {
    const key = k.toLowerCase();
    if (DROP_RESPONSE_HEADERS.has(key)) continue;
    out[key] = Array.isArray(v) ? v.join(key === 'set-cookie' ? '\n' : ', ') : v;
  }
  return out;
}

export class BrowserSession extends EventEmitter implements BrowserSessionLike {
  private browser?: Browser;
  private context?: BrowserContext;
  private page?: Page;
  private cdp?: CDPSession;
  private closed = false;
  private loading = false;
  private lastNav: NavState = { url: '', title: '', canGoBack: false, canGoForward: false, loading: false };
  private navTimer: NodeJS.Timeout | null = null;
  private pollTimer: NodeJS.Timeout | null = null;
  private nextFrameAt = 0;
  private pendingFrameTimers = new Set<NodeJS.Timeout>();
  private readonly agents = createAgents();
  private readonly resolver: Resolver;
  private moveBusy = false;
  private pendingMove: MouseInput | null = null;
  private wheelBusy = false;
  private pendingWheel: { x: number; y: number; deltaX: number; deltaY: number; modifiers: number } | null = null;

  constructor(private readonly o: BrowserSessionOptions) {
    super();
    this.resolver = o.resolver ?? cachedResolver(systemResolver);
  }

  get nav(): NavState {
    return this.lastNav;
  }

  override on<K extends keyof SessionEvents>(event: K, cb: (...args: SessionEvents[K]) => void): this {
    return super.on(event, cb as (...a: unknown[]) => void);
  }

  async start(): Promise<void> {
    const { viewport, screencast } = this.o;
    this.browser = await chromium.launch({
      headless: true,
      executablePath: this.o.chromiumPath,
      chromiumSandbox: !this.o.noSandbox,
      handleSIGINT: false,
      handleSIGTERM: false,
      handleSIGHUP: false,
      args: [
        '--proxy-server=http://127.0.0.1:1',
        '--proxy-bypass-list=<-loopback>',
        '--host-resolver-rules=MAP * ~NOTFOUND',
        '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
        '--disable-quic',
        '--disable-extensions',
        '--disable-background-networking',
        '--disable-sync',
        '--disable-component-update',
        '--disable-dev-shm-usage',
        '--no-first-run',
        '--mute-audio',
        // A headless page can be treated as hidden and throttled, which shows up as random stalls.
        '--disable-background-timer-throttling',
        '--disable-renderer-backgrounding',
        '--disable-backgrounding-occluded-windows',
      ],
    });
    this.browser.on('disconnected', () => {
      if (!this.closed) this.emit('crash', 'browser-disconnected');
    });

    const major = this.browser.version().split('.')[0];
    this.context = await this.browser.newContext({
      viewport,
      acceptDownloads: false,
      serviceWorkers: 'block',
      permissions: [],
      locale: 'en-US',
      userAgent: `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`,
    });
    await this.context.route('**/*', (route) => this.handleRoute(route));
    await this.context.routeWebSocket(/.*/, (ws) => {
      void ws.close({ code: 1008, reason: 'WebSockets are disabled in shared sessions' });
    });
    this.page = await this.context.newPage();
    // Registered AFTER the main page exists, otherwise the main page itself would be treated as a popup.
    this.context.on('page', (p) => {
      if (p !== this.page) void this.handlePopup(p);
    });
    this.page.on('crash', () => !this.closed && this.emit('crash', 'page-crashed'));
    this.page.on('dialog', (d) => void d.dismiss().catch(() => {}));
    this.page.on('download', (d) => void d.cancel().catch(() => {}));
    this.page.on('framenavigated', (f) => {
      if (f === this.page!.mainFrame()) {
        this.loading = true;
        this.scheduleNav();
      }
    });
    this.page.on('domcontentloaded', () => {
      this.loading = false;
      this.scheduleNav();
    });
    this.page.on('load', () => {
      this.loading = false;
      this.scheduleNav();
    });

    this.cdp = await this.context.newCDPSession(this.page);
    this.cdp.on('Page.screencastFrame', (p) => this.onScreencastFrame(p));
    await this.cdp.send('Page.startScreencast', {
      format: 'jpeg',
      quality: screencast.quality,
      maxWidth: viewport.width,
      maxHeight: viewport.height,
      everyNthFrame: 1,
    });
    // Titles can change without a navigation event; cheap poll, emits only on change.
    this.pollTimer = setInterval(() => this.scheduleNav(), 2000);
    this.pollTimer.unref();
    this.o.logger.info('browser session started', { room: this.o.label, chromium: this.browser.version() });
  }

  /**
   * CDP only sends the next frame after the previous one is acked, and holds at most a couple in flight.
   * We delay the ack until the minimum frame interval has elapsed. That caps the frame rate AND bounds
   * memory: there are never more than a few frames (and timers) alive.
   */
  private onScreencastFrame(p: { data: string; sessionId: number; metadata: { deviceWidth?: number; deviceHeight?: number } }): void {
    if (this.closed) return;
    const minInterval = 1000 / this.o.screencast.maxFps;
    const now = Date.now();
    const at = Math.max(now, this.nextFrameAt);
    this.nextFrameAt = at + minInterval;
    const timer = setTimeout(() => {
      this.pendingFrameTimers.delete(timer);
      if (this.closed) return;
      try {
        const frame: Frame = {
          jpeg: Buffer.from(p.data, 'base64'),
          width: Math.round(p.metadata.deviceWidth || this.o.viewport.width),
          height: Math.round(p.metadata.deviceHeight || this.o.viewport.height),
        };
        this.emit('frame', frame);
      } finally {
        this.cdp?.send('Page.screencastFrameAck', { sessionId: p.sessionId }).catch(() => {});
      }
    }, at - now);
    this.pendingFrameTimers.add(timer);
  }

  private async handleRoute(route: Route): Promise<void> {
    const req = route.request();
    const url = req.url();
    let isNav = false;
    try {
      isNav = req.isNavigationRequest() && req.frame() === this.page?.mainFrame();
    } catch {
      /* detached frame */
    }
    const safe = <T>(p: Promise<T>) => p.catch(() => undefined);

    let scheme: string;
    try {
      scheme = new URL(url).protocol;
    } catch {
      return void safe(route.abort('blockedbyclient'));
    }
    if (scheme === 'data:' || scheme === 'blob:' || scheme === 'about:') {
      return void safe(isNav && scheme !== 'about:' ? route.abort('blockedbyclient') : route.continue());
    }
    if (scheme !== 'http:' && scheme !== 'https:') return void safe(route.abort('blockedbyclient'));

    try {
      const fetchOpts = { policy: this.o.net, resolver: this.resolver, maxBytes: this.o.maxResponseBytes, timeoutMs: this.o.navTimeoutMs, agents: this.agents };
      const pr = { url, method: req.method(), headers: await req.allHeaders(), body: req.postDataBuffer() };
      // Chromium does NOT route the follow-up request of a fulfilled 3xx back through us (observed; it goes to
      // the network, where the dead proxy stops it). So we never hand it a raw redirect:
      //  - navigations: answer with a page that location.replace()s to the target, which IS a fresh,
      //    intercepted navigation (validated again, address bar and relative URLs stay correct);
      //  - subresources: follow on the server, validating and pinning every hop.
      const res = isNav ? await pinnedFetch(pr, fetchOpts) : await pinnedFetchFollow(pr, fetchOpts);
      const loc = res.headers['location'];
      if (isNav && [301, 302, 303, 307, 308].includes(res.status) && typeof loc === 'string') {
        const target = new URL(loc, url);
        if (target.protocol !== 'http:' && target.protocol !== 'https:') throw new NavigationBlockedError('Only http and https addresses can be opened');
        const js = JSON.stringify(target.href).replace(/</g, '\\u003c');
        const headers = toFulfillHeaders(res.headers);
        delete headers['location'];
        delete headers['content-type'];
        return void safe(
          route.fulfill({
            status: 200,
            headers,
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><title></title><script>location.replace(${js})</script>`,
          }),
        );
      }
      const cd = res.headers['content-disposition'];
      if (typeof cd === 'string' && /^\s*attachment/i.test(cd)) {
        if (isNav) {
          return void safe(
            route.fulfill({ status: 403, contentType: 'text/html; charset=utf-8', body: messagePage('Downloads are disabled', 'Shared sessions cannot download files.', url) }),
          );
        }
        return void safe(route.abort('blockedbyclient'));
      }
      await safe(route.fulfill({ status: res.status, headers: toFulfillHeaders(res.headers), body: res.body }));
    } catch (err) {
      const blocked = err instanceof NavigationBlockedError;
      this.o.logger.warn(blocked ? 'blocked request' : 'request failed', {
        room: this.o.label,
        nav: isNav,
        reason: blocked ? err.reason : (err as Error).message,
      });
      if (isNav) {
        const title = blocked ? 'This page can’t be opened' : 'This page failed to load';
        const reason = blocked ? err.reason : 'The server could not be reached or took too long to respond.';
        await safe(route.fulfill({ status: blocked ? 403 : 502, contentType: 'text/html; charset=utf-8', body: messagePage(title, reason, url) }));
      } else {
        await safe(route.abort(blocked ? 'blockedbyclient' : 'failed'));
      }
    }
  }

  /** window.open / target=_blank: close the popup, load its URL in the shared tab instead. */
  private async handlePopup(p: Page): Promise<void> {
    let url = '';
    try {
      await p.waitForURL((u) => u.protocol !== 'about:', { timeout: 5000 });
      url = p.url();
    } catch {
      /* popup never navigated */
    }
    await p.close().catch(() => {});
    if (/^https?:/i.test(url) && !this.closed) await this.goto(url).catch(() => {});
  }

  private scheduleNav(): void {
    if (this.navTimer || this.closed) return;
    this.navTimer = setTimeout(async () => {
      this.navTimer = null;
      const n = await this.readNav().catch(() => null);
      if (!n || this.closed) return;
      if (JSON.stringify(n) !== JSON.stringify(this.lastNav)) {
        this.lastNav = n;
        this.emit('nav', n);
      }
    }, 40);
  }

  private async readNav(): Promise<NavState> {
    const h = await this.cdp!.send('Page.getNavigationHistory');
    const e = h.entries[h.currentIndex];
    const url = !e || e.url === 'about:blank' ? '' : e.url;
    return {
      url,
      title: e?.title ?? '',
      canGoBack: h.currentIndex > 0,
      canGoForward: h.currentIndex < h.entries.length - 1,
      loading: this.loading,
    };
  }

  async goto(url: string): Promise<void> {
    if (this.closed || !this.page) return;
    this.loading = true;
    this.scheduleNav();
    try {
      await this.page.goto(url, { waitUntil: 'domcontentloaded', timeout: this.o.navTimeoutMs });
    } catch (e) {
      this.o.logger.debug('goto ended with error', { room: this.o.label, error: (e as Error).message });
    }
    this.loading = false;
    this.scheduleNav();
  }

  async back(): Promise<void> {
    await this.page?.goBack({ waitUntil: 'domcontentloaded', timeout: this.o.navTimeoutMs }).catch(() => {});
  }
  async forward(): Promise<void> {
    await this.page?.goForward({ waitUntil: 'domcontentloaded', timeout: this.o.navTimeoutMs }).catch(() => {});
  }
  async reload(): Promise<void> {
    await this.page?.reload({ waitUntil: 'domcontentloaded', timeout: this.o.navTimeoutMs }).catch(() => {});
  }

  /**
   * x/y are normalised 0..1 so the host's CSS size, zoom or window resizes never matter.
   * Moves and wheel are coalesced: if the page is busy and a dispatch is still in flight, only the newest
   * move (and the SUM of wheel deltas) is kept, instead of replaying a backlog of stale events later.
   */
  async mouse(ev: MouseInput): Promise<void> {
    if (this.closed || !this.cdp) return;
    if (ev.type === 'move') {
      if (this.moveBusy) { this.pendingMove = ev; return; }
      this.moveBusy = true;
      try { await this.dispatchMouse(ev); }
      finally {
        this.moveBusy = false;
        const next = this.pendingMove;
        this.pendingMove = null;
        if (next) void this.mouse(next);
      }
      return;
    }
    if (ev.type === 'wheel') {
      if (this.wheelBusy) {
        const p = this.pendingWheel;
        this.pendingWheel = { x: ev.x, y: ev.y, deltaX: (p?.deltaX ?? 0) + ev.deltaX, deltaY: (p?.deltaY ?? 0) + ev.deltaY, modifiers: ev.modifiers ?? 0 };
        return;
      }
      this.wheelBusy = true;
      try { await this.dispatchMouse(ev); }
      finally {
        this.wheelBusy = false;
        const n = this.pendingWheel;
        this.pendingWheel = null;
        if (n) void this.mouse({ type: 'wheel', ...n });
      }
      return;
    }
    await this.dispatchMouse(ev); // clicks are never dropped or merged
  }

  private async dispatchMouse(ev: MouseInput): Promise<void> {
    if (this.closed || !this.cdp) return;
    const x = Math.round(Math.min(1, Math.max(0, ev.x)) * (this.o.viewport.width - 1));
    const y = Math.round(Math.min(1, Math.max(0, ev.y)) * (this.o.viewport.height - 1));
    const modifiers = ev.modifiers ?? 0;
    switch (ev.type) {
      case 'move':
        await this.cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, buttons: ev.buttons ?? 0, modifiers });
        break;
      case 'down':
      case 'up':
        await this.cdp.send('Input.dispatchMouseEvent', {
          type: ev.type === 'down' ? 'mousePressed' : 'mouseReleased',
          x, y, button: ev.button, buttons: ev.buttons ?? 0, clickCount: ev.clickCount ?? 1, modifiers,
        });
        break;
      case 'wheel':
        await this.cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: ev.deltaX, deltaY: ev.deltaY, modifiers });
        break;
    }
  }

  /**
   * Keys go through Playwright's keyboard, which emits CDP Input.dispatchKeyEvent with the correct
   * virtual-key codes (hand-rolling that table is error-prone). Non-ASCII characters are inserted as text.
   */
  async key(ev: KeyInput): Promise<void> {
    if (this.closed || !this.page) return;
    const kind = classifyKey(ev.key);
    if (!kind) return;
    const kb = this.page.keyboard;
    try {
      if (kind === 'named') {
        await (ev.type === 'down' ? kb.down(ev.key) : kb.up(ev.key));
        return;
      }
      const cp = ev.key.codePointAt(0)!;
      const ascii = ev.key.length === 1 && cp >= 32 && cp <= 126;
      const shortcut = ((ev.modifiers ?? 0) & (1 | 2 | 4)) !== 0; // alt | ctrl | meta
      if (ascii || shortcut) await (ev.type === 'down' ? kb.down(ev.key) : kb.up(ev.key));
      else if (ev.type === 'down') await kb.insertText(ev.key);
    } catch (e) {
      this.o.logger.debug('key dispatch failed', { room: this.o.label, error: (e as Error).message });
    }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    if (this.navTimer) clearTimeout(this.navTimer);
    if (this.pollTimer) clearInterval(this.pollTimer);
    for (const t of this.pendingFrameTimers) clearTimeout(t);
    this.pendingFrameTimers.clear();
    const withTimeout = (p: Promise<unknown> | undefined) =>
      p ? Promise.race([p.catch(() => {}), new Promise((r) => setTimeout(r, 5000).unref())]) : Promise.resolve();
    await withTimeout(this.cdp?.send('Page.stopScreencast'));
    await withTimeout(this.context?.close());
    await withTimeout(this.browser?.close());
    this.agents.http.destroy();
    this.agents.https.destroy();
    this.removeAllListeners();
    this.o.logger.info('browser session closed', { room: this.o.label });
  }
}