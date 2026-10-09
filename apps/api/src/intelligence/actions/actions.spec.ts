import { compareFacts, type ComparableFact } from './compare.js';
import { contactsIn, dialable } from './contacts.js';

describe('contactsIn', () => {
  it('finds emails and phone numbers, with offsets', () => {
    const text =
      'Brightway Lettings Ltd\nEmail: Lettings@Brightway.example\nTel: 020 7946 0000\nAccount 4690-4880';
    const hits = contactsIn(text);
    expect(hits.map((h) => [h.kind, h.value])).toEqual([
      ['email', 'lettings@brightway.example'],
      ['phone', '020 7946 0000'],
    ]);
    for (const h of hits) expect(text.slice(h.start, h.end).toLowerCase()).toBe(h.value.toLowerCase());
    expect(dialable('+44 (20) 7946-0000')).toBe('+442079460000');
  });

  it("account numbers, dates and amounts aren't phone numbers", () => {
    expect(contactsIn('Account number: 12345678901 Sort code 20-00-00')).toEqual([]);
    expect(contactsIn('Policy NG-290129 valid 01/02/2027 to 01/02/2028')).toEqual([]);
    expect(contactsIn('Call us on +1 (555) 010-0199 any time').map((h) => h.kind)).toEqual(['phone']);
  });
});

describe('compareFacts', () => {
  const f = (type: string, kind: string, v: Partial<ComparableFact>): ComparableFact => ({
    id: `${type}-${v.valueText}`,
    kind,
    type,
    label: type,
    valueText: '',
    valueDate: null,
    valueNum: null,
    currency: null,
    unit: null,
    quote: 'q',
    page: 1,
    charStart: 0,
    charEnd: 1,
    ...v,
  });

  it('pairs facts by type, amounts first, and marks what changed', () => {
    const rows = compareFacts(
      [
        f('landlord', 'party', { valueText: 'Brightway Lettings Ltd' }),
        f('rent', 'amount', { valueText: '£1,250', valueNum: 1250, currency: 'GBP' }),
        f('notice_period', 'term', { valueText: '1 month', valueNum: 1, unit: 'month' }),
        f('obligation', 'obligation', { valueText: 'must not sublet' }),
      ],
      [
        f('landlord', 'party', { valueText: 'brightway lettings ltd' }),
        f('rent', 'amount', { valueText: '£1,320', valueNum: 1320, currency: 'GBP' }),
        f('notice_period', 'term', { valueText: '2 months', valueNum: 2, unit: 'month' }),
        f('auto_renewal', 'review_item', { valueText: 'renews' }),
      ],
    );
    expect(rows.map((r) => [r.type, r.changed])).toEqual([
      ['rent', true],
      ['notice_period', true],
      ['landlord', false],
      ['auto_renewal', true],
    ]);
    expect(rows.find((r) => r.type === 'auto_renewal')!.before).toBeNull();
  });
});
