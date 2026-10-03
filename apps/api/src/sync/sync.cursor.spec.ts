import { decodeCursor, encodeCursor } from './sync.cursor.js';

describe('sync cursor', () => {
  it('round-trips', () => {
    const c = {
      x: '12345',
      n: '12400',
      p: { xid: '12350', id: '0192a3b4-0000-7000-8000-00000000000a' },
      t: 1_700_000_000_000,
    };
    expect(decodeCursor(encodeCursor(c))).toEqual(c);
  });
  it.each([
    '',
    'not-base64-json',
    encodeCursor({ x: '1; drop table', t: 1 } as never),
    encodeCursor({ x: '1' } as never),
  ])('rejects malformed cursor %#', (raw) => {
    expect(decodeCursor(raw || undefined)).toBeNull();
  });
});
