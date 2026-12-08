import { describe, expect, it } from 'vitest';
import { matchesMagic } from '../library/fileSniff.js';
import { blankDocx, blankFile } from './blankFiles.js';
import { crc32, unzipStored, zip } from './zip.js';

describe('zip writer', () => {
  it('computes the standard CRC-32', () => {
    expect(crc32(Buffer.from('123456789'))).toBe(0xcbf43926);
  });

  it('round-trips entries', () => {
    const z = zip([
      { name: 'a.txt', data: 'hello' },
      { name: 'dir/b.bin', data: Buffer.from([0, 1, 2]) },
    ]);
    const out = unzipStored(z);
    expect(out.get('a.txt')!.toString()).toBe('hello');
    expect([...out.get('dir/b.bin')!]).toEqual([0, 1, 2]);
  });

  it('makes blank Office files that pass the upload magic-byte check', () => {
    for (const type of ['docx', 'xlsx', 'pptx'] as const) {
      const bytes = blankFile(type);
      expect(matchesMagic(type, bytes.subarray(0, 4096))).toBe(true);
      expect(unzipStored(bytes).has('[Content_Types].xml')).toBe(true);
    }
  });

  it('escapes paragraph text', () => {
    const xml = unzipStored(blankDocx(['a < b & "c"']))
      .get('word/document.xml')!
      .toString();
    expect(xml).toContain('a &lt; b &amp; &quot;c&quot;');
  });
});
