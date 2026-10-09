/**
 * Contact details in page text (plan F5 "Find contact"): emails and phone numbers, found in code (no
 * model), each with its offsets so the viewer can show where it came from.
 */
export interface ContactHit {
  kind: 'email' | 'phone';
  value: string;
  start: number;
  end: number;
}

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
// "+44 20 7946 0000", "020 7946 0000", "(0161) 496 0000", "+1 (555) 010-0199"
const PHONE = /(?:\+\d{1,3}[\s.-]?)?(?:\(\d{1,5}\)[\s.-]?)?\d[\d\s.-]{6,16}\d/g;
const PHONE_CONTEXT = /\b(tel|telephone|phone|call|mobile|ring|contact|helpline|fax|whatsapp)\b[^\n]{0,24}$/i;

export function contactsIn(text: string): ContactHit[] {
  const out: ContactHit[] = [];
  for (const m of text.matchAll(EMAIL)) {
    out.push({ kind: 'email', value: m[0].toLowerCase(), start: m.index!, end: m.index! + m[0].length });
  }
  for (const m of text.matchAll(PHONE)) {
    const raw = m[0].trim();
    const digits = raw.replace(/\D/g, '');
    if (digits.length < 10 || digits.length > 15) continue;
    // Account numbers, dates and amounts look like digits too: a phone needs "+" or a word like "Tel".
    const before = text.slice(Math.max(0, m.index! - 40), m.index!);
    if (!raw.startsWith('+') && !PHONE_CONTEXT.test(before)) continue;
    out.push({ kind: 'phone', value: raw.replace(/\s+/g, ' '), start: m.index!, end: m.index! + raw.length });
  }
  return out.sort((a, b) => a.start - b.start);
}

/** A phone number as a tel: target ("+44 20 7946 0000" → "+442079460000"). */
export const dialable = (phone: string) => phone.replace(/[^\d+]/g, '');
