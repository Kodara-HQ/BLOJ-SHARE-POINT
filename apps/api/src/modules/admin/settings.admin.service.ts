import { DEFAULT_SYSTEM_SETTINGS, ROLE_CODES, type SystemSettingKey } from '@dmcs/shared';
import { z } from 'zod';
import type { AppContext } from '../../context.js';
import { badRequest, forbidden } from '../../lib/errors.js';
import type { RequestMeta } from '../audit/audit.service.js';
import { adminScope, type Principal } from '../rbac/principal.js';

const MB = 1024 * 1024;

/** What an administrator may set each value to. Keys not listed here can't be changed. */
export const SETTING_SCHEMAS = {
  external_sharing_enabled: z.boolean(),
  max_upload_bytes: z
    .number()
    .int()
    .min(MB)
    .max(2048 * MB),
  recycle_bin_days: z.number().int().min(1).max(3650),
  lockout_threshold: z.number().int().min(3).max(20),
  lockout_minutes: z.number().int().min(1).max(1440),
  mfa_required_roles: z
    .array(z.enum(ROLE_CODES))
    .max(ROLE_CODES.length)
    .refine((roles) => new Set(roles).size === roles.length, 'Each role only once')
    // The accounts that can change everything always need a second factor.
    .refine((roles) => roles.includes('super_admin'), 'Super administrators must always use MFA'),
  session_idle_minutes: z
    .number()
    .int()
    .min(5)
    .max(7 * 24 * 60),
  session_max_days: z.number().int().min(1).max(90),
  onlyoffice_autosave_forcesave: z.boolean(),
} satisfies Record<SystemSettingKey, z.ZodType>;

export const settingsPatchSchema = z
  .object(
    Object.fromEntries(Object.entries(SETTING_SCHEMAS).map(([k, s]) => [k, s.optional()])) as {
      [K in SystemSettingKey]: z.ZodOptional<(typeof SETTING_SCHEMAS)[K]>;
    },
  )
  .strict()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to change');

export interface SettingDto {
  key: SystemSettingKey;
  value: unknown;
  defaultValue: unknown;
  description: string;
  updatedAt: string | null;
  updatedBy: { uuid: string; displayName: string } | null;
}

export interface SettingsDto {
  settings: SettingDto[];
  /** Configured in the server's environment file; shown as on/off, never the values. */
  environment: {
    smtpConfigured: boolean;
    onlyofficeEnabled: boolean;
    malwareScanningEnabled: boolean;
    publicBaseUrl: string;
  };
}

const KEYS = Object.keys(DEFAULT_SYSTEM_SETTINGS) as SystemSettingKey[];

/** GET/PUT /admin/settings — Super Administrators only (admin.settings.manage). */
export class SettingsAdminService {
  constructor(private readonly ctx: AppContext) {}

  private assert(p: Principal) {
    if (adminScope(p, 'admin.settings.manage')?.scope !== 'company') throw forbidden();
  }

  async get(p: Principal): Promise<SettingsDto> {
    this.assert(p);
    const rows = await this.ctx
      .db('system_settings as s')
      .leftJoin('users as u', 'u.id', 's.updated_by')
      .select<
        {
          setting_key: string;
          value: unknown;
          updated_at: Date | null;
          u_uuid: string | null;
          first_name: string | null;
          last_name: string | null;
        }[]
      >('s.setting_key', 's.value', 's.updated_at', 'u.uuid as u_uuid', 'u.first_name', 'u.last_name');
    const byKey = new Map(rows.map((r) => [r.setting_key, r]));
    const { env } = this.ctx;
    return {
      settings: KEYS.map((key) => {
        const r = byKey.get(key);
        return {
          key,
          value: r
            ? typeof r.value === 'string'
              ? JSON.parse(r.value)
              : r.value
            : DEFAULT_SYSTEM_SETTINGS[key].value,
          defaultValue: DEFAULT_SYSTEM_SETTINGS[key].value,
          description: DEFAULT_SYSTEM_SETTINGS[key].description,
          updatedAt: r?.updated_at ? new Date(r.updated_at).toISOString() : null,
          updatedBy: r?.u_uuid ? { uuid: r.u_uuid, displayName: `${r.first_name} ${r.last_name}` } : null,
        };
      }),
      environment: {
        smtpConfigured: Boolean(env.SMTP_HOST),
        onlyofficeEnabled: env.ONLYOFFICE_ENABLED,
        malwareScanningEnabled: env.CLAMAV_ENABLED,
        publicBaseUrl: env.PUBLIC_BASE_URL,
      },
    };
  }

  async update(p: Principal, patch: Partial<Record<SystemSettingKey, unknown>>, meta: RequestMeta) {
    this.assert(p);
    const current = new Map((await this.get(p)).settings.map((s) => [s.key, s.value]));
    const changes: Record<string, { from: unknown; to: unknown }> = {};
    await this.ctx.db.transaction(async (trx) => {
      for (const key of KEYS) {
        if (!(key in patch)) continue;
        const parsed = SETTING_SCHEMAS[key].safeParse(patch[key]);
        if (!parsed.success)
          throw badRequest('VALIDATION_ERROR', parsed.error.issues[0]?.message ?? 'Invalid value');
        const to = parsed.data;
        const from = current.get(key);
        if (JSON.stringify(from) === JSON.stringify(to)) continue;
        await trx('system_settings')
          .insert({
            setting_key: key,
            value: JSON.stringify(to),
            description: DEFAULT_SYSTEM_SETTINGS[key].description,
            updated_by: p.userId,
          })
          .onConflict('setting_key')
          .merge(['value', 'updated_by']);
        changes[key] = { from, to };
      }
      if (Object.keys(changes).length) {
        await this.ctx.audit.record(
          {
            actorId: p.userId,
            action: 'settings.updated',
            entityType: 'settings',
            ip: meta.ip,
            userAgent: meta.userAgent,
            details: { changes },
          },
          trx,
        );
      }
    });
    this.ctx.settings.invalidate();
    return this.get(p);
  }
}
