import { DEFAULT_SYSTEM_SETTINGS, type SystemSettingKey } from '@dmcs/shared';
import type { Knex } from 'knex';

type SettingValue<K extends SystemSettingKey> = (typeof DEFAULT_SYSTEM_SETTINGS)[K]['value'] extends boolean
  ? boolean
  : (typeof DEFAULT_SYSTEM_SETTINGS)[K]['value'] extends number
    ? number
    : (typeof DEFAULT_SYSTEM_SETTINGS)[K]['value'] extends readonly string[]
      ? string[]
      : unknown;

/** Reads system_settings with a short cache; falls back to defaults for missing rows. */
export class SettingsService {
  private cache: { at: number; values: Map<string, unknown> } | undefined;

  constructor(
    private readonly db: Knex,
    private readonly ttlMs = 30_000,
  ) {}

  async get<K extends SystemSettingKey>(key: K): Promise<SettingValue<K>> {
    const values = await this.load();
    return (values.has(key) ? values.get(key) : DEFAULT_SYSTEM_SETTINGS[key].value) as SettingValue<K>;
  }

  invalidate(): void {
    this.cache = undefined;
  }

  private async load(): Promise<Map<string, unknown>> {
    if (this.cache && Date.now() - this.cache.at < this.ttlMs) return this.cache.values;
    const rows = await this.db('system_settings').select<{ setting_key: string; value: unknown }[]>(
      'setting_key',
      'value',
    );
    const values = new Map(
      rows.map((r) => [r.setting_key, typeof r.value === 'string' ? JSON.parse(r.value) : r.value]),
    );
    this.cache = { at: Date.now(), values };
    return values;
  }
}
