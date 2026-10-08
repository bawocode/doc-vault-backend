/**
 * What Document Intelligence extracts (docs/plans/document-intelligence.md §2). The model only fills
 * slots from this catalogue — per document type, the allowed fact types narrow its JSON schema — and
 * never invents categories. Review items are a fixed, reviewable list.
 */
export const DOC_TYPES = [
  'lease',
  'employment_contract',
  'insurance_policy',
  'id_document',
  'payslip',
  'bill',
  'warranty',
  'loan_agreement',
  'tax_letter',
  'subscription',
  'certificate',
  'receipt',
  'other',
] as const;
export type DocType = (typeof DOC_TYPES)[number];

export const FACT_KINDS = ['date_event', 'amount', 'party', 'identifier', 'term', 'obligation', 'review_item'] as const;
export type FactKind = (typeof FACT_KINDS)[number];

export const FACT_TYPES = {
  date_event: [
    'expiry', 'renewal', 'notice_deadline', 'payment_due', 'start', 'end', 'probation_end', 'effective',
    'issue', 'appointment', 'termination', 'tax_deadline', 'review_date',
  ],
  amount: [
    'salary', 'bonus', 'rent', 'deposit', 'premium', 'price', 'total_due', 'fee', 'penalty', 'balance',
    'interest_rate', 'excess', 'tax', 'net_pay',
  ],
  party: [
    'employer', 'employee', 'landlord', 'tenant', 'insurer', 'insured', 'lender', 'borrower', 'provider',
    'customer', 'issuer', 'holder', 'payee', 'other_party',
  ],
  identifier: [
    'policy_number', 'account_number', 'contract_number', 'reference', 'passport_number', 'licence_number',
    'serial_number', 'invoice_number',
  ],
  term: ['notice_period', 'probation_period', 'term_length', 'renewal_term', 'payment_frequency'],
  obligation: ['obligation'],
  review_item: [
    'auto_renewal', 'early_termination_fee', 'notice_requirement', 'non_compete', 'non_solicit',
    'price_increase', 'liability_limit', 'confidentiality', 'late_fee', 'deposit_conditions', 'exclusivity',
    'arbitration',
  ],
} as const satisfies Record<FactKind, readonly string[]>;
export type FactType = (typeof FACT_TYPES)[FactKind][number];

/** Fact types that make sense for each document type ("other" allows everything). */
const ALLOWED: Partial<Record<DocType, Partial<Record<FactKind, readonly string[]>>>> = {
  lease: {
    date_event: ['start', 'end', 'renewal', 'notice_deadline', 'payment_due', 'review_date', 'termination'],
    amount: ['rent', 'deposit', 'fee', 'penalty', 'total_due'],
    party: ['landlord', 'tenant', 'other_party'],
    identifier: ['reference', 'contract_number'],
    term: ['notice_period', 'term_length', 'renewal_term', 'payment_frequency'],
    review_item: ['auto_renewal', 'early_termination_fee', 'notice_requirement', 'price_increase', 'deposit_conditions', 'late_fee'],
  },
  employment_contract: {
    date_event: ['start', 'end', 'probation_end', 'review_date', 'effective', 'termination'],
    amount: ['salary', 'bonus', 'fee'],
    party: ['employer', 'employee', 'other_party'],
    identifier: ['reference', 'contract_number'],
    term: ['notice_period', 'probation_period', 'term_length', 'payment_frequency'],
    review_item: ['non_compete', 'non_solicit', 'confidentiality', 'notice_requirement', 'exclusivity', 'arbitration'],
  },
  insurance_policy: {
    date_event: ['start', 'expiry', 'renewal', 'payment_due', 'effective'],
    amount: ['premium', 'excess', 'price', 'total_due'],
    party: ['insurer', 'insured', 'other_party'],
    identifier: ['policy_number', 'reference'],
    term: ['term_length', 'payment_frequency', 'notice_period'],
    review_item: ['auto_renewal', 'liability_limit', 'early_termination_fee', 'price_increase'],
  },
  id_document: {
    date_event: ['issue', 'expiry'],
    party: ['issuer', 'holder'],
    identifier: ['passport_number', 'licence_number', 'reference'],
  },
  payslip: {
    date_event: ['payment_due', 'issue'],
    amount: ['salary', 'net_pay', 'tax', 'bonus'],
    party: ['employer', 'employee'],
    identifier: ['reference'],
    term: ['payment_frequency'],
  },
  bill: {
    date_event: ['payment_due', 'issue'],
    amount: ['total_due', 'price', 'fee', 'balance'],
    party: ['provider', 'customer', 'payee'],
    identifier: ['account_number', 'invoice_number', 'reference'],
    review_item: ['late_fee', 'price_increase'],
  },
  warranty: {
    date_event: ['start', 'expiry', 'issue'],
    amount: ['price'],
    party: ['provider', 'customer'],
    identifier: ['serial_number', 'reference'],
    term: ['term_length'],
  },
  loan_agreement: {
    date_event: ['start', 'end', 'payment_due', 'effective'],
    amount: ['balance', 'interest_rate', 'fee', 'penalty', 'total_due'],
    party: ['lender', 'borrower'],
    identifier: ['account_number', 'contract_number', 'reference'],
    term: ['term_length', 'payment_frequency'],
    review_item: ['early_termination_fee', 'late_fee', 'price_increase', 'arbitration'],
  },
  tax_letter: {
    date_event: ['tax_deadline', 'payment_due', 'issue'],
    amount: ['tax', 'total_due', 'penalty', 'balance'],
    party: ['issuer', 'customer'],
    identifier: ['reference', 'account_number'],
  },
  subscription: {
    date_event: ['start', 'renewal', 'payment_due', 'end'],
    amount: ['price', 'fee'],
    party: ['provider', 'customer'],
    identifier: ['account_number', 'reference'],
    term: ['payment_frequency', 'renewal_term', 'notice_period'],
    review_item: ['auto_renewal', 'price_increase', 'early_termination_fee'],
  },
  certificate: {
    date_event: ['issue', 'expiry', 'review_date'],
    party: ['issuer', 'holder'],
    identifier: ['reference', 'licence_number'],
  },
  receipt: {
    date_event: ['issue'],
    amount: ['total_due', 'price', 'tax'],
    party: ['provider', 'customer', 'payee'],
    identifier: ['reference', 'invoice_number'],
  },
};

