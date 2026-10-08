import { parseQuery } from './parse-query.js';

const TODAY = '2026-10-08';
const p = (q: string) => parseQuery(q, TODAY);

describe('parseQuery (Find anything rules)', () => {
  it('answer questions about a date in a type of document', () => {
    const plan = p('When does my insurance expire?');
    expect(plan).toMatchObject({
      intent: 'answer',
      docTypes: ['insurance_policy'],
      factTypes: ['expiry'],
      confident: true,
    });
    expect(plan.understood).toEqual(expect.arrayContaining(['Insurance', 'Expiry dates']));
  });

  it('dates: relative ranges resolve against today', () => {
    expect(p('documents expiring next month').dateRange).toEqual({ from: '2026-11-01', to: '2026-11-30' });
    expect(p('bills due this month').dateRange).toEqual({ from: '2026-10-01', to: '2026-10-31' });
    expect(p('anything due in the next 30 days').dateRange).toEqual({ from: '2026-10-08', to: '2026-11-07' });
    expect(p('renewals in the next 3 months').dateRange).toEqual({ from: '2026-10-08', to: '2027-01-08' });
    expect(p('what is coming up').dateRange).toEqual({ from: '2026-10-08', to: '2027-01-06' });
    expect(p('leases ending in 2027')).toMatchObject({
      dateRange: { from: '2027-01-01', to: '2027-12-31' },
      docTypes: ['lease'],
      factTypes: ['end', 'termination'],
    });
    expect(p('expiring in March').dateRange).toEqual({ from: '2027-03-01', to: '2027-03-31' });
    expect(p('due before 15 January 2027').dateRange).toEqual({ from: null, to: '2027-01-14' });
    expect(p('starts after 2027-02-01').dateRange).toEqual({ from: '2027-02-02', to: null });
  });

  it('expired keeps both the range and the expiry type', () => {
    const plan = p('expired passports');
    expect(plan.dateRange).toEqual({ from: null, to: '2026-10-07' });
    expect(plan.factTypes).toContain('expiry');
    expect(plan.docTypes).toEqual(['id_document']);
  });

  it('amounts: currency, thousands, k, comparisons and percent', () => {
    expect(p('paid $2,400').amount).toEqual({ op: 'eq', value: 2400, currency: 'USD', percent: false });
    expect(p('rent over £1,000').amount).toEqual({ op: 'gt', value: 1000, currency: 'GBP', percent: false });
    expect(p('salary above 50k').amount).toMatchObject({ op: 'gt', value: 50_000 });
    expect(p('interest above 10%').amount).toEqual({ op: 'gt', value: 10, currency: null, percent: true });
    expect(p('bills around 120 pounds').amount).toEqual({
      op: 'approx',
      value: 120,
      currency: 'GBP',
      percent: false,
    });
    expect(p('bill for 182.40').amount).toMatchObject({ value: 182.4 });
  });

  it("years, durations and plain words aren't amounts", () => {
    expect(p('leases in 2027').amount).toBeNull();
    expect(p('next 30 days').amount).toBeNull();
    expect(p('flat 12 albion road').amount).toBeNull();
  });

  it('question words choose the kind of fact when no type is named', () => {
    expect(p('how much is my council tax?')).toMatchObject({ kinds: ['amount'], docTypes: ['tax_letter'] });
    expect(p('who is my landlord?').factTypes).toEqual(['landlord']);
    expect(p('when is the gas bill due').factTypes).toContain('payment_due');
  });

  it('names after with/from become entities; leftovers stay as text', () => {
    const plan = p('contracts with Brightway Lettings');
    expect(plan.entities).toEqual(['brightway lettings']);
    expect(p('car insurance renewal').text).toBe('car');
  });

  it('review items', () => {
    expect(p('contracts that auto-renew').factTypes).toContain('auto_renewal');
    expect(p('anything with a non-compete').factTypes).toEqual(['non_compete']);
  });

  it('nothing structured: not confident, find intent', () => {
    expect(p('holiday photos from spain')).toMatchObject({ confident: false, intent: 'find' });
    expect(p('kitchen renovation quote').confident).toBe(false);
  });
});
