/**
 * Synthetic gold set for Document Intelligence (plan §2.4; decision 2026-10-08: synthetic, no personal
 * data). 12 realistic templates × variants from a seeded generator = documents with known answers.
 * Used by the extraction eval (real model) and, with the fake model, by CI fixtures.
 */
import type { DocType } from '../catalog.js';

export interface Expected {
  kind: string;
  type: string;
  /** YYYY-MM-DD for dates, a number for amounts/terms, or a substring for text values. */
  value: string | number;
}

export interface GoldDoc {
  id: string;
  docType: DocType;
  title: string;
  pages: string[];
  expected: Expected[];
}

/** Deterministic PRNG (mulberry32) so the set is identical on every run. */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];
const PEOPLE = [
  'Ada Obi',
  'James Carter',
  'Priya Shah',
  'Tomasz Nowak',
  'Chloe Martin',
  'Kwame Mensah',
  'Sofia Rossi',
  'Liam Walsh',
];
const ORGS = [
  'Brightway Lettings Ltd',
  'Northgate Insurance plc',
  'Helix Software Ltd',
  'Camden Council',
  'Thames Energy Ltd',
  'Orbit Mobile Ltd',
  'Crestline Bank plc',
  'Apex Appliances Ltd',
];

type Gen = () => number;
const pick = <T>(r: Gen, xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!;
const int = (r: Gen, lo: number, hi: number) => lo + Math.floor(r() * (hi - lo + 1));
const pad = (n: number) => String(n).padStart(2, '0');

interface D {
  y: number;
  m: number;
  d: number;
}
const date = (r: Gen, y0 = 2026, y1 = 2028): D => ({ y: int(r, y0, y1), m: int(r, 1, 12), d: int(r, 1, 28) });
const iso = (x: D) => `${x.y}-${pad(x.m)}-${pad(x.d)}`;
const longDate = (x: D) => `${x.d} ${MONTHS[x.m - 1]} ${x.y}`;
const usDate = (x: D) => `${MONTHS[x.m - 1]} ${x.d}, ${x.y}`;
const numDate = (x: D) => `${pad(x.d)}/${pad(x.m)}/${x.y}`;
const plusMonths = (x: D, n: number): D => {
  const t = x.y * 12 + x.m - 1 + n;
  return { y: Math.floor(t / 12), m: (t % 12) + 1, d: x.d };
};
const money = (n: number) =>
  n.toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const TEMPLATES: Record<string, (r: Gen) => Omit<GoldDoc, 'id'>> = {
  lease(r) {
    const landlord = pick(r, ORGS);
    const tenant = pick(r, PEOPLE);
    const start = date(r, 2026, 2027);
    const end = plusMonths(start, 12);
    end.d = Math.max(1, start.d - 1);
    const rent = int(r, 8, 25) * 100;
    const deposit = rent + int(r, 0, 4) * 50;
    const notice = int(r, 1, 3);
    const property = `Flat ${int(r, 1, 30)}, ${int(r, 2, 90)} Albion Road, London`;
    return {
      docType: 'lease',
      title: 'Assured Shorthold Tenancy Agreement',
      pages: [
        `ASSURED SHORTHOLD TENANCY AGREEMENT\nThis agreement is made between ${landlord} (the Landlord) and ${tenant} (the Tenant).\n` +
          `Property: ${property}.\nThe tenancy begins on ${longDate(start)} and ends on ${longDate(end)}.\n` +
          `The rent is £${money(rent)} per month, payable in advance on the first day of each month.\n` +
          `A deposit of £${money(deposit)} is held in a government-approved scheme.`,
        `TERMINATION\nThe Tenant must give ${['one', 'two', 'three'][notice - 1]} months' written notice before the end of the tenancy.\n` +
          `RENEWAL\nUnless either party gives notice, this agreement will renew automatically for a further 12 months.\n` +
          `The Tenant must not sublet the property without the Landlord's written consent.`,
      ],
      expected: [
        { kind: 'date_event', type: 'start', value: iso(start) },
        { kind: 'date_event', type: 'end', value: iso(end) },
        { kind: 'amount', type: 'rent', value: rent },
        { kind: 'amount', type: 'deposit', value: deposit },
        { kind: 'party', type: 'landlord', value: landlord },
        { kind: 'party', type: 'tenant', value: tenant },
        { kind: 'place', type: 'address', value: property },
        { kind: 'term', type: 'notice_period', value: notice },
        { kind: 'review_item', type: 'auto_renewal', value: 'renew' },
      ],
    };
  },
  employment(r) {
    const employer = pick(r, ORGS);
    const employee = pick(r, PEOPLE);
    const start = date(r, 2026, 2027);
    const probation = int(r, 3, 6);
    const salary = int(r, 28, 95) * 1000;
    const notice = pick(r, [30, 60, 90]);
    return {
      docType: 'employment_contract',
      title: 'Contract of Employment',
      pages: [
        `CONTRACT OF EMPLOYMENT\nEmployer: ${employer}\nEmployee: ${employee}\nJob title: Operations Analyst\n` +
          `Your employment starts on ${usDate(start)}. The first ${probation} months are a probationary period.\n` +
          `Your annual salary is £${money(salary)}, paid monthly in arrears on the last working day of the month.`,
        `NOTICE\nAfter probation, either party must give ${notice} days' written notice to end this contract.\n` +
          `RESTRICTIONS\nFor 6 months after leaving, you must not work for a direct competitor within the United Kingdom.\n` +
          `You must keep all company information confidential during and after your employment.`,
      ],
      expected: [
        { kind: 'date_event', type: 'start', value: iso(start) },
        { kind: 'amount', type: 'salary', value: salary },
        { kind: 'party', type: 'employer', value: employer },
        { kind: 'party', type: 'employee', value: employee },
        { kind: 'term', type: 'probation_period', value: probation },
        { kind: 'term', type: 'notice_period', value: notice },
        { kind: 'review_item', type: 'non_compete', value: 'competitor' },
        { kind: 'review_item', type: 'confidentiality', value: 'confidential' },
      ],
    };
  },
  insurance(r) {
    const insurer = pick(r, ['Northgate Insurance plc', 'Admiral Cover Ltd', 'Harbour Mutual plc']);
    const holder = pick(r, PEOPLE);
    const start = date(r, 2026, 2027);
    const expiry = plusMonths(start, 12);
    expiry.d = Math.max(1, start.d - 1);
    const premium = int(r, 250, 1400) + 0.5 * int(r, 0, 1);
    const excess = pick(r, [100, 250, 350, 500]);
    const policy = `NG-${int(r, 100000, 999999)}`;
    return {
      docType: 'insurance_policy',
      title: 'Motor Insurance Policy Schedule',
      pages: [
        `MOTOR INSURANCE – POLICY SCHEDULE\nInsurer: ${insurer}\nPolicyholder: ${holder}\nPolicy number: ${policy}\n` +
          `Period of cover: ${numDate(start)} to ${numDate(expiry)}\nAnnual premium: £${money(premium)}\nCompulsory excess: £${money(excess)}`,
        `RENEWAL\nWe will renew your policy automatically each year unless you tell us not to. We will write to you 21 days before renewal.`,
      ],
      expected: [
        { kind: 'date_event', type: 'start', value: iso(start) },
        { kind: 'date_event', type: 'expiry', value: iso(expiry) },
        { kind: 'amount', type: 'premium', value: premium },
        { kind: 'amount', type: 'excess', value: excess },
        { kind: 'identifier', type: 'policy_number', value: policy },
        { kind: 'party', type: 'insurer', value: insurer },
        { kind: 'review_item', type: 'auto_renewal', value: 'renew' },
      ],
    };
  },
  passport(r) {
    const holder = pick(r, PEOPLE);
    const issue = date(r, 2018, 2025);
    const expiry = { ...issue, y: issue.y + 10 };
    const no = String(int(r, 100000000, 999999999));
    return {
      docType: 'id_document',
      title: 'Passport',
      pages: [
        `UNITED KINGDOM OF GREAT BRITAIN AND NORTHERN IRELAND\nPASSPORT\nSurname/Given names: ${holder}\nPassport No.: ${no}\n` +
          `Date of issue: ${longDate(issue)}\nDate of expiry: ${longDate(expiry)}\nAuthority: HMPO`,
      ],
      expected: [
        { kind: 'date_event', type: 'issue', value: iso(issue) },
        { kind: 'date_event', type: 'expiry', value: iso(expiry) },
        { kind: 'identifier', type: 'passport_number', value: no },
        { kind: 'party', type: 'holder', value: holder },
      ],
    };
  },
  licence(r) {
    const holder = pick(r, PEOPLE);
    const expiry = date(r, 2027, 2034);
    const no = `${holder.split(' ')[1]!.toUpperCase().padEnd(5, '9').slice(0, 5)}${int(r, 100000, 999999)}AB${int(r, 1, 9)}`;
    return {
      docType: 'id_document',
      title: 'Driving licence',
      pages: [
        `DRIVING LICENCE\n1. ${holder.split(' ')[1]!.toUpperCase()}\n2. ${holder.split(' ')[0]!.toUpperCase()}\n4b. Valid until ${numDate(expiry)}\n5. Licence number ${no}\n4c. DVLA`,
      ],
      expected: [
        { kind: 'date_event', type: 'expiry', value: iso(expiry) },
        { kind: 'identifier', type: 'licence_number', value: no },
      ],
    };
  },
  payslip(r) {
    const employer = pick(r, ORGS);
    const employee = pick(r, PEOPLE);
    const gross = int(r, 2200, 7800) + 0.25 * int(r, 0, 3);
    const tax = Math.round(gross * 0.2 * 100) / 100;
    const net = Math.round((gross - tax - 120) * 100) / 100;
    const pay = date(r, 2026, 2026);
    return {
      docType: 'payslip',
      title: 'Payslip',
      pages: [
        `PAYSLIP – ${employer}\nEmployee: ${employee}\nPay date: ${longDate(pay)}\nGross pay £${money(gross)}\nIncome tax £${money(tax)}\n` +
          `National Insurance £120.00\nNet pay £${money(net)}`,
      ],
      expected: [
        { kind: 'amount', type: 'salary', value: gross },
        { kind: 'amount', type: 'tax', value: tax },
        { kind: 'amount', type: 'net_pay', value: net },
        { kind: 'party', type: 'employer', value: employer },
      ],
    };
  },
  bill(r) {
    const provider = pick(r, ['Thames Energy Ltd', 'Orbit Mobile Ltd', 'Riverside Water plc']);
    const due = date(r, 2026, 2027);
    const total = int(r, 30, 420) + 0.01 * int(r, 0, 99);
    const account = `${int(r, 1000, 9999)}-${int(r, 1000, 9999)}`;
    return {
      docType: 'bill',
      title: 'Your bill',
      pages: [
        `${provider.toUpperCase()}\nAccount number: ${account}\nYour bill\nAmount due: £${money(total)}\nPlease pay by ${longDate(due)}.\n` +
          `A late payment charge of £12.00 may apply if we don't receive payment by the due date.`,
      ],
      expected: [
        { kind: 'date_event', type: 'payment_due', value: iso(due) },
        { kind: 'amount', type: 'total_due', value: total },
        { kind: 'identifier', type: 'account_number', value: account },
        { kind: 'party', type: 'provider', value: provider },
        { kind: 'review_item', type: 'late_fee', value: 'late payment' },
      ],
    };
  },
  warranty(r) {
    const seller = pick(r, ['Apex Appliances Ltd', 'Volt Electronics Ltd']);
    const purchase = date(r, 2025, 2026);
    const years = int(r, 1, 5);
    const expiry = { ...purchase, y: purchase.y + years };
    const serial = `SN${int(r, 1000000, 9999999)}`;
    return {
      docType: 'warranty',
      title: 'Extended warranty certificate',
      pages: [
        `EXTENDED WARRANTY CERTIFICATE\nRetailer: ${seller}\nProduct: Washing machine WM-${int(r, 100, 999)}\nSerial number: ${serial}\n` +
          `Purchase date: ${longDate(purchase)}\nThis warranty covers parts and labour for ${years} year${years > 1 ? 's' : ''} and expires on ${longDate(expiry)}.`,
      ],
      expected: [
        { kind: 'date_event', type: 'expiry', value: iso(expiry) },
        { kind: 'identifier', type: 'serial_number', value: serial },
        { kind: 'party', type: 'provider', value: seller },
      ],
    };
  },
  loan(r) {
    const lender = pick(r, ['Crestline Bank plc', 'Harbour Finance Ltd']);
    const borrower = pick(r, PEOPLE);
    const amount = int(r, 3, 40) * 500;
    const rate = pick(r, [6.9, 8.4, 10.5, 12.9, 14.2]);
    const first = date(r, 2026, 2027);
    const months = pick(r, [24, 36, 48, 60]);
    return {
      docType: 'loan_agreement',
      title: 'Personal Loan Agreement',
      pages: [
        `PERSONAL LOAN AGREEMENT\nLender: ${lender}\nBorrower: ${borrower}\nAmount of credit: £${money(amount)}\nInterest rate: ${rate}% fixed per year\n` +
          `Term: ${months} months. Your first monthly repayment is due on ${longDate(first)}.\n` +
          `If you repay early, an early settlement fee of up to 58 days' interest may apply.`,
      ],
      expected: [
        { kind: 'amount', type: 'balance', value: amount },
        { kind: 'amount', type: 'interest_rate', value: rate },
        { kind: 'date_event', type: 'payment_due', value: iso(first) },
        { kind: 'term', type: 'term_length', value: months },
        { kind: 'party', type: 'lender', value: lender },
        { kind: 'review_item', type: 'early_termination_fee', value: 'early settlement' },
      ],
    };
  },
  tax(r) {
    const deadline = { y: int(r, 2027, 2028), m: 1, d: 31 };
    const owed = int(r, 200, 6000) + 0.5 * int(r, 0, 1);
    const ref = `${int(r, 10000, 99999)} ${int(r, 10000, 99999)}`;
    return {
      docType: 'tax_letter',
      title: 'Self Assessment statement',
      pages: [
        `HM Revenue & Customs\nSelf Assessment Statement\nUnique Taxpayer Reference (UTR): ${ref}\nAmount due: £${money(owed)}\n` +
          `You must pay by ${longDate(deadline)}. Interest will be charged on late payments and you may have to pay a penalty.`,
      ],
      expected: [
        { kind: 'date_event', type: 'tax_deadline', value: iso(deadline) },
        { kind: 'amount', type: 'total_due', value: owed },
        { kind: 'identifier', type: 'reference', value: ref },
      ],
    };
  },
  subscription(r) {
    const provider = pick(r, ['StreamBox Ltd', 'FitLife Gyms Ltd', 'CloudSafe Ltd']);
    const renew = date(r, 2026, 2027);
    const price = pick(r, [7.99, 12.99, 29.99, 49.0, 119.0]);
    return {
      docType: 'subscription',
      title: 'Membership confirmation',
      pages: [
        `${provider} – membership confirmation\nPlan: Annual\nPrice: £${money(price)} per year\nYour membership renews automatically on ${usDate(renew)}.\n` +
          `To cancel, tell us at least 14 days before your renewal date.`,
      ],
      expected: [
        { kind: 'date_event', type: 'renewal', value: iso(renew) },
        { kind: 'amount', type: 'price', value: price },
        { kind: 'party', type: 'provider', value: provider },
        { kind: 'review_item', type: 'auto_renewal', value: 'renews automatically' },
      ],
    };
  },
  certificate(r) {
    const holder = pick(r, PEOPLE);
    const issue = date(r, 2024, 2026);
    const expiry = { ...issue, y: issue.y + 3 };
    const ref = `CERT-${int(r, 10000, 99999)}`;
    return {
      docType: 'certificate',
      title: 'First Aid at Work certificate',
      pages: [
        `CERTIFICATE OF COMPETENCE\nThis certifies that ${holder} has completed First Aid at Work.\nCertificate number: ${ref}\n` +
          `Issued: ${longDate(issue)}\nValid until: ${longDate(expiry)}\nRequalification is required before the expiry date.`,
      ],
      expected: [
        { kind: 'date_event', type: 'issue', value: iso(issue) },
        { kind: 'date_event', type: 'expiry', value: iso(expiry) },
        { kind: 'identifier', type: 'reference', value: ref },
        { kind: 'party', type: 'holder', value: holder },
      ],
    };
  },
};

/** The gold set: every template × `variants`, seeded. */
export function goldSet(variants = 6, seed = 20261008): GoldDoc[] {
  const out: GoldDoc[] = [];
  let n = 0;
  for (const [name, make] of Object.entries(TEMPLATES)) {
    for (let v = 0; v < variants; v++) {
      const r = rng(seed + n++ * 7919);
      out.push({ id: `${name}-${v + 1}`, ...make(r) });
    }
  }
  return out;
}
