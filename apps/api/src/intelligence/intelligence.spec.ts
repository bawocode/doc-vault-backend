import { allowedTypes, leadDaysFor, normaliseDocType } from './catalog.js';
import { locateQuote } from './evidence.js';
import { assemble, entitiesFrom, extractionJsonSchema, type RawItem } from './extraction.js';
import { addDuration, amountsIn, datesIn, durationsIn } from './parse.js';

const lease = [
  {
    page: 1,
    text:
      'TENANCY AGREEMENT\nLandlord: Smith Properties Ltd\nTenant: Ada Obi\n' +
      'The term starts on 1 July 2026 and ends on 30 June 2027.\n' +
      'Rent of £1,250.00 is payable monthly.   The tenant must give two months’ written notice before the end of the term.\n' +
      'This agreement renews automatically for a further 12 months unless terminated.',
  },
];
const item = (o: Partial<RawItem> & { kind?: string; label?: string }): RawItem => {
  const { kind: _k, label: _l, ...rest } = o;
  return {
    type: 'end',
    value: '',
    quote: '',
    date: null,
    amount: null,
    currency: null,
    relative: null,
    ...rest,
  };
};

describe('catalogue', () => {
  it('narrows fact types per document type; obligations always allowed', () => {
    const t = allowedTypes('lease');
    expect(t.amount).toContain('rent');
    expect(t.amount).not.toContain('salary');
    expect(t.obligation).toEqual(['obligation']);
    expect(allowedTypes('other').amount).toContain('salary');
  });
  it('maps free-form doc types and picks lead times', () => {
    expect(normaliseDocType('Residential tenancy agreement')).toBe('lease');
    expect(normaliseDocType('UK passport')).toBe('id_document');
    expect(normaliseDocType('Gas bill')).toBe('bill');
    expect(normaliseDocType(null)).toBe('other');
    expect(leadDaysFor('id_document', 'expiry')).toEqual([180, 30]);
    expect(leadDaysFor('insurance_policy', 'expiry')).toEqual([30, 7]);
  });
  it('schema enum only offers the allowed types', () => {
    const s = extractionJsonSchema('id_document');
    const types = s.properties.items.items.properties.type.enum as readonly string[];
    expect(types).toContain('passport_number');
    expect(types).not.toContain('rent');
  });
});

describe('parsing', () => {
  it('reads dates, amounts, percentages and durations', () => {
    expect(datesIn('from 1 July 2026 to June 30, 2027 (ref 2026-07-01, 15/01/2027)')).toEqual([
      '2026-07-01',
      '2027-06-30',
      '2027-01-15',
    ]);
    expect(datesIn('31 February 2026')).toEqual([]);
    expect(amountsIn('Rent of £1,250.00 and a 4.5% rise; fee GBP 50')).toEqual([
      { value: 1250, currency: 'GBP', percent: false },
      { value: 50, currency: 'GBP', percent: false },
      { value: 4.5, currency: null, percent: true },
    ]);
    expect(durationsIn('two months’ notice and a 12-month term')).toEqual([
      { amount: 2, unit: 'months' },
      { amount: 12, unit: 'months' },
    ]);
  });
  it('adds durations with month-end clamping', () => {
    expect(addDuration('2027-06-30', { amount: 2, unit: 'months' }, 'before')).toBe('2027-04-30');
    expect(addDuration('2026-01-31', { amount: 1, unit: 'months' })).toBe('2026-02-28');
    expect(addDuration('2026-07-01', { amount: 60, unit: 'days' })).toBe('2026-08-30');
  });
});

describe('evidence', () => {
  it('finds quotes despite whitespace, curly quotes and case; partial for long quotes', () => {
    const at = locateQuote("The tenant must give two months' WRITTEN notice", lease)!;
    expect(at.match).toBe('exact');
    expect(lease[0]!.text.slice(at.start, at.end)).toBe('The tenant must give two months’ written notice');
    expect(locateQuote('Rent of £1,250.00 is payable monthly. The tenant must give', lease)?.match).toBe(
      'exact',
    );
    expect(
      locateQuote(
        'This agreement renews automatically for a further 12 months unless the landlord objects in writing',
        lease,
      )?.match,
    ).toBe('partial');
    expect(locateQuote('The deposit is £5,000', lease)).toBeNull();
  });
});

