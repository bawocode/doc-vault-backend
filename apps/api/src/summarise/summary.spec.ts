import { summarise } from '../ai/fake-chat-model.js';
import { parseSummary } from './summarise.service.js';
import {
  SUMMARY_JSON_SCHEMA,
  SummarySchema,
  summaryUserMessage,
  type SummariseInput,
} from './summary.schema.js';

const input: SummariseInput = {
  title: 'invoice_0042.pdf',
  filename: 'invoice_0042.pdf',
  categories: ['Work', 'Finance', 'Personal', 'Manuals'],
  passages: [
    {
      ordinal: 0,
      page: 1,
      heading: 'Invoice 0042',
      text: 'Invoice 0042 from Rowan Supplies to Meridian Analytics for office chairs. Payment is due within thirty days of the invoice date.',
    },
    {
      ordinal: 1,
      page: 2,
      heading: 'Terms',
      text: 'Late payments accrue interest at two percent per month. The total paid by bank transfer was 4200.',
    },
  ],
};

const valid = {
  title: 'Invoice 0042',
  summary: 'Invoice from Rowan Supplies for office chairs, due in 30 days.',
  keyPoints: [{ text: 'Due within thirty days', chunkOrdinals: [0] }],
  tags: ['invoice'],
  suggestedCategory: 'Finance',
  docType: 'invoice',
  exampleQuestions: ['When is payment due?'],
};

describe('parseSummary', () => {
  it('accepts valid output, including inside a ```json fence', () => {
    expect(parseSummary(JSON.stringify(valid))).toEqual({ ok: true, value: valid });
    expect(parseSummary('```json\n' + JSON.stringify(valid) + '\n```').ok).toBe(true);
  });

  it('rejects broken JSON and schema violations with a short, field-level reason', () => {
    expect(parseSummary('{"title": "x", "summary": ')).toEqual({ ok: false, error: 'not valid JSON' });
    const tooLong = parseSummary(JSON.stringify({ ...valid, summary: 'x'.repeat(161), keyPoints: [] }));
    expect(tooLong.ok).toBe(false);
    if (!tooLong.ok) {
      expect(tooLong.error).toContain('summary');
      expect(tooLong.error).toContain('keyPoints');
    }
  });
});

describe('fake summariser', () => {
  it('is deterministic and always satisfies the schema', () => {
    const a = summarise(input);
    expect(summarise(input)).toEqual(a);
    expect(SummarySchema.safeParse(a).success).toBe(true);
    expect(a.title).toBe('Invoice 0042');
    expect(a.suggestedCategory).toBe('Finance');
    expect(a.docType).toBe('invoice');
    expect(a.keyPoints.every((k) => k.chunkOrdinals.every((o) => o === 0 || o === 1))).toBe(true);
  });

  it('keeps the summary within 160 characters on long text', () => {
    const long = {
      ...input,
      passages: [{ ordinal: 0, page: 1, heading: '', text: `${'word '.repeat(80)}end.` }],
    };
    expect(summarise(long).summary.length).toBeLessThanOrEqual(160);
  });

  it('suggests no category when nothing fits', () => {
    expect(summarise({ ...input, categories: ['Recipes'] }).suggestedCategory).toBeNull();
  });
});

describe('prompt and schema', () => {
  it('JSON Schema and zod schema describe the same fields', () => {
    expect(Object.keys(SUMMARY_JSON_SCHEMA.properties).sort()).toEqual(
      Object.keys(SummarySchema.shape).sort(),
    );
    expect([...SUMMARY_JSON_SCHEMA.required].sort()).toEqual(Object.keys(SummarySchema.shape).sort());
  });

  it('labels passages with ordinal, page and heading, and lists the categories', () => {
    const m = summaryUserMessage(input);
    expect(m).toContain('[1] p.2 · Terms');
    expect(m).toContain("The user's categories: Work, Finance, Personal, Manuals");
  });
});
