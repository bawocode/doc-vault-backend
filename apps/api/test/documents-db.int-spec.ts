/** Database-level guarantees for the Stage 2 tables, exercised as the restricted app role (RLS on). */
import { randomBytes, randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { roleUri, startInfra, type TestInfra } from './support/containers.js';

describe('documents schema (migration 0002/0003)', () => {
  let infra: TestInfra;
  let pg: Client;
  const alice = randomUUID();
  const bob = randomUUID();

  const asUser = async <T>(userId: string, fn: () => Promise<T>): Promise<T> => {
    await pg.query('BEGIN');
    try {
      await pg.query("select set_config('app.user_id', $1, true)", [userId]);
      const r = await fn();
      await pg.query('COMMIT');
      return r;
    } catch (e) {
      await pg.query('ROLLBACK');
      throw e;
    }
  };
  const insertDoc = (userId: string, id = randomUUID(), sha = randomBytes(32), status = 'processing') =>
    pg.query(
      `insert into documents (id, user_id, sha256, original_filename, title, file_type, mime_type, size_bytes, status, stage, blob_key)
       values ($1, $2, $3, 'a.pdf', 'A', 'pdf', 'application/pdf', 10, $4, 'read', 'k') returning id, change_xid`,
      [id, userId, sha, status],
    );

  beforeAll(async () => {
    infra = await startInfra({ migrate: true });
    pg = new Client({ connectionString: roleUri(infra.postgres, 'docvault_api') });
    await pg.connect();
    for (const [id, email] of [
      [alice, 'alice@example.com'],
      [bob, 'bob@example.com'],
    ] as const) {
      await asUser(id, () => pg.query('insert into users (id, email) values ($1, $2)', [id, email]));
    }
  });
  afterAll(async () => {
    await pg?.end();
    await infra?.stop();
  });

  it('isolates documents, pages and chunks per user', async () => {
    const docId = randomUUID();
    await asUser(alice, async () => {
      await insertDoc(alice, docId);
      await pg.query(
        "insert into document_pages (document_id, page_no, user_id, width_pt, height_pt, char_count, text) values ($1, 1, $2, 595, 842, 5, 'hello')",
        [docId, alice],
      );
      await pg.query(
        "insert into chunks (id, document_id, user_id, ordinal, page_from, start_offset, page_to, end_offset, text, token_count, fts_config) values ($1, $2, $3, 0, 1, 0, 1, 5, 'notice period applies', 3, 'english')",
        [randomUUID(), docId, alice],
      );
    });
    await asUser(bob, async () => {
      for (const t of ['documents', 'document_pages', 'chunks']) {
        expect((await pg.query(`select count(*)::int as n from ${t}`)).rows[0].n).toBe(0);
      }
      // Can't attach a page to Alice's document even knowing its id (composite FK + RLS).
      await expect(
        pg.query(
          "insert into document_pages (document_id, page_no, user_id, width_pt, height_pt, char_count, text) values ($1, 2, $2, 1, 1, 0, '')",
          [docId, bob],
        ),
      ).rejects.toThrow();
    });
    await asUser(alice, async () => {
      const { rows } = await pg.query(
        "select count(*)::int as n from chunks where tsv @@ websearch_to_tsquery('english', 'notice periods')",
      );
      expect(rows[0].n).toBe(1); // stemming via the per-chunk fts_config
    });
  });

  it('dedupes by sha256 per user, but not across users or against a document being deleted', async () => {
    const sha = randomBytes(32);
    const first = randomUUID();
    await asUser(alice, () => insertDoc(alice, first, sha));
    await expect(asUser(alice, () => insertDoc(alice, randomUUID(), sha))).rejects.toThrow(
      /documents_user_sha256/,
    );
    await asUser(bob, () => insertDoc(bob, randomUUID(), sha)); // same bytes, other user: allowed
    await asUser(alice, () => pg.query("update documents set status = 'deleting' where id = $1", [first]));
    await asUser(alice, () => insertDoc(alice, randomUUID(), sha)); // re-upload while the old one purges
  });

  it('deleting a suggested category nulls only suggested_category_id', async () => {
    const cat = randomUUID();
    const doc = randomUUID();
    await asUser(alice, async () => {
      await pg.query(
        "insert into categories (id, user_id, name, color_key, icon_key) values ($1, $2, 'Finance', 'finance', 'wallet')",
        [cat, alice],
      );
      await insertDoc(alice, doc);
      await pg.query(
        "update documents set suggested_category_id = $1, suggestion_state = 'pending' where id = $2",
        [cat, doc],
      );
      await pg.query('delete from categories where id = $1', [cat]);
      const { rows } = await pg.query('select user_id, suggested_category_id from documents where id = $1', [
        doc,
      ]);
      expect(rows[0]).toEqual({ user_id: alice, suggested_category_id: null });
    });
  });

  it('link changes bump the document sync cursor; deletes leave a tombstone', async () => {
    const doc = randomUUID();
    const cat = randomUUID();
    await asUser(alice, async () => {
      const { rows } = await insertDoc(alice, doc);
      await pg.query(
        "insert into categories (id, user_id, name, color_key, icon_key) values ($1, $2, 'Work', 'work', 'briefcase')",
        [cat, alice],
      );
      const before = BigInt(rows[0].change_xid);
      await pg.query('COMMIT');
      await pg.query('BEGIN');
      await pg.query("select set_config('app.user_id', $1, true)", [alice]);
      await pg.query(
        'insert into document_categories (document_id, category_id, user_id) values ($1, $2, $3)',
        [doc, cat, alice],
      );
      const after = BigInt(
        (await pg.query('select change_xid from documents where id = $1', [doc])).rows[0].change_xid,
      );
      expect(after > before).toBe(true);
      await pg.query('delete from documents where id = $1', [doc]);
      const tomb = await pg.query(
        "select count(*)::int as n from tombstones where entity = 'document' and entity_id = $1",
        [doc],
      );
      expect(tomb.rows[0].n).toBe(1);
    });
  });
});
