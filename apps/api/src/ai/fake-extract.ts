import { allowedTypes, type DocType, kindOf } from '../intelligence/catalog.js';
import { amountsIn, datesIn, durationsIn } from '../intelligence/parse.js';

/** Keyword → fact type, for the fake model's extraction (deterministic, tests and local dev only). */
const DATE_RULES: [RegExp, string][] = [
  [/expir|valid until/i, 'expiry'],
  [/renew/i, 'renewal'],
  [/must pay by|deadline/i, 'tax_deadline'],
  [/pay by|due|repayment/i, 'payment_due'],
  [/begins|starts|start date|commence/i, 'start'],
  [/ends|end date/i, 'end'],
  [/issue/i, 'issue'],
  [/purchase/i, 'issue'],
];
const AMOUNT_RULES: [RegExp, string][] = [
  [/rent/i, 'rent'],
  [/deposit/i, 'deposit'],
  [/premium/i, 'premium'],
  [/excess/i, 'excess'],
  [/net pay/i, 'net_pay'],
  [/gross pay|salary/i, 'salary'],
  [/income tax/i, 'tax'],
  [/interest rate/i, 'interest_rate'],
  [/amount of credit/i, 'balance'],
  [/amount due|total/i, 'total_due'],
  [/price/i, 'price'],
];
const REVIEW_RULES: [RegExp, string][] = [
  [/renew\w* automatically|automatically renew|renew your policy automatically/i, 'auto_renewal'],
  [/competitor/i, 'non_compete'],
  [/confidential/i, 'confidentiality'],
  [/late payment/i, 'late_fee'],
  [/early settlement|early termination/i, 'early_termination_fee'],
];
const PARTY_RULES: [RegExp, string][] = [
  [/(?:^|\n)\s*Landlord:\s*([^\n]+)|between ([^()\n]+?) \(the Landlord\)/i, 'landlord'],
  [/(?:^|\n)\s*Tenant:\s*([^\n]+)|and ([^()\n]+?) \(the Tenant\)/i, 'tenant'],
  [/(?:^|\n)\s*Employer:\s*([^\n]+)/i, 'employer'],
  [/(?:^|\n)\s*Employee:\s*([^\n]+)/i, 'employee'],
  [/(?:^|\n)\s*Insurer:\s*([^\n]+)/i, 'insurer'],
  [/(?:^|\n)\s*Lender:\s*([^\n]+)/i, 'lender'],
];
const ID_RULES: [RegExp, string][] = [
  [/Policy number:\s*([A-Z0-9-]+)/i, 'policy_number'],
  [/Account number:\s*([0-9-]+)/i, 'account_number'],
  [/Passport No\.?:\s*([0-9]+)/i, 'passport_number'],
  [/Serial number:\s*([A-Z0-9]+)/i, 'serial_number'],
  [/(?:Property|Address|Supply address|Home address):\s*([^\n]+?)\.?(?:\n|$)/i, 'address'],
];

interface Passage {
  text: string;
}

/** Sentence-level keyword extraction over the passages, limited to the document type's allowed types. */
export function fakeExtract(input: { docType: DocType; passages: Passage[] }): { items: unknown[] } {
  const allowed = allowedTypes(input.docType);
  const ok = (type: string) => {
    const kind = kindOf(type);
    return kind !== null && (allowed[kind] as readonly string[]).includes(type);
  };
  const items: Record<string, unknown>[] = [];
  const text = input.passages.map((p) => p.text).join('\n');
  for (const sentence of text
    .split(/(?<=[.!?])\s+|\n/)
    .map((s) => s.trim())
    .filter(Boolean)) {
    const quote = sentence.slice(0, 200);
    const dates = datesIn(sentence);
    if (dates.length >= 2 && /begins on .* and ends on/i.test(sentence) && ok('start') && ok('end')) {
      items.push(
        { type: 'start', value: dates[0], quote, date: dates[0] },
        { type: 'end', value: dates[1], quote, date: dates[1] },
      );
    } else if (dates.length >= 2 && / to /.test(sentence) && ok('start') && ok('expiry')) {
      items.push(
        { type: 'start', value: dates[0], quote, date: dates[0] },
        { type: 'expiry', value: dates[1], quote, date: dates[1] },
      );
    } else if (dates.length) {
      const rule = DATE_RULES.find(([re, t]) => re.test(sentence) && ok(t));
      if (rule)
        items.push({ type: rule[1], value: dates[dates.length - 1], quote, date: dates[dates.length - 1] });
    }
    const amounts = amountsIn(sentence);
    if (amounts.length) {
      const rule = AMOUNT_RULES.find(([re, t]) => re.test(sentence) && ok(t));
      if (rule)
        items.push({
          type: rule[1],
          value: String(amounts[0]!.value),
          quote,
          amount: amounts[0]!.value,
          ...(amounts[0]!.currency ? { currency: amounts[0]!.currency } : {}),
        });
    }
    for (const [re, t] of REVIEW_RULES)
      if (re.test(sentence) && ok(t)) items.push({ type: t, value: sentence.slice(0, 120), quote });
    const d = durationsIn(sentence)[0];
    if (d && /notice/i.test(sentence) && ok('notice_period'))
      items.push({ type: 'notice_period', value: `${d.amount} ${d.unit}`, quote });
    if (d && /probation/i.test(sentence) && ok('probation_period'))
      items.push({ type: 'probation_period', value: `${d.amount} ${d.unit}`, quote });
  }
  for (const [re, t] of [...PARTY_RULES, ...ID_RULES]) {
    if (!ok(t)) continue;
    const m = re.exec(text);
    const v = (m?.[1] ?? m?.[2])?.trim();
    if (v) items.push({ type: t, value: v, quote: m![0].trim().slice(0, 200) });
  }
  return { items };
}
