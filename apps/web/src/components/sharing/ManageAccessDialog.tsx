import { DOCUMENT_PERMISSIONS, PERMISSION_LABELS, type DocumentPermission } from '@dmcs/shared';
import { Pencil, X } from 'lucide-react';
import { useState } from 'react';
import { errorMessage } from '../../api/client';
import { useLibraryMutation, type LibraryItem } from '../../api/library';
import { sharingApi, toInput, usePermissions, type AclEntry, type Principal } from '../../api/sharing';
import { useMe } from '../../auth/context';
import { FormError } from '../auth/PasswordErrors';
import { Alert } from '../ui/Alert';
import { Badge } from '../ui/Badge';
import { Button } from '../ui/Button';
import { Dialog } from '../ui/Dialog';
import { Skeleton } from '../ui/Skeleton';
import { PrincipalLabel, PrincipalPicker } from './PrincipalPicker';

const PRESETS: { label: string; permissions: DocumentPermission[] }[] = [
  { label: 'Read', permissions: ['document.view', 'document.download'] },
  {
    label: 'Contribute',
    permissions: [
      'document.view',
      'document.download',
      'document.upload',
      'document.edit',
      'document.rename',
      'document.move',
    ],
  },
  { label: 'Full control', permissions: [...DOCUMENT_PERMISSIONS] },
];

const shortLabel = (p: DocumentPermission) => PERMISSION_LABELS[p];

/** Explicit permissions on a folder or document, with inheritance (docs/03 §4 step 5). */
export function ManageAccessDialog({ item, onClose }: { item: LibraryItem; onClose: () => void }) {
  const permissions = usePermissions(item);
  const me = useMe();
  const isAdmin = me.roles.some((r) => r.code === 'super_admin' || r.code === 'company_admin');
  /** What the current user may hand out. */
  const grantable = (p: DocumentPermission) => isAdmin || item.effectivePermissions.includes(p);
  const [editing, setEditing] = useState<AclEntry | null>(null);
  const [confirmStop, setConfirmStop] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const remove = useLibraryMutation((id: number) => sharingApi.removePermission(item, id));
  const inheritance = useLibraryMutation((v: { inherit: boolean; copy: boolean }) =>
    sharingApi.setInheritance(item.uuid, v.inherit, v.copy),
  );
  const onError = (err: unknown) => setError(errorMessage(err));

  const data = permissions.data;
  const own = data?.entries.filter((e) => !e.inherited) ?? [];
  const inherited = data?.entries.filter((e) => e.inherited) ?? [];

  return (
    <Dialog
      title={`Manage access to “${item.name}”`}
      description="Entries here add to what people get from their roles. They apply to everything inside a folder."
      onClose={onClose}
      footer={
        <Button variant="secondary" onClick={onClose}>
          Done
        </Button>
      }
    >
      <div className="space-y-5">
        {error && <Alert tone="error">{error}</Alert>}
        {permissions.isPending ? (
          <Skeleton className="h-24 w-full" />
        ) : permissions.isError ? (
          <Alert tone="error">{errorMessage(permissions.error)}</Alert>
        ) : (
          <>
            {data!.canChangeInheritance && (
              <div className="flex flex-wrap items-center gap-3 rounded-[var(--radius-control)] border border-slate-200 bg-slate-50 p-3 text-sm">
                <p className="min-w-0 flex-1 text-slate-700">
                  {data!.inheritPermissions
                    ? 'This folder inherits access from the folders above it.'
                    : 'This folder has its own access. Entries on the folders above it don’t apply here.'}
                </p>
                {data!.inheritPermissions ? (
                  <Button variant="secondary" className="h-8" onClick={() => setConfirmStop(true)}>
                    Stop inheriting
                  </Button>
                ) : (
                  <Button
                    variant="secondary"
                    className="h-8"
                    disabled={inheritance.isPending}
                    onClick={() => inheritance.mutate({ inherit: true, copy: false }, { onError })}
                  >
                    Inherit again
                  </Button>
                )}
              </div>
            )}

            <AddEntryForm item={item} grantable={grantable} exclude={own.map((e) => e.principal)} />

            <section aria-labelledby="own-entries">
              <h3 id="own-entries" className="mb-2 text-sm font-semibold text-slate-800">
                Set on this {item.kind}
              </h3>
              {own.length === 0 ? (
                <p className="text-sm text-slate-500">No entries yet.</p>
              ) : (
                <EntryList
                  entries={own}
                  onEdit={setEditing}
                  onRemove={(e) => remove.mutate(e.id, { onError })}
                />
              )}
            </section>
            {inherited.length > 0 && (
              <section aria-labelledby="inherited-entries">
                <h3 id="inherited-entries" className="mb-2 text-sm font-semibold text-slate-800">
                  Inherited
                </h3>
                <EntryList entries={inherited} />
              </section>
            )}
          </>
        )}
      </div>

      {editing && (
        <EditEntryDialog item={item} entry={editing} grantable={grantable} onClose={() => setEditing(null)} />
      )}
      {confirmStop && (
        <StopInheritingDialog
          pending={inheritance.isPending}
          error={inheritance.error}
          onCancel={() => setConfirmStop(false)}
          onConfirm={(copy) =>
            inheritance.mutate({ inherit: false, copy }, { onSuccess: () => setConfirmStop(false) })
          }
        />
      )}
    </Dialog>
  );
}

