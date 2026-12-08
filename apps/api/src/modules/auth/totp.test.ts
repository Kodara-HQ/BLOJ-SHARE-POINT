import { describe, expect, it } from 'vitest';
import {
  base32Decode,
  base32Encode,
  generateTotpSecret,
  otpauthUrl,
  timeStep,
  totpAt,
  verifyTotp,
} from './totp.js';

// RFC 6238 Appendix B: secret "12345678901234567890" (ASCII), SHA-1, 8 digits.
const RFC_SECRET = base32Encode(Buffer.from('12345678901234567890'));

describe('TOTP (RFC 6238)', () => {
  it.each([
    [59, '94287082'],
    [1111111109, '07081804'],
    [1111111111, '14050471'],
    [1234567890, '89005924'],
    [2000000000, '69279037'],
    [20000000000, '65353130'],
  ])('matches the RFC test vector at T=%i', (seconds, expected) => {
    expect(totpAt(RFC_SECRET, Math.floor(seconds / 30), 8)).toBe(expected);
  });

  it('round-trips base32', () => {
    const buf = Buffer.from([0, 1, 2, 250, 255, 128, 64]);
    expect(base32Decode(base32Encode(buf))).toEqual(buf);
    expect(generateTotpSecret()).toMatch(/^[A-Z2-7]{32}$/);
  });

  it('accepts the current and adjacent steps only', () => {
    const secret = generateTotpSecret();
    const now = Date.now();
    const step = timeStep(now);
    expect(verifyTotp(secret, totpAt(secret, step), { nowMs: now })).toBe(step);
    expect(verifyTotp(secret, totpAt(secret, step - 1), { nowMs: now })).toBe(step - 1);
    expect(verifyTotp(secret, totpAt(secret, step + 1), { nowMs: now })).toBe(step + 1);
    expect(verifyTotp(secret, totpAt(secret, step - 3), { nowMs: now })).toBeNull();
  });

  it('rejects replayed steps and malformed codes', () => {
    const secret = generateTotpSecret();
    const step = timeStep();
    const code = totpAt(secret, step);
    expect(verifyTotp(secret, code, { lastUsedStep: step })).toBeNull();
    expect(verifyTotp(secret, '12345')).toBeNull();
    expect(verifyTotp(secret, 'abcdef')).toBeNull();
  });

  it('builds an otpauth URL authenticator apps understand', () => {
    const url = otpauthUrl('ABCDEF', 'jo@example.com', 'Company Documents');
    expect(url).toMatch(/^otpauth:\/\/totp\/Company%20Documents%3Ajo%40example\.com\?/);
    expect(url).toContain('secret=ABCDEF');
    expect(url).toContain('issuer=Company+Documents');
  });
});
