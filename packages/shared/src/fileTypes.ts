export type FileKind = 'word' | 'excel' | 'powerpoint' | 'pdf' | 'image' | 'text' | 'archive' | 'other';

/** ONLYOFFICE documentType for editable/viewable office formats. */
export type EditorDocumentType = 'word' | 'cell' | 'slide' | 'pdf';

export interface FileTypeInfo {
  extension: string;
  mimeTypes: readonly string[];
  kind: FileKind;
  /** Can be opened in ONLYOFFICE (view at least). */
  editorType?: EditorDocumentType;
  /** Can be edited and saved back as the same format in ONLYOFFICE. */
  editable?: boolean;
}

export const FILE_TYPES: readonly FileTypeInfo[] = [
  {
    extension: 'docx',
    kind: 'word',
    editorType: 'word',
    editable: true,
    mimeTypes: ['application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
  },
  { extension: 'doc', kind: 'word', editorType: 'word', mimeTypes: ['application/msword'] },
  {
    extension: 'odt',
    kind: 'word',
    editorType: 'word',
    editable: true,
    mimeTypes: ['application/vnd.oasis.opendocument.text'],
  },
  { extension: 'rtf', kind: 'word', editorType: 'word', mimeTypes: ['application/rtf', 'text/rtf'] },
  {
    extension: 'xlsx',
    kind: 'excel',
    editorType: 'cell',
    editable: true,
    mimeTypes: ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
  },
  { extension: 'xls', kind: 'excel', editorType: 'cell', mimeTypes: ['application/vnd.ms-excel'] },
  {
    extension: 'ods',
    kind: 'excel',
    editorType: 'cell',
    editable: true,
    mimeTypes: ['application/vnd.oasis.opendocument.spreadsheet'],
  },
  { extension: 'csv', kind: 'excel', editorType: 'cell', mimeTypes: ['text/csv'] },
  {
    extension: 'pptx',
    kind: 'powerpoint',
    editorType: 'slide',
    editable: true,
    mimeTypes: ['application/vnd.openxmlformats-officedocument.presentationml.presentation'],
  },
  { extension: 'ppt', kind: 'powerpoint', editorType: 'slide', mimeTypes: ['application/vnd.ms-powerpoint'] },
  {
    extension: 'odp',
    kind: 'powerpoint',
    editorType: 'slide',
    editable: true,
    mimeTypes: ['application/vnd.oasis.opendocument.presentation'],
  },
  { extension: 'pdf', kind: 'pdf', editorType: 'pdf', mimeTypes: ['application/pdf'] },
  { extension: 'txt', kind: 'text', editorType: 'word', mimeTypes: ['text/plain'] },
  { extension: 'jpg', kind: 'image', mimeTypes: ['image/jpeg'] },
  { extension: 'jpeg', kind: 'image', mimeTypes: ['image/jpeg'] },
  { extension: 'png', kind: 'image', mimeTypes: ['image/png'] },
  { extension: 'gif', kind: 'image', mimeTypes: ['image/gif'] },
  { extension: 'zip', kind: 'archive', mimeTypes: ['application/zip'] },
];

const byExtension = new Map(FILE_TYPES.map((t) => [t.extension, t]));

/** Lower-cased extension of a filename without the dot, or '' if none. */
export function extensionOf(filename: string): string {
  const base = filename.split(/[\\/]/).pop() ?? '';
  const dot = base.lastIndexOf('.');
  if (dot <= 0 || dot === base.length - 1) return '';
  return base.slice(dot + 1).toLowerCase();
}

export function fileTypeFor(filenameOrExtension: string): FileTypeInfo | undefined {
  const ext = filenameOrExtension.includes('.')
    ? extensionOf(filenameOrExtension)
    : filenameOrExtension.toLowerCase();
  return byExtension.get(ext);
}

export function fileKindFor(filenameOrExtension: string): FileKind {
  return fileTypeFor(filenameOrExtension)?.kind ?? 'other';
}

export const DEFAULT_ALLOWED_EXTENSIONS: readonly string[] = FILE_TYPES.map((t) => t.extension);
