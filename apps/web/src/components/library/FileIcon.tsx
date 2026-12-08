import { fileKindFor, type FileKind } from '@dmcs/shared';
import clsx from 'clsx';
import {
  File,
  FileArchive,
  FileImage,
  FileSpreadsheet,
  FileText,
  FileType2,
  Presentation,
  type LucideIcon,
} from 'lucide-react';

const ICONS: Record<FileKind, { icon: LucideIcon; color: string }> = {
  word: { icon: FileText, color: 'text-file-word' },
  excel: { icon: FileSpreadsheet, color: 'text-file-excel' },
  powerpoint: { icon: Presentation, color: 'text-file-powerpoint' },
  pdf: { icon: FileType2, color: 'text-file-pdf' },
  image: { icon: FileImage, color: 'text-file-image' },
  text: { icon: FileText, color: 'text-file-text' },
  archive: { icon: FileArchive, color: 'text-file-archive' },
  other: { icon: File, color: 'text-file-other' },
};

/** File-type icon with a text extension label so type never relies on colour alone (docs/06 §1). */
export function FileIcon({ filename, size = 'md' }: { filename: string; size?: 'sm' | 'md' | 'lg' }) {
  const kind = fileKindFor(filename);
  const { icon: Icon, color } = ICONS[kind];
  const ext = filename.includes('.') ? filename.split('.').pop()!.toUpperCase().slice(0, 4) : '';
  const box = { sm: 'size-5', md: 'size-8', lg: 'size-12' }[size];
  return (
    <span className="relative inline-flex shrink-0" title={ext ? `${ext} file` : 'File'}>
      <Icon className={clsx(box, color)} aria-hidden data-kind={kind} />
      {ext && size !== 'sm' && (
        <span className="absolute -right-1 -bottom-1 rounded bg-white px-0.5 text-[9px] leading-3 font-bold text-slate-700 shadow-sm">
          {ext}
        </span>
      )}
    </span>
  );
}
