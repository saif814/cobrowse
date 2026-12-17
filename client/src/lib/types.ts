export interface NavState {
  url: string;
  title: string;
  canGoBack: boolean;
  canGoForward: boolean;
  loading: boolean;
}
export interface Participant {
  id: string;
  name: string;
  role: 'host' | 'guest';
}
export interface RoomState {
  roomId: string;
  status: 'active' | 'host-away' | 'ended';
  hostName: string | null;
  participants: Participant[];
  participantCount: number;
  nav: NavState;
  viewport: { width: number; height: number };
}
export interface Ack {
  ok: boolean;
  error?: string;
  message?: string;
  [k: string]: unknown;
}
