import { ROLE_CODES, type RoleCode } from '@dmcs/shared';
import { useState, type FormEvent } from 'react';
import { useSystemSettings, useUpdateSettings, type SettingsResponse } from '../../api/adminOps';
import { errorMessage } from '../../api/client';
import { Alert } from '../../components/ui/Alert';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { ErrorState } from '../../components/ui/ErrorState';
import { Field } from '../../components/ui/Field';
import { Skeleton } from '../../components/ui/Skeleton';

const MB = 1024 * 1024;

const ROLE_LABEL: Record<RoleCode, string> = {
  super_admin: 'Super Administrator',
  company_admin: 'Company Administrator',
  dept_head: 'Department Head',
  dept_admin: 'Department Administrator',
  employee: 'Employee',
  viewer: 'Viewer',
};

interface NumberSetting {
  key: string;
  label: string;
  unit: string;
  min: number;
  max: number;
  /** Stored value ↔ shown value (e.g. bytes ↔ MB). */
  scale?: number;
}

const SECTIONS: {
  title: string;
  numbers: NumberSetting[];
  toggles: { key: string; label: string; hint: string }[];
}[] = [
  {
    title: 'Documents',
    numbers: [
      {
        key: 'max_upload_bytes',
        label: 'Largest file people can upload',
        unit: 'MB',
        min: 1,
        max: 2048,
        scale: MB,
      },
      {
        key: 'recycle_bin_days',
        label: 'Keep deleted items in the Recycle Bin for',
        unit: 'days',
        min: 1,
        max: 3650,
      },
    ],
    toggles: [
      {
        key: 'onlyoffice_autosave_forcesave',
        label: 'Save a version on every editor save',
        hint: 'Off: only the version written when everyone closes the document is kept.',
      },
    ],
  },
  {
    title: 'Sign-in security',
    numbers: [
      {
        key: 'lockout_threshold',
        label: 'Lock an account after this many failed sign-ins',
        unit: 'attempts',
        min: 3,
        max: 20,
      },
      { key: 'lockout_minutes', label: 'First lockout lasts', unit: 'minutes', min: 1, max: 1440 },
      {
        key: 'session_idle_minutes',
        label: 'Sign people out after inactivity of',
        unit: 'minutes',
        min: 5,
        max: 10080,
      },
      { key: 'session_max_days', label: 'Sign everyone out after at most', unit: 'days', min: 1, max: 90 },
    ],
    toggles: [],
  },
  {
    title: 'Sharing',
    numbers: [],
    toggles: [
      {
        key: 'external_sharing_enabled',
        label: 'Allow external share links',
        hint: 'Links that open a document without an account. Each link still needs the right permission.',
      },
    ],
  },
];

type Values = Record<string, unknown>;

