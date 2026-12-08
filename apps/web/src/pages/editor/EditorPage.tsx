import { useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Save, Users } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { errorMessage } from '../../api/client';
import { editorApi, READ_ONLY_MESSAGES, useCollaborators, type EditorConfig } from '../../api/editor';
import { libraryKeys, useDocument } from '../../api/library';
import { FileIcon } from '../../components/library/FileIcon';
import { Alert } from '../../components/ui/Alert';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { ErrorState } from '../../components/ui/ErrorState';
import { Skeleton } from '../../components/ui/Skeleton';

interface DocEditorInstance {
  destroyEditor?: () => void;
}
declare global {
  interface Window {
    DocsAPI?: {
      DocEditor: new (placeholderId: string, config: Record<string, unknown>) => DocEditorInstance;
    };
  }
}

const scripts = new Map<string, Promise<void>>();

/** Loads the Document Server's api.js once per URL. */
function loadScript(src: string): Promise<void> {
  let p = scripts.get(src);
  if (!p) {
    p = new Promise<void>((resolve, reject) => {
      const el = document.createElement('script');
      el.src = src;
      el.async = true;
      el.onload = () => resolve();
      el.onerror = () => {
        scripts.delete(src);
        el.remove();
        reject(new Error('The document editor couldn’t be loaded. Try again in a moment.'));
      };
      document.head.append(el);
    });
    scripts.set(src, p);
  }
  return p;
}

const initials = (name: string) =>
  name
    .split(/\s+/)
    .map((w) => w[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();

/** Full-screen ONLYOFFICE editor for one document (docs/01 §4). */
export function EditorPage() {
  const { uuid = '' } = useParams();
  const [params] = useSearchParams();
  const requested = params.get('mode') === 'view' ? 'view' : 'edit';
  const doc = useDocument(uuid);
  const queryClient = useQueryClient();
  const [config, setConfig] = useState<EditorConfig | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState<{ tone: 'success' | 'info' | 'error'; text: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const editorRef = useRef<DocEditorInstance | null>(null);
  const collaborators = useCollaborators(uuid, config?.mode === 'edit');

  useEffect(() => {
    let cancelled = false;
    editorApi
      .config(uuid, requested)
      .then(async (cfg) => {
        const base = cfg.documentServerUrl.endsWith('/')
          ? cfg.documentServerUrl
          : `${cfg.documentServerUrl}/`;
        await loadScript(`${base}web-apps/apps/api/documents/api.js`);
        if (cancelled) return;
        if (!window.DocsAPI) throw new Error('The document editor couldn’t be loaded.');
        setConfig(cfg);
        editorRef.current = new window.DocsAPI.DocEditor('dmcs-editor', {
          ...cfg.config,
          token: cfg.token,
          width: '100%',
          height: '100%',
        });
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err);
      });
    return () => {
      cancelled = true;
      editorRef.current?.destroyEditor?.();
      editorRef.current = null;
      // Saves arrive after the editor closes: refresh the document and its versions.
      void queryClient.invalidateQueries({ queryKey: libraryKeys.all });
    };
  }, [uuid, requested, queryClient]);

  useEffect(() => {
    if (!doc.data) return;
    const previous = document.title;
    document.title = `${doc.data.name} · Editor`;
    return () => {
      document.title = previous;
    };
  }, [doc.data]);

  const saveNow = async () => {
    setSaving(true);
    setNotice(null);
    try {
      const res = await editorApi.forceSave(uuid);
      setNotice(
        res.saved
          ? { tone: 'success', text: 'Saved as a new version.' }
          : { tone: 'info', text: 'No unsaved changes.' },
      );
      void queryClient.invalidateQueries({ queryKey: libraryKeys.versions(uuid) });
    } catch (err) {
      setNotice({ tone: 'error', text: errorMessage(err) });
    } finally {
      setSaving(false);
    }
  };

  const others = (collaborators.data ?? []).length;
  const back = doc.data ? `/folders/${doc.data.folderUuid}` : '/';

  return (
    <div className="flex h-dvh flex-col bg-slate-100">
      <header className="flex h-12 shrink-0 items-center gap-3 border-b border-slate-200 bg-white px-3">
        <Link
          to={back}
          className="rounded p-1.5 text-slate-600 hover:bg-slate-100"
          aria-label="Back to the folder"
        >
          <ArrowLeft className="size-5" aria-hidden />
        </Link>
        {doc.data ? (
          <div className="flex min-w-0 items-center gap-2">
            <FileIcon filename={doc.data.name} size="sm" />
            <h1 className="truncate text-sm font-semibold text-slate-900" title={doc.data.name}>
              {doc.data.name}
            </h1>
          </div>
        ) : (
          <Skeleton className="h-5 w-48" />
        )}
        {config && (
          <Badge tone={config.mode === 'edit' ? 'brand' : 'neutral'}>
            {config.mode === 'edit' ? 'Editing' : 'Read-only'}
          </Badge>
        )}
        <div className="ml-auto flex items-center gap-3">
          {config?.mode === 'edit' && others > 0 && (
            <div className="flex items-center gap-1.5" aria-label={`${others} people editing`}>
              <Users className="size-4 text-slate-500" aria-hidden />
              <div className="flex -space-x-1.5">
                {collaborators.data!.slice(0, 5).map((c) => (
                  <span
                    key={c.uuid}
                    title={c.displayName}
                    className="inline-flex size-7 items-center justify-center rounded-full border-2 border-white bg-brand-600 text-[11px] font-semibold text-white"
                  >
                    {initials(c.displayName)}
                  </span>
                ))}
              </div>
              {others > 5 && <span className="text-xs text-slate-500">+{others - 5}</span>}
            </div>
          )}
          {config?.mode === 'edit' && (
            <Button variant="secondary" onClick={() => void saveNow()} disabled={saving}>
              <Save className="size-4" aria-hidden /> {saving ? 'Saving…' : 'Save version now'}
            </Button>
          )}
        </div>
      </header>
      {config?.readOnlyReason && requested === 'edit' && (
        <div className="border-b border-amber-200 bg-amber-50 px-4 py-2 text-sm text-amber-900">
          {READ_ONLY_MESSAGES[config.readOnlyReason]}
        </div>
      )}
      {notice && (
        <div className="fixed right-4 bottom-4 z-50 max-w-sm">
          <Alert tone={notice.tone}>{notice.text}</Alert>
        </div>
      )}
      <main className="relative min-h-0 flex-1">
        {error ? (
          <div className="mx-auto max-w-lg p-8">
            <ErrorState error={error} />
          </div>
        ) : (
          <>
            {!config && (
              <div className="absolute inset-0 flex items-center justify-center text-sm text-slate-500">
                Opening the editor…
              </div>
            )}
            <div id="dmcs-editor" className="h-full w-full" />
          </>
        )}
      </main>
    </div>
  );
}
