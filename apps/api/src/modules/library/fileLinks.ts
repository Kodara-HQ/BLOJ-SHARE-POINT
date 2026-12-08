import { createHash, randomUUID } from 'node:crypto';
import { errors, jwtVerify, SignJWT } from 'jose';

export const FILE_LINK_TTL_SECONDS = 60;
const AUDIENCE = 'dmcs-file-link';

export interface FileLinkClaims {
  userId: number;
  documentUuid: string;
  versionId: number | null;
  inline: boolean;
}

/**
 * Short-lived, single-use signed URLs for downloads and previews (docs/04 §3.4 download-link), so
 * `<a href>`, `<img>` and `<iframe>` can fetch files without an Authorization header. The token
 * only identifies the user: permissions are checked again when it is redeemed.
 */
export class FileLinkService {
  private readonly key: Uint8Array;
  private readonly used = new Map<string, number>();

  constructor(secret: string) {
    // Derived key: a file-link token can never be used as an access token, or vice versa.
    this.key = createHash('sha256').update(`${secret}:file-links`).digest();
  }

  async issue(claims: FileLinkClaims): Promise<{ token: string; expiresAt: Date }> {
    const expiresAt = new Date(Date.now() + FILE_LINK_TTL_SECONDS * 1000);
    const token = await new SignJWT({
      doc: claims.documentUuid,
      ver: claims.versionId,
      inl: claims.inline,
    })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(String(claims.userId))
      .setAudience(AUDIENCE)
      .setJti(randomUUID())
      .setIssuedAt()
      .setExpirationTime(Math.floor(expiresAt.getTime() / 1000))
      .sign(this.key);
    return { token, expiresAt };
  }

  /** Verifies and consumes a token. Returns null when invalid, expired or already used. */
  async redeem(token: string): Promise<FileLinkClaims | null> {
    try {
      const { payload } = await jwtVerify(token, this.key, { audience: AUDIENCE, algorithms: ['HS256'] });
      const jti = payload.jti;
      if (!jti || this.used.has(jti) || typeof payload.doc !== 'string') return null;
      // Download links are single-use. Preview links may be re-fetched until they expire, because
      // browsers' PDF viewers and image loaders sometimes request the same URL more than once.
      if (payload.inl !== true) {
        this.used.set(jti, (payload.exp ?? 0) * 1000);
        this.sweep();
      }
      return {
        userId: Number(payload.sub),
        documentUuid: payload.doc,
        versionId: typeof payload.ver === 'number' ? payload.ver : null,
        inline: payload.inl === true,
      };
    } catch (err) {
      if (err instanceof errors.JOSEError) return null;
      throw err;
    }
  }

  private sweep(): void {
    const now = Date.now();
    for (const [jti, exp] of this.used) if (exp < now) this.used.delete(jti);
  }
}
