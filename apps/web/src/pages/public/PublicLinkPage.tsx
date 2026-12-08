import { Download, Eye } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { useParams } from 'react-router';
import { formatBytes, formatDate } from '../../api/library';
import { AuthLayout } from '../../components/auth/AuthLayout';
import { FileIcon } from '../../components/library/FileIcon';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { Field } from '../../components/ui/Field';
import { Skeleton } from '../../components/ui/Skeleton';

interface PublicLink {
  name: string;
  extension: string;
  sizeBytes: number;
  expiresAt: string;
  canDownload: boolean;
  canPreview: boolean;
  requiresPassword: boolean;
}

/** Plain fetch: this page has no session, so a 401 here must never trigger a token refresh. */
async function publicRequest(path: string, body?: object): Promise<Response> {
  const res = await fetch(`/api/v1/public/links/${path}`, {
    method: body ? 'POST' : 'GET',
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
    credentials: 'omit',
  });
  if (!res.ok) {
    const err = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
    throw new Error(err?.error?.message ?? 'Something went wrong. Try again.');
  }
  return res;
}

/** Page for external share links (/s/:token). Only reachable when external sharing is enabled. */
export function PublicLinkPage() {
  const { token = '' } = useParams();
  const [link, setLink] = useState<PublicLink | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<{ url: string; type: string } | null>(null);

  useEffect(() => {
    publicRequest(encodeURIComponent(token)).then(
      async (r) => setLink((await r.json()) as PublicLink),
      (err: Error) => setLoadError(err.message),
    );
  }, [token]);
  useEffect(
    () => () => {
      if (preview) URL.revokeObjectURL(preview.url);
    },
    [preview],
  );

  const fetchFile = async (inline: boolean) => {
    setError(null);
    setBusy(true);
    try {
      const res = await publicRequest(`${encodeURIComponent(token)}/file`, {
        password: password || null,
        inline,
      });
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      if (inline) {
        setPreview({ url, type: blob.type });
      } else {
        const a = document.createElement('a');
        a.href = url;
        a.download = link!.name;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 10_000);
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (loadError) {
    return (
      <AuthLayout title="Link unavailable">
        <Alert tone="error">{loadError}</Alert>
      </AuthLayout>
    );
  }
  if (!link) {
    return (
      <AuthLayout title="Opening shared file…">
        <Skeleton className="h-16 w-full" />
      </AuthLayout>
    );
  }

  const submit = (e: FormEvent) => {
    e.preventDefault();
    void fetchFile(!link.canDownload);
  };

  return (
    <AuthLayout
      title="A file was shared with you"
      subtitle={`Available until ${formatDate(link.expiresAt)}.`}
    >
      <div className="space-y-4">
        <div className="flex items-center gap-3 rounded-[var(--radius-control)] border border-slate-200 p-3">
          <FileIcon filename={link.name} size="sm" />
          <div className="min-w-0">
            <p className="truncate font-medium text-slate-900" title={link.name}>
              {link.name}
            </p>
            <p className="text-xs text-slate-500">{formatBytes(link.sizeBytes)}</p>
          </div>
        </div>
        <form onSubmit={submit} className="space-y-3">
          {link.requiresPassword && (
            <Field
              label="Password"
              type="password"
              autoComplete="off"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          )}
          {error && <Alert tone="error">{error}</Alert>}
          <div className="flex flex-wrap gap-2">
            {link.canDownload && (
              <Button type="submit" disabled={busy}>
                <Download className="size-4" aria-hidden /> Download
              </Button>
            )}
            {link.canPreview && (
              <Button
                type={link.canDownload ? 'button' : 'submit'}
                variant={link.canDownload ? 'secondary' : 'primary'}
                disabled={busy}
                onClick={link.canDownload ? () => void fetchFile(true) : undefined}
              >
                <Eye className="size-4" aria-hidden /> View
              </Button>
            )}
          </div>
          {!link.canDownload && !link.canPreview && (
            <Alert tone="info">
              This file type can’t be shown in the browser and the link doesn’t allow downloads.
            </Alert>
          )}
        </form>
        {preview &&
          (preview.type.startsWith('image/') ? (
            <img src={preview.url} alt={link.name} className="max-h-[60vh] w-full rounded object-contain" />
          ) : (
            <iframe
              title={link.name}
              src={preview.url}
              className="h-[60vh] w-full rounded border border-slate-200"
            />
          ))}
      </div>
    </AuthLayout>
  );
}
