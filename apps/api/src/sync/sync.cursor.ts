/**
 * Opaque sync cursor (ADR-0008), base64url JSON:
 *   x — lower bound: rows/tombstones with change_xid >= x are (re)sent
 *   n — the snapshot xmin captured on this cycle's first page; becomes the next cycle's x
 *   p — documents page key (change_xid, id) while paginating within a cycle
 *   t — when the cycle started (epoch ms) — cursors older than tombstone retention → 410
 */
export interface SyncCursor {
  x: string;
  n?: string;
  p?: { xid: string; id: string };
  t: number;
}

export const TOMBSTONE_RETENTION_MS = 90 * 86_400_000;

export function encodeCursor(c: SyncCursor): string {
  return Buffer.from(JSON.stringify(c)).toString('base64url');
}

export function decodeCursor(raw: string | undefined): SyncCursor | null {
  if (!raw) return null;
  try {
    const c = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as SyncCursor;
    const isXid = (v: unknown) => typeof v === 'string' && /^\d{1,20}$/.test(v);
    if (!isXid(c.x) || typeof c.t !== 'number') return null;
    if (c.n !== undefined && !isXid(c.n)) return null;
    if (
      c.p !== undefined &&
      (!isXid(c.p.xid) || typeof c.p.id !== 'string' || !/^[0-9a-f-]{36}$/.test(c.p.id))
    )
      return null;
    return c;
  } catch {
    return null;
  }
}
