import type { INestApplication } from '@nestjs/common';
import { Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import { Client } from 'pg';
import { QUEUE_PREFIX } from '../../src/jobs/queues.js';
import type { SignedIn } from './app.js';
import { roleUri, type TestInfra } from './containers.js';
import { randomPdfLike, uploadFile } from './upload.js';

/** Polls `fn` until `ok`, or fails with the last value. */
export const until = async <T>(fn: () => Promise<T>, ok: (v: T) => boolean, ms = 30_000): Promise<T> => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (ok(v)) return v;
    if (Date.now() > end) throw new Error(`not met within ${ms} ms; last: ${JSON.stringify(v)}`);
    await new Promise((r) => setTimeout(r, 200));
  }
};

/**
 * Uploads a document and writes what the Python read stage would (pages and one chunk per page,
 * first line = heading), then queues summarise and embed, as the read stage does.
 */
export async function seedReadDocument(
  ctx: { app: INestApplication; infra: TestInfra; redis: Redis },
  who: SignedIn,
  filename: string,
  pages: string[],
): Promise<string> {
  const { document } = await uploadFile(
    ctx.app,
    who.auth,
    randomPdfLike(2000 + Math.floor(Math.random() * 6000)),
    {
      filename,
    },
  );
  const w = new Client({ connectionString: roleUri(ctx.infra.postgres, 'docvault_worker_login') });
  await w.connect();
  try {
    await w.query('BEGIN');
    await w.query("select set_config('app.user_id', $1, true)", [who.userId]);
    for (const [i, text] of pages.entries()) {
      const heading = text.split('\r\n')[0]!;
      await w.query(
        'insert into document_pages (document_id, page_no, user_id, width_pt, height_pt, char_count, text) values ($1, $2, $3, 595, 842, $4, $5)',
        [document.id, i + 1, who.userId, text.length, text],
      );
      await w.query(
        `insert into chunks (id, document_id, user_id, ordinal, page_from, start_offset, page_to, end_offset, heading_path, heading_text, text, token_count, fts_config)
         values (gen_random_uuid(), $1, $2, $3, $4, 0, $4, $5, $6, $7, $8, 40, 'english')`,
        [document.id, who.userId, i, i + 1, text.length, [heading], heading, text],
      );
    }
    await w.query(
      "update documents set stage = 'summarise', index_status = 'lexical', fts_config = 'english', page_count = $2 where id = $1",
      [document.id, pages.length],
    );
    await w.query('COMMIT');
  } finally {
    await w.end();
  }
  const s = new Queue('ingest-summarise', { connection: ctx.redis, prefix: QUEUE_PREFIX });
  await s.add(
    'summarise',
    { v: 1, userId: who.userId, documentId: document.id, pipelineVersion: 1 },
    {
      jobId: `summarise.${document.id}.1`,
    },
  );
  await s.close();
  const e = new Queue('ingest-embed', { connection: ctx.redis, prefix: QUEUE_PREFIX });
  await e.add(
    'embed',
    { v: 1, userId: who.userId, documentId: document.id, embeddingVersion: 1 },
    {
      jobId: `embed.${document.id}.1`,
    },
  );
  await e.close();
  return document.id as string;
}

/** One parsed SSE event: its `event:` name and JSON `data`. */
export interface SseEvent {
  event: string;
  data: Record<string, unknown> & { type: string };
}

export function parseSse(body: string): SseEvent[] {
  const out: SseEvent[] = [];
  for (const block of body.split('\n\n')) {
    let event = '';
    let data = '';
    for (const line of block.split('\n')) {
      if (line.startsWith(':')) continue; // heartbeat comment
      if (line.startsWith('event: ')) event = line.slice(7);
      else if (line.startsWith('data: ')) data += line.slice(6);
    }
    if (event && data) out.push({ event, data: JSON.parse(data) as SseEvent['data'] });
  }
  return out;
}
