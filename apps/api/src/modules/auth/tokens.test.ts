import { SignJWT } from 'jose';
import { describe, expect, it } from 'vitest';
import { TokenError, TokenService } from './tokens.js';

const secret = 's'.repeat(40);
const tokens = new TokenService(secret, 900);

describe('TokenService', () => {
  it('round-trips access claims', async () => {
    const jwt = await tokens.signAccess({ sub: 'user-uuid', sid: 'family-id', rst: ['mfa_setup'] });
    expect(await tokens.verifyAccess(jwt)).toEqual({
      sub: 'user-uuid',
      sid: 'family-id',
      rst: ['mfa_setup'],
      exp: expect.any(Number) as number,
    });
  });

  it('does not accept an MFA challenge token as an access token (or vice versa)', async () => {
    const mfa = await tokens.signMfaChallenge('user-uuid');
    await expect(tokens.verifyAccess(mfa)).rejects.toThrow(TokenError);
    const access = await tokens.signAccess({ sub: 'u', sid: 's', rst: [] });
    await expect(tokens.verifyMfaChallenge(access)).rejects.toThrow(TokenError);
  });

  it('rejects tokens signed with another key', async () => {
    const other = new TokenService('o'.repeat(40), 900);
    const jwt = await other.signAccess({ sub: 'u', sid: 's', rst: [] });
    await expect(tokens.verifyAccess(jwt)).rejects.toMatchObject({ reason: 'invalid' });
  });

  it('reports expiry distinctly so the client knows to refresh', async () => {
    const expired = await new SignJWT({ sid: 's', rst: [], typ: 'access' })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject('u')
      .setIssuer('dmcs')
      .setAudience('dmcs-api')
      .setIssuedAt(Math.floor(Date.now() / 1000) - 3600)
      .setExpirationTime(Math.floor(Date.now() / 1000) - 60)
      .sign(new TextEncoder().encode(secret));
    await expect(tokens.verifyAccess(expired)).rejects.toMatchObject({ reason: 'expired' });
  });

  it('rejects the "none" algorithm', async () => {
    const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
    const body = Buffer.from(
      JSON.stringify({
        sub: 'u',
        sid: 's',
        rst: [],
        typ: 'access',
        iss: 'dmcs',
        aud: 'dmcs-api',
        exp: 9999999999,
      }),
    ).toString('base64url');
    await expect(tokens.verifyAccess(`${header}.${body}.`)).rejects.toThrow(TokenError);
  });
});
