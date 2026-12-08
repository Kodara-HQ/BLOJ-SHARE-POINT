import { describe, expect, it } from 'vitest';
import { dayGroup } from './notifications';

describe('dayGroup', () => {
  const now = new Date(2026, 11, 8, 15, 0);
  it('groups by local calendar day', () => {
    expect(dayGroup(new Date(2026, 11, 8, 0, 5).toISOString(), now)).toBe('Today');
    expect(dayGroup(new Date(2026, 11, 7, 23, 59).toISOString(), now)).toBe('This week');
    expect(dayGroup(new Date(2026, 11, 2, 0, 1).toISOString(), now)).toBe('This week');
    expect(dayGroup(new Date(2026, 11, 1, 23, 0).toISOString(), now)).toBe('Earlier');
  });
});
