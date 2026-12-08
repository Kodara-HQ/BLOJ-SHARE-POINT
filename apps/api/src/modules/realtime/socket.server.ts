import type { Server as HttpServer } from 'node:http';
import { Server, type DefaultEventsMap, type Socket } from 'socket.io';
import type { AppContext } from '../../context.js';
import { sessionUser } from '../auth/auth.middleware.js';
import { TokenError } from '../auth/tokens.js';
import { findDocument } from '../library/library.repo.js';
import { PermissionResolver } from '../library/permissions.js';
import { loadPrincipal } from '../rbac/principal.js';
import { docRoom, userRoom, type SocketData } from './realtime.hub.js';

type AppSocket = Socket<DefaultEventsMap, DefaultEventsMap, DefaultEventsMap, SocketData>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** A browser shows one folder or document at a time; a few rooms per socket are plenty. */
const MAX_DOC_ROOMS = 20;

class HandshakeError extends Error {
  readonly data: { code: string };
  constructor(code: string, message: string) {
    super(message);
    this.data = { code };
  }
}

/**
 * Socket.IO on the API's HTTP server (path /socket.io, proxied by Caddy). Authentication is the
 * same as for REST: a valid access token whose session is live and whose user is active. The
 * socket is closed when that token expires unless the browser sends `auth:refresh` first.
 */
export function createSocketServer(server: HttpServer, ctx: AppContext): Server {
  const allowedOrigin = new URL(ctx.env.PUBLIC_BASE_URL).origin;
  const io = new Server<DefaultEventsMap, DefaultEventsMap, DefaultEventsMap, SocketData>(server, {
    path: '/socket.io',
    serveClient: false,
    maxHttpBufferSize: 16 * 1024,
    // Browsers always send Origin on WebSocket and cross-site polling requests; only our own site
    // may connect. Non-browser clients (tests, health probes) send none.
    allowRequest: (req, callback) => {
      const origin = req.headers.origin;
      callback(null, !origin || origin === allowedOrigin);
    },
  });

  const timers = new WeakMap<AppSocket, NodeJS.Timeout>();
  const armExpiry = (socket: AppSocket) => {
    clearTimeout(timers.get(socket));
    const ms = Math.max(0, socket.data.exp * 1000 - Date.now());
    const timer = setTimeout(() => {
      socket.emit('auth:expired');
      socket.disconnect(true);
    }, ms);
    timer.unref();
    timers.set(socket, timer);
  };

  /** Verifies a token for this user/session; returns its expiry or throws a HandshakeError. */
  const verify = async (token: unknown, expected?: SocketData) => {
    if (typeof token !== 'string' || token.length > 4096)
      throw new HandshakeError('UNAUTHENTICATED', 'Authentication required');
    let claims;
    try {
      claims = await ctx.tokens.verifyAccess(token);
    } catch (err) {
      if (err instanceof TokenError && err.reason === 'expired')
        throw new HandshakeError('TOKEN_EXPIRED', 'Access token expired');
      throw new HandshakeError('UNAUTHENTICATED', 'Authentication required');
    }
    if (claims.rst.length)
      throw new HandshakeError('ACTION_REQUIRED', 'Complete the required account setup first');
    const user = await sessionUser(ctx.db, claims);
    if (!user) throw new HandshakeError('SESSION_REVOKED', 'Your session has ended');
    if (user.status !== 'active') throw new HandshakeError('ACCOUNT_DISABLED', 'This account is not active');
    if (expected && (expected.userId !== user.id || expected.familyId !== claims.sid))
      throw new HandshakeError('UNAUTHENTICATED', 'Token belongs to another session');
    return { userId: user.id, familyId: claims.sid, exp: claims.exp ?? 0 };
  };

  io.use((socket: AppSocket, next) => {
    verify((socket.handshake.auth as { token?: unknown } | undefined)?.token).then(
      (data) => {
        socket.data = data;
        next();
      },
      (err: unknown) =>
        next(err instanceof HandshakeError ? err : new HandshakeError('UNAUTHENTICATED', 'Error')),
    );
  });

  io.on('connection', (socket: AppSocket) => {
    void socket.join(userRoom(socket.data.userId));
    armExpiry(socket);

    // Renew the socket's lifetime with a freshly refreshed access token for the same session.
    socket.on('auth:refresh', async (token: unknown, ack?: unknown) => {
      const reply = typeof ack === 'function' ? (ack as (r: unknown) => void) : () => undefined;
      try {
        socket.data = await verify(token, socket.data);
        armExpiry(socket);
        reply({ ok: true });
      } catch (err) {
        reply({ ok: false, code: err instanceof HandshakeError ? err.data.code : 'ERROR' });
      }
    });

    // Live updates for one document (version saved, presence). Only for people who can view it.
    socket.on('doc:join', async (uuid: unknown, ack?: unknown) => {
      const reply = typeof ack === 'function' ? (ack as (r: unknown) => void) : () => undefined;
      try {
        if (typeof uuid !== 'string' || !UUID.test(uuid)) return reply({ ok: false });
        const joined = [...socket.rooms].filter((r) => r.startsWith('doc:'));
        if (joined.length >= MAX_DOC_ROOMS) return reply({ ok: false });
        const row = await findDocument(ctx.db, { uuid });
        if (!row) return reply({ ok: false });
        const perms = await new PermissionResolver(
          ctx.db,
          await loadPrincipal(ctx.db, socket.data.userId),
        ).document(row);
        if (!perms.has('document.view') || perms.has('document.restore')) return reply({ ok: false });
        await socket.join(docRoom(uuid));
        reply({ ok: true });
      } catch (err) {
        ctx.logger.warn({ err }, 'doc:join failed');
        reply({ ok: false });
      }
    });
    socket.on('doc:leave', (uuid: unknown) => {
      if (typeof uuid === 'string') void socket.leave(docRoom(uuid));
    });

    socket.on('disconnect', () => clearTimeout(timers.get(socket)));
  });

  const recheck = async (userId: number) => {
    const sockets = await io.in(userRoom(userId)).fetchSockets();
    if (!sockets.length) return;
    const user = await ctx.db('users').where({ id: userId }).first<{ status: string } | undefined>('status');
    const live = new Set(
      (
        await ctx
          .db('sessions')
          .where({ user_id: userId })
          .whereNull('revoked_at')
          .where('expires_at', '>', new Date())
          .distinct<{ family_id: string }[]>('family_id')
      ).map((s) => s.family_id),
    );
    for (const s of sockets) {
      const data = s.data;
      if (user?.status === 'active' && live.has(data.familyId)) continue;
      s.emit('session:revoked', { reason: user?.status === 'active' ? 'signed_out' : 'account_disabled' });
      s.disconnect(true);
    }
  };
  ctx.realtime.attach(io, recheck);
  return io;
}