describe('assemble', () => {
  it('keeps evidenced facts, drops invented ones, re-checks values, resolves relative dates', () => {
    const { facts, dropped } = assemble({
      docType: 'lease',
      pages: lease,
      items: [
        item({ type: 'end', label: 'Lease ends', quote: 'ends on 30 June 2027', date: '2027-06-30' }),
        item({
          type: 'start',
          label: 'Lease starts',
          quote: 'The term starts on 1 July 2026',
          date: '2026-08-01',
        }), // wrong date
        item({
          kind: 'amount',
          type: 'rent',
          label: 'Rent',
          value: '£1,250 a month',
          quote: 'Rent of £1,250.00 is payable monthly',
          amount: 1250,
          currency: 'GBP',
        }),
        item({ kind: 'amount', type: 'deposit', label: 'Deposit', quote: 'Deposit of £5,000', amount: 5000 }), // not in the document
        item({ kind: 'amount', type: 'salary', label: 'Salary', quote: 'Rent of £1,250.00', amount: 1250 }), // not allowed for a lease
        item({
          type: 'notice_deadline',
          label: 'Last day to give notice',
          quote: 'two months’ written notice before the end of the term',
          relative: { anchor: 'end', amount: 2, unit: 'months', direction: 'before' },
        }),
        item({
          kind: 'review_item',
          type: 'auto_renewal',
          label: 'Renews automatically',
          value: 'Renews for 12 months unless terminated',
          quote: 'This agreement renews automatically for a further 12 months unless terminated.',
        }),
        item({
          kind: 'party',
          type: 'landlord',
          label: 'Landlord',
          value: 'Smith Properties Ltd',
          quote: 'Landlord: Smith Properties Ltd',
        }),
        item({ type: 'end', label: 'End of term', quote: 'ends on 30 June 2027', date: '2027-06-30' }), // duplicate
      ],
    });
    const by = (t: string) => facts.find((f) => f.type === t)!;
    expect(by('end')).toMatchObject({ valueDate: '2027-06-30', needsReview: false });
    expect(by('start').valueDate).toBe('2026-07-01'); // the quote wins over the model's wrong date
    expect(by('rent')).toMatchObject({ valueNum: 1250, currency: 'GBP', needsReview: false });
    expect(by('notice_deadline').valueDate).toBe('2027-04-30');
    expect(by('auto_renewal').quote).toContain('renews automatically');
    expect(lease[0]!.text.slice(by('rent').charStart, by('rent').charEnd)).toBe(by('rent').quote);
    expect(dropped.map((d) => d.reason).sort()).toEqual(['duplicate', 'quote_not_found', 'type_not_allowed']);
    expect(entitiesFrom(facts)).toEqual([
      {
        name: 'Smith Properties Ltd',
        normalised: 'smith properties',
        role: 'landlord',
        kind: 'organisation',
      },
    ]);
  });

  it('takes the date from the value text when the quote holds several dates', () => {
    const { facts } = assemble({
      docType: 'lease',
      pages: lease,
      items: [
        item({
          type: 'end',
          value: '30 June 2027',
          quote: 'The term starts on 1 July 2026 and ends on 30 June 2027.',
        }),
      ],
    });
    expect(facts[0]).toMatchObject({ valueDate: '2027-06-30', needsReview: false });
  });

  it('flags a date the quote does not state, and a relative date with no anchor', () => {
    const { facts } = assemble({
      docType: 'lease',
      pages: lease,
      items: [
        item({
          type: 'renewal',
          label: 'Renewal',
          quote: 'renews automatically for a further 12 months',
          date: '2027-07-01',
        }),
        item({
          type: 'notice_deadline',
          label: 'Notice',
          quote: 'two months’ written notice',
          relative: { anchor: 'termination', amount: 2, unit: 'months', direction: 'before' },
        }),
      ],
    });
    expect(facts.find((f) => f.type === 'renewal')!.needsReview).toBe(true);
    expect(facts.find((f) => f.type === 'notice_deadline')).toMatchObject({
      valueDate: null,
      needsReview: true,
    });
  });
});

describe('evidence wording for obligations and items to review', () => {
  const page =
    'We wish to clarify the situation regarding this payment. We sincerely apologize for the misunderstanding. ' +
    "The Tenant must not sublet the property without the Landlord's written consent. " +
    'Unless either party gives notice, this agreement will renew automatically for a further 12 months. ' +
    "If you repay early, an early settlement fee of up to 58 days' interest may apply.";
  const run = (items: { type: string; value: string; quote: string }[]) =>
    assemble({ docType: 'other', items, pages: [{ page: 1, text: page }] });

  it('drops labels the passage does not support (seen with the local model on a real letter)', () => {
    const r = run([
      {
        type: 'obligation',
        value: 'clarify',
        quote: 'We wish to clarify the situation regarding this payment.',
      },
      {
        type: 'notice_requirement',
        value: 'apology',
        quote: 'We sincerely apologize for the misunderstanding.',
      },
    ]);
    expect(r.facts).toEqual([]);
    expect(r.dropped.map((d) => d.reason)).toEqual(['wording_not_found', 'wording_not_found']);
  });

  it('keeps real obligations and review items', () => {
    const r = run([
      {
        type: 'obligation',
        value: 'no subletting',
        quote: "The Tenant must not sublet the property without the Landlord's written consent.",
      },
      {
        type: 'auto_renewal',
        value: 'renews',
        quote: 'this agreement will renew automatically for a further 12 months',
      },
      {
        type: 'early_termination_fee',
        value: 'early settlement',
        quote: "an early settlement fee of up to 58 days' interest may apply",
      },
    ]);
    expect(r.facts.map((f) => f.type)).toEqual(['obligation', 'auto_renewal', 'early_termination_fee']);
  });
});
