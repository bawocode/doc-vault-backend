/**
 * Stage 3 search and file access (api-contract §4–5, ADR-0002/0003): ranking, snippets with highlight
 * offsets that map into page text, filters inside the query (SRCH-3), text-not-yet-read documents
 * excluded (SRCH-13), per-language stemming, cross-user isolation (X-1), signed viewer URLs.
 * The read stage is simulated with worker-role SQL (the real one is covered by ingest-read.int-spec).
 */
import type { INestApplication } from '@nestjs/common';
import { PutObjectCommand } from '@aws-sdk/client-s3';
import { assertMatchesSchema } from '@docvault/contracts/openapi-validator';
import { Client } from 'pg';
import request from 'supertest';
import { createS3Client } from '../src/infra/infra.module.js';
import { CapturingMailer, createTestApp, signIn, type SignedIn } from './support/app.js';
import { roleUri, startInfra, TEST_BUCKET, type TestInfra } from './support/containers.js';
import { randomPdfLike, uploadFile } from './support/upload.js';

interface Page {
  text: string;
  /** Chunks on this page as [start, end) offsets; defaults to the whole page as one chunk. */
  chunks?: { start: number; end: number; heading?: string[] }[];
}

describe('search (lexical) and viewer file access', () => {
  let infra: TestInfra;
  let app: INestApplication;
  let alice: SignedIn;
  let bob: SignedIn;
  let pg: Client;
  const mailer = new CapturingMailer();
  const http = () => request(app.getHttpServer());

  /** Uploads a placeholder file, then writes pages + chunks as the read stage would. */
  async function readDoc(
    who: SignedIn,
    title: string,
    pages: Page[],
    opts: { config?: string; ocr?: boolean; createdAt?: string; layout?: boolean } = {},
  ): Promise<string> {
    const { document } = await uploadFile(
      app,
      who.auth,
      randomPdfLike(2048 + Math.floor(Math.random() * 4096)),
      {
        filename: `${title}.pdf`,
      },
    );
    const w = new Client({ connectionString: roleUri(infra.postgres, 'docvault_worker_login') });
    await w.connect();
    try {
      await w.query('BEGIN');
      await w.query("select set_config('app.user_id', $1, true)", [who.userId]);
      const cfg = opts.config ?? 'english';
      let ordinal = 0;
      for (const [i, p] of pages.entries()) {
        await w.query(
          'insert into document_pages (document_id, page_no, user_id, width_pt, height_pt, char_count, text) values ($1, $2, $3, 595, 842, $4, $5)',
          [document.id, i + 1, who.userId, p.text.length, p.text],
        );
        for (const ch of p.chunks ?? [{ start: 0, end: p.text.length }]) {
          await w.query(
            `insert into chunks (id, document_id, user_id, ordinal, page_from, start_offset, page_to, end_offset,
               heading_path, heading_text, text, token_count, fts_config)
             values (gen_random_uuid(), $1, $2, $3, $4, $5, $4, $6, $7, $8, $9, 10, $10::regconfig)`,
            [
              document.id,
              who.userId,
              ordinal++,
              i + 1,
              ch.start,
              ch.end,
              ch.heading ?? [],
              (ch.heading ?? []).join(' '),
              p.text.slice(ch.start, ch.end),
              cfg,
            ],
          );
        }
      }
      await w.query(
        `update documents set title = $2, stage = 'summarise', index_status = 'lexical', page_count = $3,
           fts_config = $4::regconfig, ocr = $5, layout_key = $6 where id = $1`,
        [
          document.id,
          title,
          pages.length,
          cfg,
          opts.ocr ?? false,
          opts.layout ? `u/${who.userId}/d/${document.id}/layout.v1.json.gz` : null,
        ],
      );
      await w.query('COMMIT');
    } finally {
      await w.end();
    }
    if (opts.createdAt)
      await pg.query('update documents set created_at = $2 where id = $1', [document.id, opts.createdAt]);
    return document.id;
  }

  const search = (who: SignedIn, query: Record<string, string>) =>
    http()
      .get('/v1/search/lexical')
      .query(query)
      .set(who.auth)
      .expect(200)
      .then((r) => {
        assertMatchesSchema('SearchResponseDto', r.body);
        return r.body as {
          items: { documentId: string; score: number; match: Record<string, unknown> | null }[];
          total: number;
        };
      });

  let contract: string;
  let lease: string;
  let manual: string;
  let receipt: string;

  beforeAll(async () => {
    infra = await startInfra({ migrate: true });
    app = await createTestApp(infra.env, mailer);
    alice = await signIn(app, mailer, 'alice-search@example.com');
    bob = await signIn(app, mailer, 'bob-search@example.com');
    pg = new Client({ connectionString: infra.postgres.getConnectionUri() });
    await pg.connect();

    const termination =
      'Termination\r\n4.1 Either party may end this agreement by written notice. The notice period is 30 days once the probation period has been completed.';
    contract = await readDoc(alice, 'Employment Contract', [
      {
        text: 'Employment terms\r\nThe employee starts on 1 November 2026 and reports to the head of analytics.',
      },
      { text: termination, chunks: [{ start: 0, end: termination.length, heading: ['4. Termination'] }] },
    ]);
    lease = await readDoc(alice, 'Lease Agreement', [
      {
        text: 'Ending the tenancy\r\nThe tenant must give two months of written warning. The period of notice starts on the first day of the next month.',
      },
    ]);
    manual = await readDoc(
      alice,
      'Notice Board Manual',
      [{ text: 'Mounting the board requires four screws and a level surface.' }],
      { createdAt: '2025-01-15T00:00:00Z' },
    );
    receipt = await readDoc(
      alice,
      'Hardware receipt',
      [
        {
          text: 'Receipt from the hardware store on the high street. Items: wood screws, wall plugs, a spirit level, two hinges and fittings for the notice board in the hallway. Total paid 4200, card payment, no refunds after thirty days.',
        },
      ],
      { ocr: true, layout: true },
    );
  }, 300_000);

  afterAll(async () => {
    await pg?.end();
    await app?.close();
    await infra?.stop();
  });

  it('ranks the exact phrase first and returns a snippet whose highlights and page range are exact', async () => {
    const r = await search(alice, { q: 'notice period' });
    expect(r.items[0]!.documentId).toBe(contract);
    expect(r.items.map((i) => i.documentId)).toContain(lease); // both words, not as a phrase
    const m = r.items[0]!.match as {
      page: number;
      headingPath: string[];
      snippet: string;
      highlights: [number, number][];
      charRange: [number, number];
    };
    expect(m.page).toBe(2);
    expect(m.headingPath).toEqual(['4. Termination']);
    const highlighted = m.highlights.map(([s, e]) => m.snippet.slice(s, e).toLowerCase());
    expect(highlighted.join(' ')).toContain('notice');
    const pageText = (
      await pg.query('select text from document_pages where document_id = $1 and page_no = 2', [contract])
    ).rows[0].text as string;
    expect(pageText.slice(m.charRange[0], m.charRange[1]).toLowerCase()).toMatch(/^notice/);
  });

  it('matches titles, and a title-only match has no passage', async () => {
    const r = await search(alice, { q: 'manual' });
    expect(r.items[0]).toMatchObject({ documentId: manual, match: null });
  });

  it('applies filters inside the query: limit 1 still finds the filtered document (SRCH-3)', async () => {
    // Unfiltered, the contract outranks the receipt for "notice". If the type filter ran after ranking
    // and the limit, limit=1 would return nothing.
    const unfiltered = await search(alice, { q: 'notice', limit: '1' });
    expect(unfiltered.items[0]!.documentId).not.toBe(receipt);
    const scanned = await search(alice, { q: 'notice', types: 'scanned', limit: '1' });
    expect(scanned.items.map((i) => i.documentId)).toEqual([receipt]);
    expect(scanned.total).toBe(1);

    const [cat] = (await http().get('/v1/categories').set(alice.auth).expect(200)).body.items as {
      id: string;
    }[];
    await http()
      .put(`/v1/documents/${lease}/categories`)
      .set(alice.auth)
      .send({ categoryIds: [cat!.id] })
      .expect(200);
    const inCategory = await search(alice, { q: 'notice', categoryIds: cat!.id, limit: '1' });
    expect(inCategory.items.map((i) => i.documentId)).toEqual([lease]);

    const tag = (
      await pg.query(
        "insert into tags (id, user_id, name) values (gen_random_uuid(), $1, 'hardware') returning id",
        [alice.userId],
      )
    ).rows[0].id;
    await pg.query(
      "insert into document_tags (document_id, tag_id, user_id, source, confirmed) values ($1, $2, $3, 'user', true)",
      [receipt, tag, alice.userId],
    );
    expect((await search(alice, { q: 'notice', tagIds: tag })).items.map((i) => i.documentId)).toEqual([
      receipt,
    ]);

    const old = await search(alice, { q: 'board', addedTo: '2026-01-01T00:00:00Z' });
    expect(old.items.map((i) => i.documentId)).toEqual([manual]);
    const recent = await search(alice, { q: 'board', addedFrom: '2026-01-01T00:00:00Z' });
    expect(recent.items.map((i) => i.documentId)).toEqual([receipt]);
  });

  it("never returns a document before its text is read (SRCH-13), nor anyone else's (X-1)", async () => {
    const { document } = await uploadFile(app, alice.auth, randomPdfLike(3000), {
      filename: 'Notice of renewal.pdf',
    });
    expect((await search(alice, { q: 'renewal' })).items.map((i) => i.documentId)).not.toContain(document.id);
    expect((await search(bob, { q: 'notice period' })).items).toEqual([]);
  });

  it("stems with each document's own language", async () => {
    const fr = await readDoc(
      alice,
      'Bail',
      [{ text: 'Les contrats de location sont résiliés par lettre recommandée.' }],
      { config: 'french' },
    );
    expect((await search(alice, { q: 'contrat' })).items.map((i) => i.documentId)).toContain(fr);
    expect((await search(alice, { q: 'résilié' })).items.map((i) => i.documentId)).toContain(fr);
  });

  it('rejects bad input with the error envelope', async () => {
    await http().get('/v1/search/lexical').set(alice.auth).expect(400);
    await http().get('/v1/search/lexical').query({ q: 'x', types: 'pages' }).set(alice.auth).expect(400);
    await http()
      .get('/v1/search/lexical')
      .query({ q: 'x', categoryIds: 'not-a-uuid' })
      .set(alice.auth)
      .expect(400);
    expect((await search(alice, { q: 'the and of' })).items).toEqual([]); // only stop words
    expect((await search(alice, { q: '"unbalanced' })).items).toEqual([]);
  });

  it('file: signed URLs for the PDF and its layout; opened sets last_opened_at; other users get 404', async () => {
    const s3 = createS3Client(infra.env);
    const layoutKey = `u/${alice.userId}/d/${receipt}/layout.v1.json.gz`;
    await s3.send(
      new PutObjectCommand({
        Bucket: TEST_BUCKET,
        Key: layoutKey,
        Body: '{"v":1,"pages":[]}',
        ContentType: 'application/json',
      }),
    );
    s3.destroy();

    const f = await http().get(`/v1/documents/${receipt}/file`).set(alice.auth).expect(200);
    assertMatchesSchema('DocumentFileDto', f.body);
    expect(f.body.layoutVersion).toBe(1);
    expect(f.body.viewSizeBytes).toBeGreaterThan(0);
    const view = await fetch(f.body.viewUrl);
    expect(view.status).toBe(200);
    expect((await view.arrayBuffer()).byteLength).toBe(f.body.viewSizeBytes);
    expect(await (await fetch(f.body.layoutUrl)).text()).toBe('{"v":1,"pages":[]}');
    expect((await fetch(f.body.originalUrl)).headers.get('content-disposition')).toContain('attachment');

    const noLayout = await http().get(`/v1/documents/${lease}/file`).set(alice.auth).expect(200);
    expect(noLayout.body).toMatchObject({ layoutUrl: null, layoutVersion: null });

    await http().post(`/v1/documents/${lease}/opened`).set(alice.auth).expect(204);
    expect((await http().get(`/v1/documents/${lease}`).set(alice.auth)).body.lastOpenedAt).not.toBeNull();

    await http().get(`/v1/documents/${receipt}/file`).set(bob.auth).expect(404);
    await http().post(`/v1/documents/${receipt}/opened`).set(bob.auth).expect(404);
  });

  it('a recently opened document wins a tie', async () => {
    const a = await readDoc(alice, 'Tie A', [{ text: 'zebra crossing rules' }]);
    const b = await readDoc(alice, 'Tie B', [{ text: 'zebra crossing rules' }]);
    await http().post(`/v1/documents/${a}/opened`).set(alice.auth).expect(204);
    expect((await search(alice, { q: 'zebra' })).items.map((i) => i.documentId).slice(0, 2)).toEqual([a, b]);
    await http().post(`/v1/documents/${b}/opened`).set(alice.auth).expect(204);
    expect((await search(alice, { q: 'zebra' })).items.map((i) => i.documentId).slice(0, 2)).toEqual([b, a]);
  });
});
