/** Default values for system_settings rows (seeded once; admins change them later). */
export const DEFAULT_SYSTEM_SETTINGS = {
  external_sharing_enabled: { value: false, description: 'Allow external share links' },
  max_upload_bytes: { value: 104_857_600, description: 'Per-file upload limit (100 MB)' },
  recycle_bin_days: { value: 30, description: 'Days before trashed items are purged' },
  lockout_threshold: { value: 5, description: 'Failed logins before lockout' },
  lockout_minutes: { value: 15, description: 'Initial lockout duration' },
  mfa_required_roles: {
    value: ['super_admin', 'company_admin', 'dept_head', 'dept_admin'],
    description: 'Roles that must enrol MFA',
  },
  session_idle_minutes: { value: 720, description: 'Refresh-token idle timeout' },
  session_max_days: { value: 7, description: 'Absolute session lifetime' },
  onlyoffice_autosave_forcesave: { value: true, description: 'Create a version on each force-save' },
} as const satisfies Record<string, { value: unknown; description: string }>;

export type SystemSettingKey = keyof typeof DEFAULT_SYSTEM_SETTINGS;
