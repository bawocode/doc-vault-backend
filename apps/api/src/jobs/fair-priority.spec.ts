import { fairPriority } from './queue.service.js';

describe('fairPriority (bulk uploads)', () => {
  it("puts a single upload first and keeps a batch's order", () => {
    expect(fairPriority(0)).toBe(1);
    expect(fairPriority(1)).toBe(1);
    expect([1, 2, 3].map(fairPriority)).toEqual([1, 2, 3]);
  });
  it('stays inside BullMQ limits', () => {
    expect(fairPriority(5_000_000)).toBe(100_000);
  });
});
