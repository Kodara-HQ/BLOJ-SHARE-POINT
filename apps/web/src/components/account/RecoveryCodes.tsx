import { Copy, Download } from 'lucide-react';
import { useState } from 'react';
import { APP_NAME } from '../../brand';
import { Alert } from '../ui/Alert';
import { Button } from '../ui/Button';

/** One-time display of fresh recovery codes, with copy and download. */
export function RecoveryCodes({ codes }: { codes: string[] }) {
  const [copied, setCopied] = useState(false);
  const text = codes.join('\n');

  function download() {
    const url = URL.createObjectURL(
      new Blob([`${APP_NAME} recovery codes\n\n${text}\n`], { type: 'text/plain' }),
    );
    const a = document.createElement('a');
    a.href = url;
    a.download = 'recovery-codes.txt';
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="space-y-3">
      <Alert tone="info">
        Save these recovery codes somewhere safe. Each one works once if you lose your phone. They won’t be
        shown again.
      </Alert>
      <ul
        aria-label="Recovery codes"
        className="grid grid-cols-2 gap-2 rounded-[var(--radius-control)] border border-slate-200 bg-slate-50 p-3 font-mono text-sm"
      >
        {codes.map((c) => (
          <li key={c}>{c}</li>
        ))}
      </ul>
      <div className="flex gap-2">
        <Button
          variant="secondary"
          onClick={() => {
            void navigator.clipboard?.writeText(text).then(() => setCopied(true));
          }}
        >
          <Copy className="size-4" aria-hidden /> {copied ? 'Copied' : 'Copy'}
        </Button>
        <Button variant="secondary" onClick={download}>
          <Download className="size-4" aria-hidden /> Download
        </Button>
      </div>
    </div>
  );
}
