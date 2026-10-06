import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { safeSegment, Zip, type ZipEntry } from './zip-writer.js';

/** Builds an archive the way the export does, optionally "resuming" from a checkpoint halfway. */
function build(files: { name: string; data: Buffer }[], resumeAfter?: number): Buffer {
  const { dosTime, dosDate } = Zip.dos(new Date('2026-10-06T10:20:30Z'));
  const chunks: Buffer[] = [];
  let offset = 0;
  let entries: ZipEntry[] = [];
  const write = (b: Buffer) => {
    chunks.push(b);
    offset += b.length;
  };
  files.forEach((f, i) => {
    const entryOffset = offset;
    write(Zip.localHeader(f.name, dosTime, dosDate));
    // Data in pieces, CRC accumulated, as when streaming from S3.
    let crc = 0;
    for (let p = 0; p < f.data.length; p += 7) {
      const piece = f.data.subarray(p, p + 7);
      crc = Zip.crc(piece, crc);
      write(piece);
    }
    write(Zip.dataDescriptor(crc, f.data.length));
    entries.push({ name: f.name, crc32: crc, size: f.data.length, offset: entryOffset, dosTime, dosDate });
    if (resumeAfter === i) entries = JSON.parse(JSON.stringify(entries)) as ZipEntry[]; // checkpoint round-trip
  });
  write(Zip.end(entries, offset));
  return Buffer.concat(chunks);
}

describe('ZIP64 writer (export, PRIV-2)', () => {
  const files = [
    { name: 'Finance/Lease Agreement — Flat 4B.pdf', data: Buffer.from('%PDF-1.7 lease '.repeat(100)) },
    { name: 'Uncategorised/notes.docx', data: Buffer.from([0, 1, 2, 3, 255, 254]) },
    { name: 'index.json', data: Buffer.from('{"documents":[]}') },
    { name: 'empty.txt', data: Buffer.alloc(0) },
  ];

  it('is read by unzip and Python zipfile with every file intact (UTF-8 names, empty file)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dv-zip-'));
    try {
      const path = join(dir, 'export.zip');
      writeFileSync(path, build(files, 1));
      expect(execFileSync('unzip', ['-t', path]).toString()).toMatch(/No errors detected/);
      const out = execFileSync('python3', [
        '-c',
        'import sys,zipfile,json; z=zipfile.ZipFile(sys.argv[1]); print(json.dumps({i.filename: z.read(i).hex() for i in z.infolist()}))',
        path,
      ]).toString();
      const read = JSON.parse(out) as Record<string, string>;
      for (const f of files) expect(read[f.name]).toBe(f.data.toString('hex'));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('makes safe path segments', () => {
    expect(safeSegment('a/b\\c:d*e?"f<g>|h')).toBe('a b c d e f g h');
    expect(safeSegment('  ..hidden.  ')).toBe('hidden');
    expect(safeSegment('CON')).toBe('Untitled');
    expect(safeSegment('')).toBe('Untitled');
    expect(safeSegment('x'.repeat(300))).toHaveLength(120);
  });
});