function SettingsForm({ data }: { data: SettingsResponse }) {
  const initial = Object.fromEntries(data.settings.map((s) => [s.key, s.value])) as Values;
  const [values, setValues] = useState<Values>(initial);
  const [saved, setSaved] = useState(false);
  const update = useUpdateSettings();
  const meta = new Map(data.settings.map((s) => [s.key, s]));

  const changed = Object.fromEntries(
    Object.entries(values).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(initial[k])),
  );
  const set = (key: string, value: unknown) => {
    setSaved(false);
    setValues((v) => ({ ...v, [key]: value }));
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    update.mutate(changed, { onSuccess: () => setSaved(true) });
  };

  const mfaRoles = (values.mfa_required_roles as string[] | undefined) ?? [];

  return (
    <form onSubmit={submit} className="space-y-6">
      {SECTIONS.map((section) => (
        <fieldset
          key={section.title}
          className="space-y-4 rounded-[var(--radius-card)] border border-slate-200/70 bg-white p-5 shadow-card"
        >
          <legend className="px-1 text-sm font-semibold text-slate-900">{section.title}</legend>
          {section.numbers.map((n) => {
            const scale = n.scale ?? 1;
            const raw = values[n.key] as number;
            const def = meta.get(n.key)?.defaultValue as number | undefined;
            return (
              <Field
                key={n.key}
                label={`${n.label} (${n.unit})`}
                type="number"
                min={n.min}
                max={n.max}
                required
                className="max-w-md"
                value={Number.isFinite(raw) ? Math.round(raw / scale) : ''}
                hint={def !== undefined ? `Default ${Math.round(def / scale)} ${n.unit}` : undefined}
                onChange={(e) => set(n.key, e.target.value === '' ? NaN : Number(e.target.value) * scale)}
              />
            );
          })}
          {section.title === 'Sign-in security' && (
            <div>
              <p className="text-sm font-medium text-slate-700">Roles that must use MFA</p>
              <div className="mt-2 grid gap-1 sm:grid-cols-2">
                {ROLE_CODES.map((code) => (
                  <label key={code} className="flex items-center gap-2 text-sm text-slate-700">
                    <input
                      type="checkbox"
                      checked={mfaRoles.includes(code)}
                      // Super administrators always need a second factor.
                      disabled={code === 'super_admin'}
                      onChange={(e) =>
                        set(
                          'mfa_required_roles',
                          e.target.checked ? [...mfaRoles, code] : mfaRoles.filter((r) => r !== code),
                        )
                      }
                    />
                    {ROLE_LABEL[code]}
                  </label>
                ))}
              </div>
            </div>
          )}
          {section.toggles.map((t) => (
            <label key={t.key} className="flex items-start gap-3 text-sm">
              <input
                type="checkbox"
                className="mt-0.5"
                checked={Boolean(values[t.key])}
                onChange={(e) => set(t.key, e.target.checked)}
              />
              <span>
                <span className="font-medium text-slate-800">{t.label}</span>
                <span className="block text-xs text-slate-500">{t.hint}</span>
              </span>
            </label>
          ))}
        </fieldset>
      ))}

      {update.isError && <Alert tone="error">{errorMessage(update.error)}</Alert>}
      {saved && !update.isPending && (
        <Alert tone="success">Settings saved. They apply within 30 seconds.</Alert>
      )}
      <div className="flex gap-2">
        <Button type="submit" disabled={update.isPending || Object.keys(changed).length === 0}>
          {update.isPending ? 'Saving…' : 'Save changes'}
        </Button>
        <Button
          variant="secondary"
          disabled={Object.keys(changed).length === 0}
          onClick={() => {
            setValues(initial);
            setSaved(false);
          }}
        >
          Discard
        </Button>
      </div>
    </form>
  );
}

export function SettingsPage() {
  const settings = useSystemSettings();
  if (settings.isPending) return <Skeleton className="h-96 w-full" />;
  if (settings.isError) return <ErrorState error={settings.error} onRetry={() => void settings.refetch()} />;
  const env = settings.data.environment;
  const onOff = (on: boolean) => <Badge tone={on ? 'success' : 'neutral'}>{on ? 'On' : 'Off'}</Badge>;

  return (
    <div className="grid gap-6 lg:grid-cols-3">
      <div className="lg:col-span-2">
        {/* Re-mount after a save so the form starts from the stored values. */}
        <SettingsForm key={settings.dataUpdatedAt} data={settings.data} />
      </div>
      <aside className="h-fit space-y-3 rounded-[var(--radius-card)] border border-slate-200/70 bg-white p-5 text-sm shadow-card">
        <h2 className="font-semibold text-slate-900">Server configuration</h2>
        <p className="text-xs text-slate-500">
          Set in the server’s environment file by the IT team (see the deployment guide). Passwords and keys
          are never shown here.
        </p>
        <dl className="space-y-2">
          <div className="flex justify-between">
            <dt>Email (SMTP)</dt>
            <dd>{onOff(env.smtpConfigured)}</dd>
          </div>
          <div className="flex justify-between">
            <dt>Online editing</dt>
            <dd>{onOff(env.onlyofficeEnabled)}</dd>
          </div>
          <div className="flex justify-between">
            <dt>Malware scanning</dt>
            <dd>{onOff(env.malwareScanningEnabled)}</dd>
          </div>
          <div>
            <dt>Address</dt>
            <dd className="truncate text-xs text-slate-600">{env.publicBaseUrl}</dd>
          </div>
        </dl>
      </aside>
    </div>
  );
}
