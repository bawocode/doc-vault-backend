import type { DocType, FactKind } from '../catalog.js';
import { emptyPlan, hasStructure, type QueryPlan } from './plan.js';

/**
 * The fast, model-free half of "Find anything" (plan F3): common query shapes become a QueryPlan
 * in microseconds — document types, fact types, amounts with comparisons, date ranges ("expiring
 * next month", "in 2027"), intent. Whatever isn't recognised stays as text. Names are matched
 * against the user's own entities in SQL, so they needn't be parsed here.
 */
export function parseQuery(raw: string, today: string): QueryPlan {
  const plan = emptyPlan();
  let q = ` ${raw.toLowerCase().replace(/[‘’]/g, "'").replace(/\s+/g, ' ').trim()} `;
  const take = (re: RegExp) => {
    const m = re.exec(q);
    if (m) q = q.replace(m[0], ' ');
    return m;
  };
  const add = <T>(xs: T[], ...ys: T[]) => ys.forEach((y) => xs.includes(y) || xs.push(y));

  // Intent first (from the original wording).
  const lead = raw.trim().toLowerCase();
  if (
    /^(when|what|what's|whats|how much|how long|how many|who|which|is|are|does|do|did|where)\b/.test(lead) ||
    lead.endsWith('?')
  ) {
    plan.intent = 'answer';
  } else if (/^(all|list|show( me)?( all)?|every)\b/.test(lead)) plan.intent = 'list';

  // Amounts before dates, so "£2,400" isn't read as a year and "2027" isn't read as money.
  const amount = takeAmount(q);
  if (amount) {
    q = q.replace(amount.match, ' ');
    plan.amount = amount.amount;
    plan.understood.push(amountLabel(amount.amount));
  }

  const range = takeDateRange(q, today);
  if (range) {
    if (range.match) q = q.replace(range.match, ' ');
    plan.dateRange = range.range;
    plan.understood.push(range.label);
  }

  for (const [re, types, label] of FACT_WORDS) {
    if (take(re)) {
      add(plan.factTypes, ...types);
      add(plan.understood, label);
    }
  }
  for (const [re, type, label] of DOC_WORDS) {
    if (take(re)) {
      add(plan.docTypes, type);
      add(plan.understood, label);
    }
  }

  // Question words name the kind of fact when no type did ("when…" → dates).
  if (plan.factTypes.length === 0) {
    const kind: FactKind | null = /^when\b/.test(lead)
      ? 'date_event'
      : /^how much\b/.test(lead)
        ? 'amount'
        : /^who\b/.test(lead)
          ? 'party'
          : /^how long\b/.test(lead)
            ? 'term'
            : null;
    if (kind) plan.kinds.push(kind);
  }
  if (plan.dateRange && plan.factTypes.length === 0 && plan.kinds.length === 0) plan.kinds.push('date_event');
  if (plan.amount && plan.factTypes.length === 0 && plan.kinds.length === 0) plan.kinds.push('amount');

  // "with Brightway", "from Thames Energy": a name to look for among the parties.
  const named = /\b(?:with|from|by|to|between)\s+([a-z0-9][\w&'.-]*(?:\s+[a-z0-9][\w&'.-]*){0,3})/.exec(q);
  if (named) {
    const name = named[1]!
      .split(' ')
      .filter((w) => !STOP.has(w))
      .join(' ');
    if (name.length >= 3) plan.entities.push(name);
  }

  plan.text = q
    .replace(/[?.,!;:"]/g, ' ')
    .split(' ')
    .filter((w) => w && !STOP.has(w))
    .join(' ');
  const leftover = plan.text ? plan.text.split(' ').length : 0;
  // A name alone isn't enough: it only counts once it matches one of the user's parties (in SQL).
  plan.confident = hasStructure({ ...plan, entities: [] }) && leftover <= 3;
  return plan;
}

const STOP = new Set(
  (
    'a an the my our your me i we you of for to in on at by with from and or is are was were be been do does did ' +
    'when what whats which who how much long many where show list all every find any some that this these those ' +
    'have has had there it its documents document docs doc files file one ones please can could should would will ' +
    'about between than more less over under above below around approx approximately up get got need know tell'
  ).split(' '),
);

const FACT_WORDS: [RegExp, string[], string][] = [
  [/\bauto[- ]?renew\w*\b/, ['auto_renewal'], 'Auto-renewal'],
  [/\bexpir\w*\b/, ['expiry'], 'Expiry dates'],
  [/\brenew\w*\b/, ['renewal', 'auto_renewal'], 'Renewals'],
  [/\bnotice period\b/, ['notice_period'], 'Notice period'],
  [/\bnotice\b/, ['notice_deadline', 'notice_period', 'notice_requirement'], 'Notice'],
  [/\b(due|deadline|pay by|payable)\b/, ['payment_due', 'tax_deadline', 'notice_deadline'], 'Due dates'],
  [/\b(start|starts|begin|begins|commence\w*)\b/, ['start', 'effective'], 'Start dates'],
  [/\b(end|ends|ending|finish\w*)\b/, ['end', 'termination'], 'End dates'],
  [/\bprobation\w*\b/, ['probation_end', 'probation_period'], 'Probation'],
  [/\bappointment\w*\b/, ['appointment'], 'Appointments'],
  [/\brent\b/, ['rent'], 'Rent'],
  [/\bdeposit\w*\b/, ['deposit', 'deposit_conditions'], 'Deposit'],
  [/\b(salary|salaries|wage|wages|pay rise)\b/, ['salary'], 'Salary'],
  [/\bnet pay\b|\btake[- ]home\b/, ['net_pay'], 'Net pay'],
  [/\bbonus\w*\b/, ['bonus'], 'Bonus'],
  [/\bpremium\w*\b/, ['premium'], 'Premium'],
  [/\b(price increase|price rise|increase)\b/, ['price_increase'], 'Price increases'],
  [/\b(price|cost|costs)\b/, ['price', 'total_due'], 'Price'],
  [/\blate fee\w*\b|\bpenalt\w*\b/, ['penalty', 'late_fee'], 'Penalties'],
  [/\b(cancellation|early termination|exit) fee\w*\b/, ['early_termination_fee'], 'Early termination fees'],
  [/\bfees?\b/, ['fee'], 'Fees'],
  [/\bbalance\b/, ['balance'], 'Balance'],
  [/\b(interest|apr)\b/, ['interest_rate'], 'Interest rate'],
  [/\bexcess\b/, ['excess'], 'Excess'],
  [/\blandlord\w*\b/, ['landlord'], 'Landlord'],
  [/\btenant\w*\b/, ['tenant'], 'Tenant'],
  [/\bemployer\w*\b/, ['employer'], 'Employer'],
  [/\binsurer\w*\b/, ['insurer'], 'Insurer'],
  [/\blender\w*\b/, ['lender'], 'Lender'],
  [/\bpolicy (number|no)\b/, ['policy_number'], 'Policy number'],
  [/\baccount (number|no)\b/, ['account_number'], 'Account number'],
  [/\bpassport (number|no)\b/, ['passport_number'], 'Passport number'],
  [/\b(licen[cs]e) (number|no)\b/, ['licence_number'], 'Licence number'],
  [/\bserial (number|no)\b/, ['serial_number'], 'Serial number'],
  [/\binvoice (number|no)\b/, ['invoice_number'], 'Invoice number'],
  [/\b(reference|ref)( number| no)?\b/, ['reference'], 'Reference'],
  [/\bnon[- ]?compete\b/, ['non_compete'], 'Non-compete'],
  [/\bnon[- ]?solicit\w*\b/, ['non_solicit'], 'Non-solicit'],
  [/\bconfidential\w*\b/, ['confidentiality'], 'Confidentiality'],
  [/\barbitration\b/, ['arbitration'], 'Arbitration'],
  [/\bliabilit\w*\b/, ['liability_limit'], 'Liability'],
  [/\bexclusiv\w*\b/, ['exclusivity'], 'Exclusivity'],
  [/\bobligation\w*\b|\bmust\b/, ['obligation'], 'Obligations'],
];

const DOC_WORDS: [RegExp, DocType, string][] = [
  [/\b(insurance|insured|policy|policies)\b/, 'insurance_policy', 'Insurance'],
  [
    /\b(passports?|visas?|driving licen[cs]es?|driver'?s licen[cs]es?|id cards?|identity documents?)\b/,
    'id_document',
    'ID documents',
  ],
  [/\b(leases?|tenanc(y|ies)|rental agreements?)\b/, 'lease', 'Leases'],
  [/\b(employment|job|offer letters?|work contracts?)\b/, 'employment_contract', 'Employment'],
  [/\b(payslips?|pay slips?|pay stubs?)\b/, 'payslip', 'Payslips'],
  [/\b(bills?|invoices?|utilit(y|ies)|statements?)\b/, 'bill', 'Bills'],
  [/\b(warrant(y|ies)|guarantees?)\b/, 'warranty', 'Warranties'],
  [/\b(loans?|mortgages?|credit agreements?)\b/, 'loan_agreement', 'Loans'],
  [/\b(tax|taxes|hmrc|irs)\b/, 'tax_letter', 'Tax'],
  [/\b(subscriptions?|memberships?)\b/, 'subscription', 'Subscriptions'],
  [/\b(certificates?|diplomas?|qualifications?)\b/, 'certificate', 'Certificates'],
  [/\breceipts?\b/, 'receipt', 'Receipts'],
];

// ---- amounts -------------------------------------------------------------------------------------

const CURRENCY: Record<string, string> = {
  '£': 'GBP',
  $: 'USD',
  '€': 'EUR',
  '₦': 'NGN',
  gbp: 'GBP',
  usd: 'USD',
  eur: 'EUR',
  ngn: 'NGN',
  pound: 'GBP',
  pounds: 'GBP',
  dollar: 'USD',
  dollars: 'USD',
  euro: 'EUR',
  euros: 'EUR',
  naira: 'NGN',
};
const AMOUNT_RE =
  /(?:\b(over|above|more than|greater than|at least|under|below|less than|at most|around|about|approx(?:imately)?|roughly)\s+|([<>]=?|~)\s*)?(£|\$|€|₦|\b(?:gbp|usd|eur|ngn)\s?)?(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)\s?(k\b|m\b)?\s?(%|percent\b|\b(?:gbp|usd|eur|ngn|pounds?|dollars?|euros?|naira)\b)?/g;

function takeAmount(q: string): { match: string; amount: NonNullable<QueryPlan['amount']> } | null {
  for (const m of q.matchAll(AMOUNT_RE)) {
    const [whole, word, sym, cur, num, mult, suffix] = m;
    const value = Number(num!.replace(/,/g, '')) * (mult === 'k' ? 1_000 : mult === 'm' ? 1_000_000 : 1);
    const currencyRaw =
      (cur ?? '').trim() || (suffix && suffix !== '%' && suffix !== 'percent' ? suffix : '');
    const currency = currencyRaw ? (CURRENCY[currencyRaw] ?? null) : null;
    const percent = suffix === '%' || suffix === 'percent';
    const compared = Boolean(word || sym);
    const year = !currency && !percent && !mult && /^(19|20)\d\d$/.test(num!);
    const looksLikeMoney =
      currency !== null || percent || Boolean(mult) || num!.includes(',') || num!.includes('.');
    // A bare number counts only when compared ("over 500") or money-shaped; never a year or "30 days".
    if (year || (!looksLikeMoney && !compared)) continue;
    if (/^\s*(days?|weeks?|months?|years?)\b/.test(q.slice(m.index! + whole.length))) continue;
    const w = (word ?? sym ?? '').trim();
    const op: 'eq' | 'approx' | 'gt' | 'lt' = /over|above|more|greater|least|>/.test(w)
      ? 'gt'
      : /under|below|less|most|</.test(w)
        ? 'lt'
        : /around|about|approx|roughly|~/.test(w)
          ? 'approx'
          : 'eq';
    return { match: whole, amount: { op, value, currency, percent } };
  }
  return null;
}

function amountLabel(a: NonNullable<QueryPlan['amount']>): string {
  const sym = { GBP: '£', USD: '$', EUR: '€', NGN: '₦' }[a.currency ?? ''] ?? '';
  const v = a.percent ? `${a.value}%` : `${sym}${a.value.toLocaleString('en-GB')}`;
  return { eq: v, approx: `About ${v}`, gt: `Over ${v}`, lt: `Under ${v}` }[a.op];
}

// ---- dates ---------------------------------------------------------------------------------------

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MONTH_RE =
  '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const NUM_WORDS: Record<string, number> = {
  a: 1,
  an: 1,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  twelve: 12,
};

interface Day {
  y: number;
  m: number;
  d: number;
}
const parseDay = (s: string): Day => ({ y: +s.slice(0, 4), m: +s.slice(5, 7), d: +s.slice(8, 10) });
const fmt = (x: Day) => `${x.y}-${String(x.m).padStart(2, '0')}-${String(x.d).padStart(2, '0')}`;
const toDate = (x: Day) => new Date(Date.UTC(x.y, x.m - 1, x.d));
const fromDate = (t: Date): Day => ({ y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() });
const addDays = (x: Day, n: number) => fromDate(new Date(toDate(x).getTime() + n * 86_400_000));
const addMonths = (x: Day, n: number): Day => {
  const t = x.y * 12 + x.m - 1 + n;
  const y = Math.floor(t / 12);
  const m = (t % 12) + 1;
  return { y, m, d: Math.min(x.d, lastDay(y, m)) };
};
const lastDay = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();
const monthIndex = (word: string) => MONTHS.indexOf(word.slice(0, 3)) + 1;

/** match: the text to remove from the query ('' keeps it). */
interface Range {
  match: string;
  range: { from: string | null; to: string | null };
  label: string;
}

function takeDateRange(q: string, todayIso: string): Range | null {
  const today = parseDay(todayIso);
  const r = (match: string, from: Day | null, to: Day | null, label: string): Range => ({
    match,
    range: { from: from && fmt(from), to: to && fmt(to) },
    label,
  });
  let m: RegExpExecArray | null;

  if ((m = /\b(already expired|expired|overdue|past|passed|lapsed)\b/.exec(q))) {
    // "expired" also names the fact type ("expired passports"), so it stays in the query.
    return r(/expired/.test(m[0]) ? '' : m[0], null, addDays(today, -1), 'Already passed');
  }
  if (
    (m =
      /\b(?:in|within|over)? ?(?:the )?next (\d+|a|an|one|two|three|four|five|six|twelve) (day|week|month|year)s?\b/.exec(
        q,
      ))
  ) {
    const n = Number(m[1]) || NUM_WORDS[m[1]!] || 1;
    const end =
      m[2] === 'day'
        ? addDays(today, n)
        : m[2] === 'week'
          ? addDays(today, 7 * n)
          : addMonths(today, m[2] === 'month' ? n : 12 * n);
    return r(m[0], today, end, `Next ${n} ${m[2]}${n > 1 ? 's' : ''}`);
  }
  if ((m = /\b(?:upcoming|coming up|soon|in the coming months)\b/.exec(q)))
    return r(m[0], today, addDays(today, 90), 'Next 90 days');
  if ((m = /\bthis week\b/.exec(q))) return r(m[0], today, addDays(today, 7), 'This week');
  if ((m = /\bnext week\b/.exec(q))) return r(m[0], addDays(today, 7), addDays(today, 14), 'Next week');
  if ((m = /\bthis month\b/.exec(q)))
    return r(m[0], { ...today, d: 1 }, { ...today, d: lastDay(today.y, today.m) }, 'This month');
  if ((m = /\bnext month\b/.exec(q))) {
    const n = addMonths({ ...today, d: 1 }, 1);
    return r(m[0], n, { ...n, d: lastDay(n.y, n.m) }, 'Next month');
  }
  if ((m = /\bthis year\b/.exec(q)))
    return r(m[0], { y: today.y, m: 1, d: 1 }, { y: today.y, m: 12, d: 31 }, `In ${today.y}`);
  if ((m = /\bnext year\b/.exec(q)))
    return r(m[0], { y: today.y + 1, m: 1, d: 1 }, { y: today.y + 1, m: 12, d: 31 }, `In ${today.y + 1}`);

  // A specific day: "18 March 2027", "2027-03-18", "18/03/2027", optionally before/after/on.
  const dayRe = new RegExp(
    `\\b(before|after|by|until|on)?\\s?(?:(\\d{1,2})(?:st|nd|rd|th)? ${MONTH_RE},? (\\d{4})|(\\d{4})-(\\d{2})-(\\d{2})|(\\d{1,2})/(\\d{1,2})/(\\d{4}))\\b`,
  );
  if ((m = dayRe.exec(q))) {
    const day: Day = m[2]
      ? { y: +m[4]!, m: monthIndex(m[3]!), d: +m[2] }
      : m[5]
        ? { y: +m[5], m: +m[6]!, d: +m[7]! }
        : { y: +m[10]!, m: +m[9]!, d: +m[8]! };
    if (day.m < 1 || day.m > 12 || day.d < 1 || day.d > lastDay(day.y, day.m)) return null;
    return bounded(m[0], m[1], day, day, fmt(day), r);
  }
  // A month: "in March 2027", "before March", "March".
  const monthRe = new RegExp(`\\b(before|after|by|until|in|during)?\\s?${MONTH_RE}(?:,? (\\d{4}))?\\b`);
  if ((m = monthRe.exec(q)) && !(m[2] === 'may' && !m[1] && !m[3])) {
    const mi = monthIndex(m[2]!);
    const y = m[3] ? +m[3] : mi >= today.m ? today.y : today.y + 1;
    const from = { y, m: mi, d: 1 };
    const label = `${m[2]![0]!.toUpperCase()}${m[2]!.slice(1)} ${y}`;
    return bounded(m[0], m[1], from, { y, m: mi, d: lastDay(y, mi) }, label, r);
  }
  // A year: "in 2027", "before 2028".
  if ((m = /\b(before|after|by|until|in|during)?\s?((?:19|20)\d\d)\b/.exec(q))) {
    const y = +m[2]!;
    return bounded(m[0], m[1], { y, m: 1, d: 1 }, { y, m: 12, d: 31 }, String(y), r);
  }
  return null;
}

function bounded(
  match: string,
  word: string | undefined,
  from: Day,
  to: Day,
  label: string,
  r: (match: string, from: Day | null, to: Day | null, label: string) => Range,
): Range {
  if (word === 'before' || word === 'by' || word === 'until') {
    return r(
      match,
      null,
      word === 'before' ? addDays(from, -1) : to,
      `${word === 'before' ? 'Before' : 'By'} ${label}`,
    );
  }
  if (word === 'after') return r(match, addDays(to, 1), null, `After ${label}`);
  return r(match, from, to, label);
}
