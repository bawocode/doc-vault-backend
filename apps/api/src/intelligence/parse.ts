/**
 * Deterministic re-parse (plan §2.2 step 4): dates, amounts and durations are read again from the
 * quote in code. When the model's value disagrees with what the quote says, the item is marked for
 * confirmation instead of trusted.
 */
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MONTH =
  '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';

function iso(y: number, m: number, d: number): string | null {
  if (m < 1 || m > 12 || d < 1 || y < 1900 || y > 2200) return null;
  const days = [
    31,
    (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0 ? 29 : 28,
    31,
    30,
    31,
    30,
    31,
    31,
    30,
    31,
    30,
    31,
  ][m - 1]!;
  if (d > days) return null;
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/** Every date written in the text, as YYYY-MM-DD (numeric dates read day-first, UK style). */
export function datesIn(text: string): string[] {
  const out: string[] = [];
  const add = (v: string | null) => v && !out.includes(v) && out.push(v);
  const mi = (s: string) => MONTHS.indexOf(s.slice(0, 3).toLowerCase()) + 1;
  for (const m of text.matchAll(
    new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?${MONTH}\\.?,?\\s+(\\d{4})\\b`, 'gi'),
  ))
    add(iso(+m[3]!, mi(m[2]!), +m[1]!));
  for (const m of text.matchAll(
    new RegExp(`\\b${MONTH}\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})\\b`, 'gi'),
  ))
    add(iso(+m[3]!, mi(m[1]!), +m[2]!));
  for (const m of text.matchAll(/\b(\d{4})-(\d{2})-(\d{2})\b/g)) add(iso(+m[1]!, +m[2]!, +m[3]!));
  for (const m of text.matchAll(/\b(\d{1,2})[/.](\d{1,2})[/.](\d{4})\b/g)) add(iso(+m[3]!, +m[2]!, +m[1]!));
  return out;
}

export interface Money {
  value: number;
  currency: string | null;
  percent: boolean;
}

const SYMBOLS: Record<string, string> = {
  '£': 'GBP',
  $: 'USD',
  '€': 'EUR',
  '₦': 'NGN',
  '¥': 'JPY',
  '₹': 'INR',
};

/** Amounts (with currency symbol or code) and percentages written in the text. */
export function amountsIn(text: string): Money[] {
  const out: Money[] = [];
  const num = (s: string) => Number(s.replace(/,/g, ''));
  for (const m of text.matchAll(/([£$€₦¥₹])\s?(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)/g))
    out.push({ value: num(m[2]!), currency: SYMBOLS[m[1]!] ?? null, percent: false });
  for (const m of text.matchAll(
    /\b(GBP|USD|EUR|NGN|CAD|AUD|INR|JPY)\s?(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)/gi,
  ))
    out.push({ value: num(m[2]!), currency: m[1]!.toUpperCase(), percent: false });
  for (const m of text.matchAll(/(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)\s?(GBP|USD|EUR|NGN)\b/gi))
    out.push({ value: num(m[1]!), currency: m[2]!.toUpperCase(), percent: false });
  for (const m of text.matchAll(/(\d+(?:\.\d+)?)\s?(?:%|per\s?cent\b|percent\b)/gi))
    out.push({ value: num(m[1]!), currency: null, percent: true });
  return out;
}

export interface Duration {
  amount: number;
  unit: 'days' | 'weeks' | 'months' | 'years';
}

const WORDS: Record<string, number> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  twelve: 12,
  thirty: 30,
  sixty: 60,
  ninety: 90,
};

/** Durations like "60 days", "two months'", "12-month". */
export function durationsIn(text: string): Duration[] {
  const out: Duration[] = [];
  for (const m of text.matchAll(
    /\b(\d+|one|two|three|four|five|six|seven|eight|nine|ten|twelve|thirty|sixty|ninety)[\s-]+(day|week|month|year)s?\b/gi,
  )) {
    const n = /\d/.test(m[1]!) ? Number(m[1]) : WORDS[m[1]!.toLowerCase()]!;
    out.push({ amount: n, unit: `${m[2]!.toLowerCase()}s` as Duration['unit'] });
  }
  return out;
}

/** Adds a duration to a YYYY-MM-DD date (month arithmetic clamps to the month's last day). */
export function addDuration(date: string, d: Duration, direction: 'after' | 'before' = 'after'): string {
  const [y, m, day] = date.split('-').map(Number) as [number, number, number];
  const sign = direction === 'before' ? -1 : 1;
  if (d.unit === 'days' || d.unit === 'weeks') {
    const t = Date.UTC(y, m - 1, day) + sign * d.amount * (d.unit === 'weeks' ? 7 : 1) * 86_400_000;
    return new Date(t).toISOString().slice(0, 10);
  }
  const months = sign * d.amount * (d.unit === 'years' ? 12 : 1);
  const total = y * 12 + (m - 1) + months;
  const ny = Math.floor(total / 12);
  const nm = (total % 12) + 1;
  const last = new Date(Date.UTC(ny, nm, 0)).getUTCDate();
  return `${ny}-${String(nm).padStart(2, '0')}-${String(Math.min(day, last)).padStart(2, '0')}`;
}
