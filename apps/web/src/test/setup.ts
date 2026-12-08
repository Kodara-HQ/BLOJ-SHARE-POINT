import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach, vi } from 'vitest';

afterEach(() => cleanup());

// No real Socket.IO connections in component tests: a socket that never connects.
vi.mock('socket.io-client', () => {
  const socket = {
    connected: false,
    on: () => socket,
    off: () => socket,
    emit: () => socket,
    connect: () => socket,
    disconnect: () => socket,
    removeAllListeners: () => socket,
  };
  return { io: () => socket };
});
