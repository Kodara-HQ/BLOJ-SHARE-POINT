import { errors, jwtVerify, SignJWT, type JWTPayload } from 'jose';

/**
 * JWTs shared with the ONLYOFFICE Document Server (HS256 with ONLYOFFICE_JWT_SECRET). The server
 * signs requests to us with it, and we sign editor configs and Command Service calls with it.
 */
export class DsJwt {
  private readonly key: Uint8Array;

  constructor(
    secret: string,
    /** Header the Document Server sends tokens in (its `services.CoAuthoring.token.inbox.header`). */
    readonly header: string,
  ) {
    this.key = new TextEncoder().encode(secret);
  }

  /** Editor configs carry no expiry: a long editing session must be able to reconnect. */
  sign(payload: Record<string, unknown>, expiresInSeconds?: number): Promise<string> {
    const jwt = new SignJWT(payload).setProtectedHeader({ alg: 'HS256', typ: 'JWT' }).setIssuedAt();
    if (expiresInSeconds) jwt.setExpirationTime(`${expiresInSeconds}s`);
    return jwt.sign(this.key);
  }

  /** Returns the payload, or null for anything that isn't a valid token signed with our secret. */
  async verify(token: string | undefined | null): Promise<JWTPayload | null> {
    if (!token) return null;
    try {
      const { payload } = await jwtVerify(token, this.key, { algorithms: ['HS256'] });
      return payload;
    } catch (err) {
      if (err instanceof errors.JOSEError) return null;
      throw err;
    }
  }

  /** Token from the configured header ("Bearer <jwt>"). */
  fromHeader(value: string | string[] | undefined): string | null {
    const v = Array.isArray(value) ? value[0] : value;
    const m = v?.match(/^Bearer\s+(\S+)$/i);
    return m?.[1] ?? null;
  }
}
