import { crc32 } from 'node:zlib';

/** One file already written: what the central directory needs. */
export interface ZipEntry {
  name: string;
  crc32: number;
  size: number;
  offset: number;
  dosTime: number;
  dosDate: number;
}

const VERSION = 45; // ZIP64
const FLAGS = 0x0008 | 0x0800; // sizes in a data descriptor; UTF-8 names
const STORED = 0;
const FFFF = 0xffff;
const FFFFFFFF = 0xffffffff;

/**
 * Minimal streaming ZIP64 writer for the export (PRIV-2): entries are STORED (originals are already
 * compressed), sizes follow each entry in a ZIP64 data descriptor, and everything is ZIP64 so archives
 * and files past 4 GB work. Stateless helpers, so an export can checkpoint (offset + entries) and resume.
 */
export const Zip = {
  localHeader(name: string, dosTime: number, dosDate: number): Buffer {
    const n = Buffer.from(name, 'utf8');
    const extra = Buffer.alloc(20);
    extra.writeUInt16LE(0x0001, 0); // ZIP64 extended information
    extra.writeUInt16LE(16, 2); // sizes are 0 here; real values follow in the descriptor
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0);
    h.writeUInt16LE(VERSION, 4);
    h.writeUInt16LE(FLAGS, 6);
    h.writeUInt16LE(STORED, 8);
    h.writeUInt16LE(dosTime, 10);
    h.writeUInt16LE(dosDate, 12);
    h.writeUInt32LE(0, 14); // crc: in the descriptor
    h.writeUInt32LE(FFFFFFFF, 18);
    h.writeUInt32LE(FFFFFFFF, 22);
    h.writeUInt16LE(n.length, 26);
    h.writeUInt16LE(extra.length, 28);
    return Buffer.concat([h, n, extra]);
  },

  dataDescriptor(crc: number, size: number): Buffer {
    const d = Buffer.alloc(24);
    d.writeUInt32LE(0x08074b50, 0);
    d.writeUInt32LE(crc >>> 0, 4);
    d.writeBigUInt64LE(BigInt(size), 8);
    d.writeBigUInt64LE(BigInt(size), 16);
    return d;
  },

  /** Central directory + ZIP64 end records + end of central directory, starting at `cdOffset`. */
  end(entries: ZipEntry[], cdOffset: number): Buffer {
    const records = entries.map((e) => {
      const n = Buffer.from(e.name, 'utf8');
      const extra = Buffer.alloc(28);
      extra.writeUInt16LE(0x0001, 0);
      extra.writeUInt16LE(24, 2);
      extra.writeBigUInt64LE(BigInt(e.size), 4);
      extra.writeBigUInt64LE(BigInt(e.size), 12);
      extra.writeBigUInt64LE(BigInt(e.offset), 20);
      const h = Buffer.alloc(46);
      h.writeUInt32LE(0x02014b50, 0);
      h.writeUInt16LE((3 << 8) | VERSION, 4); // made by Unix
      h.writeUInt16LE(VERSION, 6);
      h.writeUInt16LE(FLAGS, 8);
      h.writeUInt16LE(STORED, 10);
      h.writeUInt16LE(e.dosTime, 12);
      h.writeUInt16LE(e.dosDate, 14);
      h.writeUInt32LE(e.crc32 >>> 0, 16);
      h.writeUInt32LE(FFFFFFFF, 20);
      h.writeUInt32LE(FFFFFFFF, 24);
      h.writeUInt16LE(n.length, 28);
      h.writeUInt16LE(extra.length, 30);
      h.writeUInt16LE(0, 32); // comment
      h.writeUInt16LE(0, 34); // disk
      h.writeUInt16LE(0, 36); // internal attributes
      h.writeUInt32LE((0o100644 << 16) >>> 0, 38); // regular file, rw-r--r--
      h.writeUInt32LE(FFFFFFFF, 42);
      return Buffer.concat([h, n, extra]);
    });
    const cd = Buffer.concat(records);
    const z64Offset = cdOffset + cd.length;
    const z64 = Buffer.alloc(56);
    z64.writeUInt32LE(0x06064b50, 0);
    z64.writeBigUInt64LE(44n, 4);
    z64.writeUInt16LE((3 << 8) | VERSION, 12);
    z64.writeUInt16LE(VERSION, 14);
    z64.writeUInt32LE(0, 16);
    z64.writeUInt32LE(0, 20);
    z64.writeBigUInt64LE(BigInt(entries.length), 24);
    z64.writeBigUInt64LE(BigInt(entries.length), 32);
    z64.writeBigUInt64LE(BigInt(cd.length), 40);
    z64.writeBigUInt64LE(BigInt(cdOffset), 48);
    const locator = Buffer.alloc(20);
    locator.writeUInt32LE(0x07064b50, 0);
    locator.writeUInt32LE(0, 4);
    locator.writeBigUInt64LE(BigInt(z64Offset), 8);
    locator.writeUInt32LE(1, 16);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(0, 4);
    eocd.writeUInt16LE(0, 6);
    eocd.writeUInt16LE(FFFF, 8);
    eocd.writeUInt16LE(FFFF, 10);
    eocd.writeUInt32LE(FFFFFFFF, 12);
    eocd.writeUInt32LE(FFFFFFFF, 16);
    eocd.writeUInt16LE(0, 20);
    return Buffer.concat([cd, z64, locator, eocd]);
  },

  crc: (data: Buffer, previous = 0): number => crc32(data, previous),

  /** MS-DOS date and time fields (local wall clock is the ZIP convention; we use UTC). */
  dos(d: Date): { dosTime: number; dosDate: number } {
    return {
      dosTime: (d.getUTCHours() << 11) | (d.getUTCMinutes() << 5) | Math.floor(d.getUTCSeconds() / 2),
      dosDate:
        ((Math.max(d.getUTCFullYear(), 1980) - 1980) << 9) | ((d.getUTCMonth() + 1) << 5) | d.getUTCDate(),
    };
  },
};

/** A safe path segment for a ZIP entry: no separators, control characters or reserved names. */
export function safeSegment(s: string, fallback = 'Untitled'): string {
  const cleaned = s
    .normalize('NFC')
    // eslint-disable-next-line no-control-regex -- control characters are exactly what's stripped
    .replace(/[\u0000-\u001f\u007f<>:"/\\|?*]+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+|[.\s]+$/g, '')
    .slice(0, 120);
  return cleaned && !/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(cleaned) ? cleaned : fallback;
}
