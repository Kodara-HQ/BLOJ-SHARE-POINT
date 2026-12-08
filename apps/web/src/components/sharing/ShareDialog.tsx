import { Check, Copy, Link2, X } from 'lucide-react';
import { useId, useState, type FormEvent } from 'react';
import { errorMessage } from '../../api/client';
import { can, formatDate, useLibraryMutation, type LibraryItem } from '../../api/library';
import {
  dateInput,
  endOfDay,
  sharingApi,
  toInput,
  useExternalLinks,
  useShares,
  useSharingSettings,
  type ExternalLink,
  type Principal,
  type Share,
} from '../../api/sharing';
import { FormError } from '../auth/PasswordErrors';
import { Alert } from '../ui/Alert';
import { Badge } from '../ui/Badge';
import { Button } from '../ui/Button';
import { Dialog } from '../ui/Dialog';
import { Skeleton } from '../ui/Skeleton';
import { PrincipalLabel, PrincipalPicker } from './PrincipalPicker';

const DAY = 86_400_000;
/** Date-input value n days from now, fixed when the dialog opens. */
const useDaysFromNow = <const T extends readonly number[]>(...days: T) =>
  useState(() => days.map((n) => dateInput(new Date(Date.now() + n * DAY))) as { [K in keyof T]: string })[0];
const inputCls =
  'h-9 w-full rounded-[var(--radius-control)] border border-slate-300 bg-white px-2 text-sm focus:border-brand-500 focus:outline-none';

/** Share dialog (docs/06 "Share dialog"). */
export function ShareDialog({ item, onClose }: { item: LibraryItem; onClose: () => void }) {
  const settings = useSharingSettings();
  const showLinks =
    item.kind === 'document' && settings.data?.externalSharingEnabled && settings.data.canCreateExternalLinks;
  return (
    <Dialog
      title={`Share “${item.name}”`}
      description={
        item.kind === 'folder'
          ? 'People you share a folder with get the same access to everything inside it.'
          : undefined
      }
      onClose={onClose}
      footer={
        <Button variant="secondary" onClick={onClose}>
          Done
        </Button>
      }
    >
      <div className="space-y-6">
        <AddShareForm item={item} />
        <PeopleWithAccess item={item} />
        {showLinks && <ExternalLinks uuid={item.uuid} canDownload={can(item, 'document.download')} />}
      </div>
    </Dialog>
  );
}

