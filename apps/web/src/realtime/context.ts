import { createContext, useContext } from 'react';
import type { Socket } from 'socket.io-client';

export type RealtimeStatus = 'connecting' | 'connected' | 'reconnecting';

export interface RealtimeValue {
  socket: Socket | null;
  status: RealtimeStatus;
}

export const RealtimeContext = createContext<RealtimeValue>({ socket: null, status: 'connecting' });

export const useRealtime = () => useContext(RealtimeContext);
