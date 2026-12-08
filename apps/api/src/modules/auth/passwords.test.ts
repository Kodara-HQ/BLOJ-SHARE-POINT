import { describe, expect, it } from 'vitest';
import { hashPassword, passwordPolicyErrors, verifyPassword } from './passwords.js';

describe('password hashing', () => {
  it('hashes with argon2id and verifies', async () => {
    const hash = await hashPassword('correct horse battery staple');
    expect(hash).toMatch(/^\$argon2id\$/);
    expect(await verifyPassword(hash, 'correct horse battery staple')).toBe(true);
    expect(await verifyPassword(hash, 'Correct horse battery staple')).toBe(false);
    expect(await verifyPassword('not-a-hash', 'x')).toBe(false);
  });
});

describe('password policy', () => {
  it('accepts a long, uncommon passphrase', () => {
    expect(passwordPolicyErrors('violet-tractor-umbrella-42')).toEqual([]);
  });

  it.each([
    ['short1!', /at least 12/],
    ['Password123', /too common|at least 12/],
    ['password1234', /too common/],
    ['aaaaaaaaaaaaaa', /repeat/],
  ])('rejects %j', (pw, message) => {
    expect(passwordPolicyErrors(pw).join(' ')).toMatch(message);
  });

  it('rejects passwords containing the user name or email', () => {
    const ctx = { email: 'kwame.mensah@example.com', firstName: 'Kwame', lastName: 'Mensah' };
    expect(passwordPolicyErrors('MensahFamily2027!', ctx).join(' ')).toMatch(/name or email/);
    expect(passwordPolicyErrors('kwame.mensah-secure', ctx).join(' ')).toMatch(/name or email/);
  });

  it('rejects over-long input', () => {
    expect(passwordPolicyErrors('x1'.repeat(70)).join(' ')).toMatch(/at most 128/);
  });
});
