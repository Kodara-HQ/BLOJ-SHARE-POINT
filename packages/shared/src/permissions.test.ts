import { describe, expect, it } from 'vitest';
import {
  DEFAULT_ROLE_PERMISSIONS,
  DOCUMENT_PERMISSIONS,
  PERMISSION_CODES,
  ROLE_CODES,
  ROLES,
} from './permissions.js';

describe('default role matrix', () => {
  it('defines every role', () => {
    expect(Object.keys(DEFAULT_ROLE_PERMISSIONS).sort()).toEqual([...ROLE_CODES].sort());
    expect(ROLES.map((r) => r.code).sort()).toEqual([...ROLE_CODES].sort());
  });

  it('only references known permission codes', () => {
    for (const grants of Object.values(DEFAULT_ROLE_PERMISSIONS)) {
      for (const code of Object.keys(grants)) expect(PERMISSION_CODES).toContain(code);
    }
  });

  it('gives super_admin every permission company-wide', () => {
    const grants = DEFAULT_ROLE_PERMISSIONS.super_admin;
    expect(Object.keys(grants)).toHaveLength(PERMISSION_CODES.length);
    expect(new Set(Object.values(grants))).toEqual(new Set(['company']));
  });

  it('keeps system-level permissions away from company_admin', () => {
    const grants = DEFAULT_ROLE_PERMISSIONS.company_admin;
    for (const code of [
      'admin.roles.manage',
      'admin.settings.manage',
      'admin.backups.manage',
      'sharing.external',
    ]) {
      expect(grants).not.toHaveProperty(code);
    }
  });

  it('limits company_admin documents to their own department; only super_admin is company-wide', () => {
    for (const perm of DOCUMENT_PERMISSIONS) {
      expect(DEFAULT_ROLE_PERMISSIONS.company_admin[perm]).toBe('department');
      expect(DEFAULT_ROLE_PERMISSIONS.super_admin[perm]).toBe('company');
    }
    expect(DEFAULT_ROLE_PERMISSIONS.company_admin['admin.users.manage']).toBe('company');
  });

  it('matches docs/03 for employee and viewer', () => {
    expect(DEFAULT_ROLE_PERMISSIONS.employee['document.edit']).toBe('department');
    expect(DEFAULT_ROLE_PERMISSIONS.employee['document.delete']).toBe('own');
    expect(DEFAULT_ROLE_PERMISSIONS.employee['document.approve']).toBeUndefined();
    expect(DEFAULT_ROLE_PERMISSIONS.viewer).toEqual({ 'document.view': 'department' });
  });

  it('has strictly decreasing role ranks in declaration order', () => {
    const ranks = ROLES.map((r) => r.rankLevel);
    expect([...ranks].sort((a, b) => b - a)).toEqual(ranks);
    expect(new Set(ranks).size).toBe(ranks.length);
  });
});
