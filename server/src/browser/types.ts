export interface NavState {
  url: string;
  title: string;
  canGoBack: boolean;
  canGoForward: boolean;
  loading: boolean;
}

export type MouseInput =
  | { type: 'move'; x: number; y: number; buttons?: number; modifiers?: number }
  | { type: 'down' | 'up'; x: number; y: number; button: 'left' | 'middle' | 'right'; buttons?: number; clickCount?: number; modifiers?: number }
  | { type: 'wheel'; x: number; y: number; deltaX: number; deltaY: number; modifiers?: number };

export interface KeyInput {
  type: 'down' | 'up';
  key: string;
  modifiers?: number;
}

export interface Frame {
  jpeg: Buffer;
  width: number;
  height: number;
}

export interface SessionEvents {
  frame: [frame: Frame];
  nav: [nav: NavState];
  crash: [reason: string];
}

/** What RoomManager needs from a browser. BrowserSession implements it; tests use a fake. */
export interface BrowserSessionLike {
  start(): Promise<void>;
  close(): Promise<void>;
  goto(url: string): Promise<void>;
  back(): Promise<void>;
  forward(): Promise<void>;
  reload(): Promise<void>;
  mouse(ev: MouseInput): Promise<void>;
  key(ev: KeyInput): Promise<void>;
  readonly nav: NavState;
  on<K extends keyof SessionEvents>(event: K, cb: (...args: SessionEvents[K]) => void): unknown;
}