function EntryList({
  entries,
  onEdit,
  onRemove,
}: {
  entries: AclEntry[];
  onEdit?: (e: AclEntry) => void;
  onRemove?: (e: AclEntry) => void;
}) {
  return (
    <ul className="divide-y divide-slate-100 rounded-[var(--radius-control)] border border-slate-200">
      {entries.map((e) => (
        <li key={e.id} className="flex items-start gap-3 px-3 py-2 text-sm">
          <div className="min-w-0 flex-1 space-y-1">
            <PrincipalLabel principal={e.principal} muted={e.inherited} />
            <div className="flex flex-wrap gap-1">
              {e.permissions.map((p) => (
                <Badge key={p} tone={e.inherited ? 'neutral' : 'brand'}>
                  {shortLabel(p)}
                </Badge>
              ))}
            </div>
            {e.via && <p className="text-xs text-slate-500">via {e.via.name}</p>}
          </div>
          {onEdit && (
            <button
              type="button"
              className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              onClick={() => onEdit(e)}
              aria-label={`Change access for ${e.principal.name}`}
            >
              <Pencil className="size-4" aria-hidden />
            </button>
          )}
          {onRemove && (
            <button
              type="button"
              className="rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-700"
              onClick={() => onRemove(e)}
              aria-label={`Remove ${e.principal.name}`}
            >
              <X className="size-4" aria-hidden />
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}

function PermissionChecklist({
  value,
  onChange,
  grantable,
  original = [],
}: {
  value: Set<DocumentPermission>;
  onChange: (v: Set<DocumentPermission>) => void;
  grantable: (p: DocumentPermission) => boolean;
  /** Already-held entries stay changeable even if the user couldn't grant them anew. */
  original?: DocumentPermission[];
}) {
  const toggle = (p: DocumentPermission, on: boolean) => {
    const next = new Set(value);
    if (on) next.add(p);
    else next.delete(p);
    next.add('document.view');
    onChange(next);
  };
  return (
    <fieldset className="space-y-2">
      <legend className="text-sm font-medium text-slate-700">Permissions</legend>
      <div className="flex flex-wrap gap-2">
        {PRESETS.map((preset) => (
          <Button
            key={preset.label}
            type="button"
            variant="ghost"
            className="h-7 border border-slate-200 px-2 text-xs"
            disabled={!preset.permissions.every((p) => grantable(p) || original.includes(p))}
            onClick={() => onChange(new Set(preset.permissions))}
          >
            {preset.label}
          </Button>
        ))}
      </div>
      <div className="grid gap-1 sm:grid-cols-2">
        {DOCUMENT_PERMISSIONS.map((p) => (
          <label key={p} className="flex items-center gap-2 text-sm text-slate-700">
            <input
              type="checkbox"
              className="size-4 rounded border-slate-300"
              checked={value.has(p)}
              disabled={p === 'document.view' || !(grantable(p) || original.includes(p))}
              onChange={(e) => toggle(p, e.target.checked)}
            />
            {shortLabel(p)}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function AddEntryForm({
  item,
  grantable,
  exclude,
}: {
  item: LibraryItem;
  grantable: (p: DocumentPermission) => boolean;
  exclude: Principal[];
}) {
  const [principal, setPrincipal] = useState<Principal | null>(null);
  const [perms, setPerms] = useState<Set<DocumentPermission>>(new Set(['document.view']));
  const add = useLibraryMutation(() => sharingApi.addPermission(item, toInput(principal!), [...perms]));
  return (
    <form
      aria-label="Add an entry"
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (!principal) return;
        add.mutate(undefined, {
          onSuccess: () => {
            setPrincipal(null);
            setPerms(new Set(['document.view']));
          },
        });
      }}
    >
      {principal ? (
        <div className="flex items-center gap-2 rounded-[var(--radius-control)] border border-slate-200 p-2">
          <div className="min-w-0 flex-1">
            <PrincipalLabel principal={principal} />
          </div>
          <button
            type="button"
            className="rounded p-1 text-slate-400 hover:bg-slate-100"
            onClick={() => setPrincipal(null)}
            aria-label="Choose someone else"
          >
            <X className="size-4" aria-hidden />
          </button>
        </div>
      ) : (
        <PrincipalPicker label="Give access to" allowRoles exclude={exclude} onSelect={setPrincipal} />
      )}
      {principal && (
        <>
          <PermissionChecklist value={perms} onChange={setPerms} grantable={grantable} />
          <FormError error={add.error} />
          <div className="flex justify-end">
            <Button type="submit" disabled={add.isPending}>
              Add
            </Button>
          </div>
        </>
      )}
    </form>
  );
}

function EditEntryDialog({
  item,
  entry,
  grantable,
  onClose,
}: {
  item: LibraryItem;
  entry: AclEntry;
  grantable: (p: DocumentPermission) => boolean;
  onClose: () => void;
}) {
  const [perms, setPerms] = useState(new Set(entry.permissions));
  const save = useLibraryMutation(() => sharingApi.updatePermission(item, entry.id, [...perms]));
  return (
    <Dialog
      title={`Access for ${entry.principal.name}`}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={save.isPending} onClick={() => save.mutate(undefined, { onSuccess: onClose })}>
            Save
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <PermissionChecklist
          value={perms}
          onChange={setPerms}
          grantable={grantable}
          original={entry.permissions}
        />
        <FormError error={save.error} />
      </div>
    </Dialog>
  );
}

function StopInheritingDialog({
  pending,
  error,
  onCancel,
  onConfirm,
}: {
  pending: boolean;
  error: unknown;
  onCancel: () => void;
  onConfirm: (copy: boolean) => void;
}) {
  const [copy, setCopy] = useState(true);
  return (
    <Dialog
      title="Stop inheriting access?"
      description="Entries set on the folders above will no longer apply to this folder and what’s inside it. Role-based access (for example the department’s) is not affected."
      onClose={onCancel}
      footer={
        <>
          <Button variant="secondary" onClick={onCancel}>
            Cancel
          </Button>
          <Button disabled={pending} onClick={() => onConfirm(copy)}>
            Stop inheriting
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <label className="flex items-start gap-2 text-sm text-slate-700">
          <input
            type="checkbox"
            className="mt-0.5 size-4 rounded border-slate-300"
            checked={copy}
            onChange={(e) => setCopy(e.target.checked)}
          />
          <span>
            Copy the current inherited entries onto this folder
            <span className="block text-xs text-slate-500">
              Nobody loses access now; you can then remove the entries you don’t want.
            </span>
          </span>
        </label>
        <FormError error={error} />
      </div>
    </Dialog>
  );
}
