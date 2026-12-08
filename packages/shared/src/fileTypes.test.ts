import { describe, expect, it } from 'vitest';
import { extensionOf, fileKindFor, fileTypeFor } from './fileTypes.js';

describe('extensionOf', () => {
  it.each([
    ['Budget 2027.XLSX', 'xlsx'],
    ['archive.tar.gz', 'gz'],
    ['no-extension', ''],
    ['.hidden', ''],
    ['trailing.', ''],
    ['C:\\temp\\evil.docx', 'docx'],
    ['../../etc/passwd.txt', 'txt'],
  ])('%s -> %s', (name, ext) => {
    expect(extensionOf(name)).toBe(ext);
  });
});

describe('fileTypeFor', () => {
  it('marks OOXML formats as editable', () => {
    expect(fileTypeFor('report.docx')).toMatchObject({ editorType: 'word', editable: true });
    expect(fileTypeFor('xlsx')).toMatchObject({ editorType: 'cell', editable: true });
    expect(fileTypeFor('deck.pptx')).toMatchObject({ editorType: 'slide', editable: true });
  });

  it('returns undefined / other for unknown types', () => {
    expect(fileTypeFor('virus.exe')).toBeUndefined();
    expect(fileKindFor('virus.exe')).toBe('other');
  });
});
