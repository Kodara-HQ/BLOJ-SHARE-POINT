import { describe, expect, it } from 'vitest';
import { matchesMagic } from './fileSniff.js';
import { firstFreeName, nameProblem, numberedName, sanitizeFilename } from './names.js';

const zip = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0]);
const odt = Buffer.concat([
  Buffer.from([0x50, 0x4b, 0x03, 0x04]),
  Buffer.alloc(26),
  Buffer.from('mimetypeapplication/vnd.oasis.opendocument.text'),
]);

describe('sanitizeFilename', () => {
  it.each([
    ['../../etc/passwd.pdf', 'passwd.pdf'],
    ['C:\\Windows\\system32\\evil.docx', 'evil.docx'],
    ['  report .pdf  ', 'report .pdf'],
    ['a<b>c:d|e?.txt', 'a_b_c_d_e_.txt'],
    ['.hidden.pdf', 'hidden.pdf'],
    ['name.pdf...', 'name.pdf'],
    ['%22quoted%22.pdf', '_quoted_.pdf'],
    ['line%0Abreak.pdf', 'line break.pdf'],
    ['tab\there.pdf', 'tab_here.pdf'],
    ['Cafe\u0301.pdf', 'Café.pdf'],
  ])('%s -> %s', (input, expected) => {
    expect(sanitizeFilename(input)).toBe(expected);
  });

  it('keeps the extension when truncating', () => {
    const long = sanitizeFilename(`${'x'.repeat(400)}.docx`);
    expect(long).toHaveLength(255);
    expect(long.endsWith('.docx')).toBe(true);
  });
});

describe('names', () => {
  it('validates typed names', () => {
    expect(nameProblem('Budgets')).toBeNull();
    for (const bad of ['', '.', '..', 'a/b', 'a\\b', 'end.', 'end ', 'x'.repeat(256)]) {
      expect(nameProblem(bad), bad).not.toBeNull();
    }
  });

  it('numbers duplicates the way MySQL compares them', () => {
    expect(numberedName('Plan.docx', 2)).toBe('Plan (2).docx');
    expect(numberedName('Folder', 1)).toBe('Folder (1)');
    expect(firstFreeName('Plan.docx', ['plan.docx', 'PLAN (1).docx'])).toBe('Plan (2).docx');
    expect(firstFreeName('Résumé.pdf', ['resume.pdf'])).toBe('Résumé (1).pdf');
    expect(firstFreeName('New.pdf', ['Other.pdf'])).toBe('New.pdf');
  });
});

describe('matchesMagic', () => {
  it('accepts real signatures', () => {
    expect(matchesMagic('pdf', Buffer.from('%PDF-1.7'))).toBe(true);
    expect(matchesMagic('docx', zip)).toBe(true);
    expect(matchesMagic('zip', zip)).toBe(true);
    expect(matchesMagic('odt', odt)).toBe(true);
    expect(matchesMagic('doc', Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]))).toBe(true);
    expect(matchesMagic('png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe(true);
    expect(matchesMagic('jpg', Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe(true);
    expect(matchesMagic('gif', Buffer.from('GIF89a'))).toBe(true);
    expect(matchesMagic('rtf', Buffer.from('{\\rtf1\\ansi'))).toBe(true);
    expect(matchesMagic('csv', Buffer.from('a,b,c\n1,2,3\n'))).toBe(true);
  });

  it('rejects mismatches and disguised content', () => {
    expect(matchesMagic('pdf', Buffer.from('MZ\x90\x00'))).toBe(false);
    expect(matchesMagic('docx', odt)).toBe(false); // an ODF package renamed to .docx
    expect(matchesMagic('ods', odt)).toBe(false);
    expect(matchesMagic('txt', Buffer.from('MZ binary'))).toBe(false);
    expect(matchesMagic('txt', Buffer.from('  <html><script>x</script>'))).toBe(false);
    expect(matchesMagic('txt', Buffer.from('<svg onload=alert(1)>'))).toBe(false);
    expect(matchesMagic('txt', Buffer.from([0x61, 0x00, 0x62]))).toBe(false);
    expect(matchesMagic('png', Buffer.from('%PDF-'))).toBe(false);
    expect(matchesMagic('exe', Buffer.from('MZ'))).toBe(false);
  });
});
