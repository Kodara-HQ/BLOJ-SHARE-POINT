import {
  ADMIN_PERMISSIONS,
  DOCUMENT_PERMISSIONS,
  PERMISSION_LABELS,
  SHARING_PERMISSIONS,
  type PermissionCode,
  type PermissionScope,
  type RoleCode,
} from '@dmcs/shared';
import { Pencil } from 'lucide-react';
import { Fragment, useState } from 'react';
import { adminApi, adminKeys, useAdminMutation, useRoles, type Role } from '../../api/admin';
import { useMe } from '../../auth/context';
import { canCompanyWide } from '../../auth/permissions';
import { FormError } from '../../components/auth/PasswordErrors';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { ErrorState } from '../../components/ui/ErrorState';
import { Skeleton } from '../../components/ui/Skeleton';

const SECTIONS: { title: string; codes: readonly PermissionCode[] }[] = [
  { title: 'Documents', codes: DOCUMENT_PERMISSIONS },
  { title: 'Sharing', codes: SHARING_PERMISSIONS },
  { title: 'Administration', codes: ADMIN_PERMISSIONS },
];

const SCOPE_LABEL: Record<PermissionScope, { short: string; long: string }> = {
  company: { short: 'C', long: 'Company-wide' },
  department: { short: 'D', long: 'Own department' },
  own: { short: 'O', long: 'Own items' },
};

function Cell({ scope }: { scope: PermissionScope | undefined }) {
  if (!scope)
    return (
      <span className="text-slate-300" aria-label="Not granted">
        —
      </span>
    );
  return (
    <abbr
      title={SCOPE_LABEL[scope].long}
      className="font-semibold text-slate-800 no-underline"
      aria-label={SCOPE_LABEL[scope].long}
    >
      {SCOPE_LABEL[scope].short}
    </abbr>
  );
}

export function RolesPage() {
  const me = useMe();
  const roles = useRoles();
  const canEdit = canCompanyWide(me, 'admin.roles.manage');
  const [editing, setEditing] = useState<RoleCode | null>(null);
  const [draft, setDraft] = useState<Role['permissions']>({});
  const [saved, setSaved] = useState<string | null>(null);
  const save = useAdminMutation(() => adminApi.setRolePermissions(editing!, draft), [adminKeys.roles]);

  if (roles.isPending) return <Skeleton className="h-96 w-full" />;
  if (roles.isError) return <ErrorState error={roles.error} onRetry={() => void roles.refetch()} />;

  const start = (r: Role) => {
    setSaved(null);
    save.reset();
    setEditing(r.code);
    setDraft({ ...r.permissions });
  };

  return (
    <section className="space-y-4" aria-label="Roles and permissions">
      <p className="text-sm text-slate-600">
        <strong>C</strong> company-wide · <strong>D</strong> own department · <strong>O</strong> own items
        only. Explicit folder permissions and shares can grant more on specific items. Confidential folders
        are only reachable through company scope by Super Administrators and members of the owning department.
      </p>
      {saved && <Alert tone="success">{saved}</Alert>}
      <FormError error={save.error} />
      <div className="overflow-x-auto rounded-[var(--radius-card)] border border-slate-200/70 bg-white shadow-card">
        <table className="w-full text-sm">
          <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
            <tr>
              <th className="px-3 py-2 text-left font-medium">Permission</th>
              {roles.data.map((r) => (
                <th key={r.code} className="px-3 py-2 text-center font-medium">
                  <div>{r.name}</div>
                  <div className="text-xs font-normal text-slate-500">
                    {r.userCount} user{r.userCount === 1 ? '' : 's'}
                  </div>
                  {canEdit && r.code !== 'super_admin' && editing !== r.code && (
                    <button
                      type="button"
                      className="mt-1 inline-flex items-center gap-1 text-xs text-brand-600 hover:underline"
                      onClick={() => start(r)}
                    >
                      <Pencil className="size-3" aria-hidden /> Edit
                    </button>
                  )}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {SECTIONS.map((section) => (
              <Fragment key={section.title}>
                <tr className="bg-slate-50/60">
                  <th
                    colSpan={roles.data.length + 1}
                    className="px-3 py-1.5 text-left text-xs font-semibold tracking-wide text-slate-500 uppercase"
                  >
                    {section.title}
                  </th>
                </tr>
                {section.codes.map((code) => (
                  <tr key={code} className="border-t border-slate-100">
                    <th scope="row" className="px-3 py-1.5 text-left font-normal text-slate-700">
                      {PERMISSION_LABELS[code]}
                    </th>
                    {roles.data.map((r) => (
                      <td key={r.code} className="px-3 py-1.5 text-center">
                        {editing === r.code ? (
                          <select
                            aria-label={`${r.name}: ${PERMISSION_LABELS[code]}`}
                            value={draft[code] ?? ''}
                            onChange={(e) =>
                              setDraft((d) => {
                                const next = { ...d };
                                if (e.target.value) next[code] = e.target.value as PermissionScope;
                                else delete next[code];
                                return next;
                              })
                            }
                            className="rounded border border-slate-300 px-1 py-0.5 text-xs"
                          >
                            <option value="">—</option>
                            <option value="own">Own</option>
                            <option value="department">Department</option>
                            <option value="company">Company</option>
                          </select>
                        ) : (
                          <Cell scope={r.permissions[code]} />
                        )}
                      </td>
                    ))}
                  </tr>
                ))}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
      {editing && (
        <div className="flex gap-2">
          <Button
            disabled={save.isPending}
            onClick={() =>
              save.mutate(undefined, {
                onSuccess: (role) => {
                  setEditing(null);
                  setSaved(`${role.name} permissions saved. They apply at each user’s next request.`);
                },
              })
            }
          >
            Save {roles.data.find((r) => r.code === editing)?.name}
          </Button>
          <Button variant="secondary" onClick={() => setEditing(null)}>
            Cancel
          </Button>
        </div>
      )}
    </section>
  );
}
