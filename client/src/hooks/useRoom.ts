import { useCallback, useEffect, useRef, useState } from 'react';
import { io, type Socket } from 'socket.io-client';
import type { Ack, RoomState } from '../lib/types';

export type ConnStatus = 'connecting' | 'connected' | 'reconnecting' | 'ended' | 'error';

interface Options {
  room: string;
  name: string;
  hostToken?: string;
}

const SERVER_URL = (import.meta.env.VITE_SERVER_URL as string | undefined) || undefined;

export function useRoom({ room, name, hostToken }: Options) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const socketRef = useRef<Socket | null>(null);
  const [status, setStatus] = useState<ConnStatus>('connecting');
  const [role, setRole] = useState<'host' | 'guest' | null>(null);
  const [youId, setYouId] = useState<string | undefined>();
  const [state, setState] = useState<RoomState | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [hasFrame, setHasFrame] = useState(false);

  useEffect(() => {
    let alive = true; // ignore events from sockets that React StrictMode / navigation already tore down
    let latest = 0;
    const socket = io(SERVER_URL, { transports: ['websocket'], reconnectionDelayMax: 3000 });
    socketRef.current = socket;

    const join = () =>
      socket.emit('room:join', { room, name, ...(hostToken ? { hostToken } : {}) }, (r: Ack) => {
        if (!alive) return;
        if (r.ok) {
          setRole(r.role as 'host' | 'guest');
          setYouId(r.participantId as string);
          setState(r.state as RoomState);
          setStatus('connected');
          setMessage(null);
        } else {
          setMessage(r.message ?? 'Could not join the room.');
          setStatus(r.error === 'ended' || r.error === 'not_found' ? 'ended' : 'error');
          socket.disconnect();
        }
      });

    socket.on('connect', join);
    socket.on('disconnect', (reason) => {
      if (!alive) return;
      if (reason === 'io client disconnect') return;
      // 'io server disconnect' also arrives after room:ended / room:replaced, which set their own status first.
      setStatus((s) => (s === 'ended' || s === 'error' ? s : reason === 'io server disconnect' ? 'error' : 'reconnecting'));
    });
    socket.io.on('reconnect_attempt', () => alive && setStatus((s) => (s === 'ended' || s === 'error' ? s : 'reconnecting')));
    socket.on('room:state', (s: RoomState) => alive && setState(s));
    socket.on('room:ended', (p: { reason: string }) => {
      if (!alive) return;
      setMessage(
        p.reason === 'host-ended' ? 'The host ended this session.'
        : p.reason === 'host-left' ? 'The host did not return, so the session was closed.'
        : p.reason === 'expired' || p.reason === 'idle' ? 'This session expired.'
        : 'This session has ended.',
      );
      setStatus('ended');
      socket.disconnect();
    });
    socket.on('room:replaced', () => {
      if (!alive) return;
      setMessage('You opened this room in another tab, which now has control.');
      setStatus('ended');
      socket.disconnect();
    });

    // Draw only the newest frame: if decoding falls behind, older frames are dropped instead of queued.
    socket.on('frame', async (f: { width: number; height: number; jpeg: ArrayBuffer }) => {
      const id = ++latest;
      let bmp: ImageBitmap;
      try {
        bmp = await createImageBitmap(new Blob([f.jpeg], { type: 'image/jpeg' }));
      } catch {
        return;
      }
      const c = canvasRef.current;
      if (!alive || id !== latest || !c) return bmp.close();
      if (c.width !== f.width || c.height !== f.height) {
        c.width = f.width;
        c.height = f.height;
      }
      c.getContext('2d')?.drawImage(bmp, 0, 0);
      bmp.close();
      setHasFrame(true);
    });

    return () => {
      alive = false;
      socket.removeAllListeners();
      socket.disconnect();
    };
  }, [room, name, hostToken]);

  /** Fire-and-forget, lossy (mouse moves, wheel, keys). The server enforces host-only regardless. */
  const send = useCallback((event: string, payload: unknown) => {
    socketRef.current?.volatile.emit(event, payload);
  }, []);

  /** Request with acknowledgement (navigation, ending the session). */
  const request = useCallback(
    (event: string, payload: unknown = {}) =>
      new Promise<Ack>((resolve) => {
        const s = socketRef.current;
        if (!s || !s.connected) return resolve({ ok: false, message: 'Not connected.' });
        const t = setTimeout(() => resolve({ ok: false, message: 'The server did not respond.' }), 10_000);
        s.emit(event, payload, (r: Ack) => {
          clearTimeout(t);
          resolve(r);
        });
      }),
    [],
  );

  return { canvasRef, status, role, youId, state, message, hasFrame, send, request };
}
