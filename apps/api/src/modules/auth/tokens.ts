import { errors as joseErrors, jwtVerify, SignJWT } from 'jose';

export type Restriction = 'password_change' | 'mfa_setup';

export interface AccessClaims {
  /** user uuid */
  sub: string;
  /** session family id (stable for the lifetime of one login) */
  sid: string;
  rst: Restriction[];
  /** Expiry (seconds since epoch); set by verifyAccess. */
  exp?: number;
}

const ISSUER = 'dmcs';
const ACCESS_AUDIENCE = 'dmcs-api';
const MFA_AUDIENCE = 'dmcs-mfa';

export class TokenError extends Error {
  constructor(public readonly reason: 'expired' | 'invalid') {
    super(reason === 'expired' ? 'Token expired' : 'Invalid token');
  }
}

export class TokenService {
  private readonly key: Uint8Array;

  constructor(
    secret: string,
    private readonly accessTtlSeconds: number,
  ) {
    this.key = new TextEncoder().encode(secret);
  }

  get accessTtl(): number {
    return this.accessTtlSeconds;
  }

  signAccess(claims: AccessClaims): Promise<string> {
    return new SignJWT({ sid: claims.sid, rst: claims.rst, typ: 'access' })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(claims.sub)
      .setIssuer(ISSUER)
      .setAudience(ACCESS_AUDIENCE)
      .setIssuedAt()
      .setExpirationTime(`${this.accessTtlSeconds}s`)
      .sign(this.key);
  }

  async verifyAccess(token: string): Promise<AccessClaims> {
    const payload = await this.verify(token, ACCESS_AUDIENCE, 'access');
    if (typeof payload.sid !== 'string' || !Array.isArray(payload.rst)) throw new TokenError('invalid');
    return { sub: payload.sub!, sid: payload.sid, rst: payload.rst as Restriction[], exp: payload.exp };
  }

  /** Short-lived token proving the password step succeeded; exchanged for a session after MFA. */
  signMfaChallenge(userUuid: string): Promise<string> {
    return new SignJWT({ typ: 'mfa' })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(userUuid)
      .setIssuer(ISSUER)
      .setAudience(MFA_AUDIENCE)
      .setIssuedAt()
      .setExpirationTime('5m')
      .sign(this.key);
  }

  async verifyMfaChallenge(token: string): Promise<string> {
    return (await this.verify(token, MFA_AUDIENCE, 'mfa')).sub!;
  }

  private async verify(token: string, audience: string, typ: string) {
    try {
      const { payload } = await jwtVerify(token, this.key, {
        issuer: ISSUER,
        audience,
        algorithms: ['HS256'],
      });
      if (payload.typ !== typ || typeof payload.sub !== 'string') throw new TokenError('invalid');
      return payload;
    } catch (err) {
      if (err instanceof TokenError) throw err;
      if (err instanceof joseErrors.JWTExpired) throw new TokenError('expired');
      throw new TokenError('invalid');
    }
  }
}
