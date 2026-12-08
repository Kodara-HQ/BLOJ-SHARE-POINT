import type { DefaultEventsMap, Server } from 'socket.io';

/** Rooms: one per user (`user:<id>`) and one per document someone has open (`doc:<uuid>`). */
export const userRoom = (userId: number) => `user:${userId}`;
export const docRoom = (uuid: string) => `doc:${uuid}`;

export interface SocketData {
  userId: number;
  familyId: string;
  /** Access-token expiry, seconds since epoch. */
  exp: number;
}

/**
 * Server → browser push (docs/04 §4). Built with the context and attached to the Socket.IO server
 * once the HTTP server exists; until then (and in most tests) every call is a no-op, so services can
 * emit without caring whether anyone is listening. Pushes are hints: the browser refetches over the
 * REST API, which applies the real permission checks.
 */
export class RealtimeHub {
  private io: Server<DefaultEventsMap, DefaultEventsMap, DefaultEventsMap, SocketData> | null = null;
  /** Re-validates the sockets of one user; installed by the socket server. */
  private recheck: ((userId: number) => Promise<void>) | null = null;

  attach(
    io: Server<DefaultEventsMap, DefaultEventsMap, DefaultEventsMap, SocketData>,
    recheck: (userId: number) => Promise<void>,
  ): void {
    this.io = io;
    this.recheck = recheck;
  }

  get attached(): boolean {
    return this.io !== null;
  }

  toUsers(userIds: Iterable<number>, event: string, payload: unknown): void {
    if (!this.io) return;
    const rooms = [...new Set(userIds)].map(userRoom);
    if (rooms.length) this.io.to(rooms).emit(event, payload);
  }

  toDocument(uuid: string, event: string, payload: unknown): void {
    this.io?.to(docRoom(uuid)).emit(event, payload);
  }

  /**
   * Call after revoking sessions or deactivating a user: sockets whose session is no longer live
   * get `session:revoked` and are disconnected. Never throws.
   */
  async recheckUser(userId: number): Promise<void> {
    await this.recheck?.(userId).catch(() => undefined);
  }
}