/** The fact types allowed for a document type, by kind (obligations are always allowed). */
export function allowedTypes(docType: DocType): Record<FactKind, readonly string[]> {
  const specific = ALLOWED[docType];
  const out = {} as Record<FactKind, readonly string[]>;
  for (const kind of FACT_KINDS) {
    const all = FACT_TYPES[kind];
    out[kind] = kind === 'obligation' ? all : specific ? (specific[kind] ?? []).filter((t) => (all as readonly string[]).includes(t)) : all;
  }
  return out;
}

/** Maps a free-form docType (from the summary) to the catalogue. */
export function normaliseDocType(raw: string | null | undefined): DocType {
  const s = (raw ?? '').toLowerCase();
  const rules: [RegExp, DocType][] = [
    [/lease|tenan|rental agreement/, 'lease'],
    [/employ|offer letter|job contract/, 'employment_contract'],
    [/insur|policy schedule|certificate of insurance/, 'insurance_policy'],
    [/passport|visa|driv|licen[cs]e card|identity|id card|residence permit/, 'id_document'],
    [/payslip|pay slip|salary slip|pay stub/, 'payslip'],
    [/warrant|guarantee/, 'warranty'],
    [/loan|mortgage|credit agreement|finance agreement/, 'loan_agreement'],
    [/tax|hmrc|irs|council tax/, 'tax_letter'],
    [/subscription|membership/, 'subscription'],
    [/certif|diploma|qualification/, 'certificate'],
    [/receipt/, 'receipt'],
    [/bill|invoice|statement/, 'bill'],
  ];
  for (const [re, t] of rules) if (re.test(s)) return t;
  return 'other';
}

/** Reminder lead times by fact type, in days before (plan F2); the first is the default suggestion. */
export const LEAD_DAYS: Partial<Record<string, number[]>> = {
  expiry: [30, 7],
  renewal: [30, 7],
  notice_deadline: [14, 3],
  payment_due: [3],
  tax_deadline: [30, 7],
  probation_end: [14],
  end: [30],
  review_date: [7],
  appointment: [1],
};

/** Passports and visas need far more notice (many countries require 6 months' validity). */
export function leadDaysFor(docType: DocType, factType: string): number[] {
  if (docType === 'id_document' && factType === 'expiry') return [180, 30];
  return LEAD_DAYS[factType] ?? [7];
}