function AddShareForm({ item }: { item: LibraryItem }) {
  const ids = useId();
  const [tomorrow, maxShare] = useDaysFromNow(1, 364);
  const [recipients, setRecipients] = useState<Principal[]>([]);
  const [access, setAccess] = useState<'view' | 'edit'>('view');
  const canDownloadItem = can(item, 'document.download');
  const [download, setDownload] = useState(canDownloadItem);
  const [expires, setExpires] = useState('');
  const [message, setMessage] = useState('');
  const [done, setDone] = useState<string | null>(null);
  const share = useLibraryMutation(() =>
    sharingApi.share({
      targetType: item.kind,
      targetUuid: item.uuid,
      recipients: recipients.map((r) => toInput(r) as Exclude<ReturnType<typeof toInput>, { type: 'role' }>),
      canEdit: access === 'edit',
      canDownload: download,
      expiresAt: expires ? endOfDay(expires) : null,
      message: message.trim() || null,
    }),
  );

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!recipients.length) return;
    setDone(null);
    share.mutate(undefined, {
      onSuccess: () => {
        setDone(
          recipients.length === 1
            ? `Shared with ${recipients[0]!.name}`
            : `Shared with ${recipients.length} recipients`,
        );
        setRecipients([]);
        setMessage('');
      },
    });
  };

  return (
    <form onSubmit={submit} className="space-y-3" aria-label="Add people">
      <PrincipalPicker
        label="Add people, departments or groups"
        exclude={recipients}
        onSelect={(p) => setRecipients((r) => [...r, p])}
      />
      {recipients.length > 0 && (
        <ul className="flex flex-wrap gap-2" aria-label="Recipients">
          {recipients.map((r) => (
            <li
              key={`${r.type}:${r.key}`}
              className="flex items-center gap-1 rounded-full bg-brand-50 py-1 pr-1 pl-3 text-sm text-brand-800"
            >
              {r.name}
              <button
                type="button"
                className="rounded-full p-0.5 hover:bg-brand-100"
                onClick={() => setRecipients((all) => all.filter((x) => x !== r))}
                aria-label={`Remove ${r.name}`}
              >
                <X className="size-3.5" aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label htmlFor={`${ids}-access`} className="block text-sm font-medium text-slate-700">
            Access
          </label>
          <select
            id={`${ids}-access`}
            value={access}
            onChange={(e) => setAccess(e.target.value as 'view' | 'edit')}
            className={`mt-1 ${inputCls}`}
          >
            <option value="view">Can view</option>
            {can(item, 'document.edit') && <option value="edit">Can edit</option>}
          </select>
        </div>
        <div>
          <label htmlFor={`${ids}-expires`} className="block text-sm font-medium text-slate-700">
            Expires <span className="font-normal text-slate-500">(optional)</span>
          </label>
          <input
            id={`${ids}-expires`}
            type="date"
            value={expires}
            min={tomorrow}
            max={maxShare}
            onChange={(e) => setExpires(e.target.value)}
            className={`mt-1 ${inputCls}`}
          />
        </div>
      </div>
      <label className="flex items-center gap-2 text-sm text-slate-700">
        <input
          type="checkbox"
          checked={download}
          disabled={!canDownloadItem}
          onChange={(e) => setDownload(e.target.checked)}
          className="size-4 rounded border-slate-300"
        />
        Allow download
      </label>
      <div>
        <label htmlFor={`${ids}-message`} className="block text-sm font-medium text-slate-700">
          Message <span className="font-normal text-slate-500">(optional)</span>
        </label>
        <textarea
          id={`${ids}-message`}
          value={message}
          maxLength={500}
          rows={2}
          onChange={(e) => setMessage(e.target.value)}
          className="mt-1 w-full rounded-[var(--radius-control)] border border-slate-300 px-2 py-1.5 text-sm focus:border-brand-500 focus:outline-none"
        />
      </div>
      <FormError error={share.error} />
      {done && <Alert tone="success">{done}</Alert>}
      <div className="flex justify-end">
        <Button type="submit" disabled={!recipients.length || share.isPending}>
          Share
        </Button>
      </div>
    </form>
  );
}

function accessLabel(s: Pick<Share, 'canEdit' | 'canDownload'>): string {
  return `${s.canEdit ? 'Can edit' : 'Can view'}${s.canDownload ? '' : ' · no download'}`;
}

function PeopleWithAccess({ item }: { item: LibraryItem }) {
  const shares = useShares(item);
  const [error, setError] = useState<string | null>(null);
  const update = useLibraryMutation((v: { id: number; canEdit: boolean }) =>
    sharingApi.updateShare(v.id, { canEdit: v.canEdit }),
  );
  const revoke = useLibraryMutation((id: number) => sharingApi.revokeShare(id));
  const onError = (err: unknown) => setError(errorMessage(err));

  return (
    <section aria-labelledby="people-with-access">
      <h3 id="people-with-access" className="mb-2 text-sm font-semibold text-slate-800">
        Shared with
      </h3>
      {error && (
        <div className="mb-2">
          <Alert tone="error">{error}</Alert>
        </div>
      )}
      {shares.isPending ? (
        <Skeleton className="h-12 w-full" />
      ) : shares.isError ? (
        <Alert tone="error">{errorMessage(shares.error)}</Alert>
      ) : shares.data.length === 0 ? (
        <p className="text-sm text-slate-500">Not shared with anyone yet.</p>
      ) : (
        <ul className="divide-y divide-slate-100 rounded-[var(--radius-control)] border border-slate-200">
          {shares.data.map((s) => (
            <li key={s.id} className="flex items-center gap-3 px-3 py-2 text-sm">
              <div className="min-w-0 flex-1">
                <PrincipalLabel principal={s.recipient} muted={s.inherited} />
              </div>
              <div className="flex shrink-0 flex-col items-end gap-1 text-xs text-slate-500">
                {s.inherited ? (
                  <span>
                    {accessLabel(s)} · via {s.via?.name}
                  </span>
                ) : s.canModify && can(item, 'document.edit') ? (
                  <select
                    aria-label={`Access for ${s.recipient.name}`}
                    value={s.canEdit ? 'edit' : 'view'}
                    onChange={(e) =>
                      update.mutate({ id: s.id, canEdit: e.target.value === 'edit' }, { onError })
                    }
                    className="h-8 rounded border border-slate-300 bg-white px-1 text-sm text-slate-700"
                  >
                    <option value="view">Can view</option>
                    <option value="edit">Can edit</option>
                  </select>
                ) : (
                  <span>{accessLabel(s)}</span>
                )}
                {s.status === 'expired' ? (
                  <Badge tone="danger">Expired</Badge>
                ) : (
                  s.expiresAt && <span>Until {formatDate(s.expiresAt)}</span>
                )}
              </div>
              {s.canModify && (
                <button
                  type="button"
                  className="rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-700"
                  onClick={() => revoke.mutate(s.id, { onError })}
                  aria-label={`Stop sharing with ${s.recipient.name}`}
                >
                  <X className="size-4" aria-hidden />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function ExternalLinks({ uuid, canDownload: canDownloadItem }: { uuid: string; canDownload: boolean }) {
  const ids = useId();
  const links = useExternalLinks(uuid, true);
  const [tomorrow, inAWeek, maxLink] = useDaysFromNow(1, 7, 29);
  const [expires, setExpires] = useState(inAWeek);
  const [download, setDownload] = useState(false);
  const [password, setPassword] = useState('');
  const [created, setCreated] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const create = useLibraryMutation(() =>
    sharingApi.createLink({
      documentUuid: uuid,
      expiresAt: endOfDay(expires),
      canDownload: download,
      password: password || null,
      maxDownloads: null,
    }),
  );
  const revoke = useLibraryMutation((id: number) => sharingApi.revokeLink(id));

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setCreated(null);
    setCopied(false);
    create.mutate(undefined, {
      onSuccess: (r) => {
        setCreated(`${window.location.origin}${r.url}`);
        setPassword('');
      },
    });
  };

  return (
    <section aria-labelledby={`${ids}-heading`} className="border-t border-slate-200 pt-4">
      <h3 id={`${ids}-heading`} className="mb-1 flex items-center gap-2 text-sm font-semibold text-slate-800">
        <Link2 className="size-4" aria-hidden /> External link
      </h3>
      <p className="mb-3 text-sm text-slate-600">
        Anyone with the link can open this document without an account until it expires.
      </p>
      {created && (
        <div className="mb-3 space-y-2">
          <Alert tone="success">Link created. Copy it now: it won’t be shown again.</Alert>
          <div className="flex gap-2">
            <input
              readOnly
              value={created}
              aria-label="New link"
              className={inputCls}
              onFocus={(e) => e.target.select()}
            />
            <Button
              variant="secondary"
              onClick={() =>
                void navigator.clipboard.writeText(created).then(
                  () => setCopied(true),
                  () => setCopied(false),
                )
              }
            >
              {copied ? <Check className="size-4" aria-hidden /> : <Copy className="size-4" aria-hidden />}
              {copied ? 'Copied' : 'Copy'}
            </Button>
          </div>
        </div>
      )}
      <form onSubmit={submit} className="grid gap-3 sm:grid-cols-2" aria-label="Create external link">
        <div>
          <label htmlFor={`${ids}-exp`} className="block text-sm font-medium text-slate-700">
            Expires
          </label>
          <input
            id={`${ids}-exp`}
            type="date"
            required
            value={expires}
            min={tomorrow}
            max={maxLink}
            onChange={(e) => setExpires(e.target.value)}
            className={`mt-1 ${inputCls}`}
          />
        </div>
        <div>
          <label htmlFor={`${ids}-pw`} className="block text-sm font-medium text-slate-700">
            Password <span className="font-normal text-slate-500">(optional, 8+ characters)</span>
          </label>
          <input
            id={`${ids}-pw`}
            type="password"
            autoComplete="new-password"
            minLength={8}
            maxLength={128}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className={`mt-1 ${inputCls}`}
          />
        </div>
        <label className="flex items-center gap-2 text-sm text-slate-700">
          <input
            type="checkbox"
            checked={download}
            disabled={!canDownloadItem}
            onChange={(e) => setDownload(e.target.checked)}
            className="size-4 rounded border-slate-300"
          />
          Allow download
        </label>
        <div className="flex justify-end">
          <Button type="submit" variant="secondary" disabled={create.isPending}>
            Create link
          </Button>
        </div>
        <div className="sm:col-span-2">
          <FormError error={create.error} />
        </div>
      </form>
      {links.data && links.data.length > 0 && (
        <ul className="mt-3 divide-y divide-slate-100 rounded-[var(--radius-control)] border border-slate-200">
          {links.data.map((l) => (
            <LinkRow key={l.id} link={l} onRevoke={() => revoke.mutate(l.id)} />
          ))}
        </ul>
      )}
    </section>
  );
}

function LinkRow({ link, onRevoke }: { link: ExternalLink; onRevoke: () => void }) {
  return (
    <li className="flex items-center gap-3 px-3 py-2 text-sm">
      <Link2 className="size-4 shrink-0 text-slate-400" aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="text-slate-800">
          {link.canDownload ? 'View and download' : 'View only'}
          {link.hasPassword ? ' · password' : ''}
        </p>
        <p className="text-xs text-slate-500">
          Until {formatDate(link.expiresAt)} · {link.downloadCount} download
          {link.downloadCount === 1 ? '' : 's'}
          {link.createdBy ? ` · by ${link.createdBy.displayName}` : ''}
        </p>
      </div>
      {link.status !== 'active' && (
        <Badge tone="danger">{link.status === 'expired' ? 'Expired' : 'Used up'}</Badge>
      )}
      <button
        type="button"
        className="rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-700"
        onClick={onRevoke}
        aria-label="Delete link"
      >
        <X className="size-4" aria-hidden />
      </button>
    </li>
  );
}
