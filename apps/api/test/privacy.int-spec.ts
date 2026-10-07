/**
 * Stage 8: shared links (PRIV-5, SEC-3), export everything (PRIV-2) including resume after a crash,
 * and delete-all with re-authentication, purge and receipt (PRIV-4).
 */
import type { INestApplication, INestApplicationContext } from '@nestjs/common';
import { assertMatchesSchema } from '@docvault/contracts/openapi-validator';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Redis } from 'ioredis';
import { Client } from 'pg';
import request from 'supertest';
import { ExportProcessor } from '../src/privacy/export.processor.js';
import { storageKeys } from '../src/storage/keys.js';
import { StorageService } from '../src/storage/storage.service.js';
import { CapturingMailer, createTestApp, createTestWorker, signIn, type SignedIn } from './support/app.js';
import { startInfra, type TestInfra } from './support/containers.js';
import { seedReadDocument, until } from './support/seed.js';
import { uploadFile } from './support/upload.js';

describe('privacy and your data (Stage 8)', () => {
  let infra: TestInfra;
  let app: INestApplication;
  let worker: INestApplicationContext;
  let alice: SignedIn;
  let bob: SignedIn;
  let pg: Client;
  let redis: Redis;
  let lease: string;
  let policy: string;
  const mailer = new CapturingMailer();
  const workerMail = new CapturingMailer();
  const api = () => request(app.getHttpServer());
  const ctx = () => ({ app, infra, redis });

  /** GET a presigned S3 URL (the same signer the phone uses). */
  const fetchBytes = async (url: string) => {
    const r = await fetch(url);
    expect(r.status).toBe(200);
    return Buffer.from(await r.arrayBuffer());
  };
  const original = async (who: SignedIn, id: string) => {
    const r = await api().get(`/v1/documents/${id}/file`).set(who.auth).expect(200);
    return fetchBytes(r.body.originalUrl as string);
  };
  const ready = (who: SignedIn, id: string) =>
    until(
      () =>
        api()
          .get(`/v1/documents/${id}`)
          .set(who.auth)
          .then((r) => r.body),
      (d) => d.status === 'ready',
      60_000,
    );

  beforeAll(async () => {
    infra = await startInfra({ migrate: true });
    app = await createTestApp(infra.env, mailer);
    worker = await createTestWorker(infra.env, workerMail);
    alice = await signIn(app, mailer, 'alice-priv@example.com');
    bob = await signIn(app, mailer, 'bob-priv@example.com');
    pg = new Client({ connectionString: infra.postgres.getConnectionUri() });
    await pg.connect();
    redis = new Redis(infra.env.REDIS_URL, { maxRetriesPerRequest: null });
    lease = await seedReadDocument(ctx(), alice, 'Lease Agreement.pdf', [
      'Rent\r\nThe rent is £1,250 per month.',
    ]);
    policy = await seedReadDocument(ctx(), alice, 'home-insurance.pdf', [
      'Excess\r\nAn excess of £250 applies.',
    ]);
    await ready(alice, lease);
    await ready(alice, policy);
  }, 180_000);

  afterAll(async () => {
    redis?.disconnect();
    await pg?.end();
    await worker?.close();
    await app?.close();
    await infra?.stop();
  });

  describe('shared links (PRIV-5, SEC-3)', () => {
    it('a link opens the original file for anyone, counts its uses, and stores only a hash of its token', async () => {
      const r = await api()
        .post(`/v1/documents/${lease}/share`)
        .set(alice.auth)
        .send({ expiresInDays: 7 })
        .expect(201);
      assertMatchesSchema('CreatedShareLinkDto', r.body);
      const url = new URL(r.body.url as string);
      expect(url.pathname).toMatch(/^\/s\/[A-Za-z0-9_-]{43}$/);
      const days = (new Date(r.body.expiresAt as string).getTime() - Date.now()) / 86_400_000;
      expect(days).toBeGreaterThan(6.9);
      expect(days).toBeLessThan(7.1);

      const token = url.pathname.split('/')[2]!;
      const open = await api().get(`/s/${token}`).expect(302);
      expect(open.headers['cache-control']).toBe('no-store');
      expect(await fetchBytes(open.headers.location as string)).toEqual(await original(alice, lease));

      const { rows } = await pg.query('select token_hash, use_count from share_links where id = $1', [
        r.body.id,
      ]);
      expect(rows[0].use_count).toBe(1);
      expect(Buffer.from(rows[0].token_hash).toString()).not.toContain(token);
      expect(Buffer.from(rows[0].token_hash)).toHaveLength(32);
    });

    it('revoked, expired and unknown links all give the same plain 404', async () => {
      const make = async () => {
        const r = await api()
          .post(`/v1/documents/${lease}/share`)
          .set(alice.auth)
          .send({ expiresInDays: 1 })
          .expect(201);
        return { id: r.body.id as string, token: new URL(r.body.url as string).pathname.split('/')[2]! };
      };
      const revoked = await make();
      await api().delete(`/v1/share-links/${revoked.id}`).set(alice.auth).expect(204);
      const expired = await make();
      await pg.query("update share_links set expires_at = now() - interval '1 minute' where id = $1", [
        expired.id,
      ]);
      for (const token of [
        revoked.token,
        expired.token,
        randomBytes(32).toString('base64url'),
        'not-a-token',
      ]) {
        const r = await api().get(`/s/${token}`).expect(404);
        expect(r.text).toBe('This link has expired or was turned off by its owner.');
      }
      const list = await api().get('/v1/share-links').set(alice.auth).expect(200);
      assertMatchesSchema('ShareLinkListDto', list.body);
      const byId = new Map((list.body.items as { id: string; active: boolean }[]).map((l) => [l.id, l]));
      expect(byId.has(revoked.id)).toBe(false); // revoked links leave the list
      expect(byId.get(expired.id)?.active).toBe(false);
    });

    it('only 1, 7 or 30 days; only your own documents and links (X-1)', async () => {
      await api().post(`/v1/documents/${lease}/share`).set(alice.auth).send({ expiresInDays: 3 }).expect(400);
      await api().post(`/v1/documents/${lease}/share`).set(bob.auth).send({ expiresInDays: 7 }).expect(404);
      const r = await api()
        .post(`/v1/documents/${lease}/share`)
        .set(alice.auth)
        .send({ expiresInDays: 30 })
        .expect(201);
      await api().delete(`/v1/share-links/${r.body.id}`).set(bob.auth).expect(404);
      const bobs = await api().get('/v1/share-links').set(bob.auth).expect(200);
      expect(bobs.body.items).toEqual([]);
    });

    it('a link to a deleted document stops working', async () => {
      const doomed = await seedReadDocument(ctx(), alice, 'gym.pdf', ['Gym\r\nThe gym costs £35.']);
      await ready(alice, doomed);
      const r = await api()
        .post(`/v1/documents/${doomed}/share`)
        .set(alice.auth)
        .send({ expiresInDays: 7 })
        .expect(201);
      await api()
        .delete(`/v1/documents/${doomed}`)
        .set(alice.auth)
        .expect((x) => expect([200, 202, 204]).toContain(x.status));
      await api()
        .get(`/s/${new URL(r.body.url as string).pathname.split('/')[2]}`)
        .expect(404);
    });
  });

  describe('export everything (PRIV-2)', () => {
    const unzip = (zip: Buffer) => {
      const dir = mkdtempSync(join(tmpdir(), 'dv-export-'));
      try {
        const path = join(dir, 'export.zip');
        writeFileSync(path, zip);
        expect(execFileSync('unzip', ['-t', path]).toString()).toMatch(/No errors detected/);
        const out = execFileSync(
          'python3',
          [
            '-c',
            'import sys,zipfile,json; z=zipfile.ZipFile(sys.argv[1]); print(json.dumps({i.filename: z.read(i).hex() for i in z.infolist()}))',
            path,
          ],
          { maxBuffer: 256 * 1024 * 1024 },
        ).toString();
        return new Map(
          Object.entries(JSON.parse(out) as Record<string, string>).map(([k, v]) => [
            k,
            Buffer.from(v, 'hex'),
          ]),
        );
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    };

    it('a ZIP with every original in category folders plus index.json, index.csv and conversations; link valid 7 days', async () => {
      const finance = await api()
        .post('/v1/categories')
        .set(alice.auth)
        .send({ name: 'Paperwork', colorKey: 'teal', iconKey: 'folder' })
        .expect(201);
      await api()
        .put(`/v1/documents/${lease}/categories`)
        .set(alice.auth)
        .send({ categoryIds: [finance.body.id] })
        .expect(200);
      const conv = await api()
        .post('/v1/conversations')
        .set(alice.auth)
        .send({ scope: { type: 'all', ids: [] } })
        .expect(201);
      await api()
        .post(`/v1/conversations/${conv.body.id}/messages`)
        .set(alice.auth)
        .send({ question: 'How much is the rent?', clientMessageId: crypto.randomUUID() })
        .buffer(true)
        .parse((r, cb) => {
          r.on('data', () => undefined);
          r.on('end', () => cb(null, ''));
        });

      // Favourites and highlight notes are your data too.
      await api().patch(`/v1/documents/${lease}`).set(alice.auth).send({ favourite: true }).expect(200);
      await api()
        .put(`/v1/highlights/${crypto.randomUUID()}`)
        .set(alice.auth)
        .send({
          documentId: lease,
          page: 1,
          startOffset: 0,
          endOffset: 4,
          text: 'Rent',
          color: 'green',
          note: 'Due on the 1st',
        })
        .expect(200);

      const started = await api().post('/v1/exports').set(alice.auth).expect(202);
      assertMatchesSchema('ExportDto', started.body);
      const again = await api().post('/v1/exports').set(alice.auth).expect(202);
      expect(again.body.id).toBe(started.body.id); // one active export per user
      const done = await until(
        () =>
          api()
            .get(`/v1/exports/${started.body.id}`)
            .set(alice.auth)
            .then((r) => r.body),
        (e) => e.status === 'ready' || e.status === 'failed',
        60_000,
      );
      assertMatchesSchema('ExportDto', done);
      expect(done.status).toBe('ready');
      const days = (new Date(done.expiresAt as string).getTime() - Date.now()) / 86_400_000;
      expect(days).toBeGreaterThan(6.9);
      expect(days).toBeLessThan(7.1);

      const files = unzip(await fetchBytes(done.downloadUrl as string));
      const index = JSON.parse(files.get('index.json')!.toString()) as {
        documents: { id: string; path: string; title: string; categories: string[] }[];
      };
      const pathOf = (id: string) => index.documents.find((d) => d.id === id)!.path;
      expect(pathOf(lease)).toMatch(/^Paperwork\/.+\.pdf$/);
      expect(index.documents.find((d) => d.id === lease)!.categories).toEqual(['Paperwork']);
      const leaseRow = index.documents.find((d) => d.id === lease) as unknown as {
        favourite: boolean;
        highlights: { page: number; text: string; color: string; note: string | null }[];
      };
      expect(leaseRow.favourite).toBe(true);
      expect(leaseRow.highlights).toEqual([
        { page: 1, text: 'Rent', color: 'green', note: 'Due on the 1st' },
      ]);
      expect(
        (index.documents.find((d) => d.id === policy) as unknown as { favourite: boolean }).favourite,
      ).toBe(false);
      expect(pathOf(policy)).toMatch(/^Uncategorised\/.+\.pdf$/);
      expect(files.get(pathOf(lease))).toEqual(await original(alice, lease));
      expect(files.get(pathOf(policy))).toEqual(await original(alice, policy));

      const { rows } = await pg.query(
        "select id, title from documents where user_id = $1 and status not in ('uploading','deleting') order by created_at, id",
        [alice.userId],
      );
      expect(index.documents.map((d) => d.id)).toEqual(rows.map((r) => r.id));
      // Profile's count (PROF-1) is the same set the export contains.
      const me = await api().get('/v1/me').set(alice.auth).expect(200);
      expect(me.body.documentCount).toBe(rows.length);
      expect(index.documents.map((d) => d.title)).toEqual(rows.map((r) => r.title));
      const csv = files.get('index.csv')!.toString().replace(/^﻿/, '').trim().split('\r\n');
      expect(csv[0]).toMatch(/^path,title,/);
      expect(csv).toHaveLength(rows.length + 1);
      const convs = JSON.parse(files.get('conversations.json')!.toString()) as {
        messages: { role: string; text: string }[];
      }[];
      expect(
        convs.some((c) => c.messages.some((m) => m.role === 'user' && m.text === 'How much is the rent?')),
      ).toBe(true);
      expect(files.has('README.txt')).toBe(true);
    });

    it('resumes after a crash from its checkpoint without re-sending finished parts', async () => {
      const big = async (name: string) => {
        const { document } = await uploadFile(
          app,
          alice.auth,
          Buffer.concat([Buffer.from('%PDF-1.7\n'), randomBytes(6 * 1024 * 1024)]),
          { filename: name },
        );
        return document.id as string;
      };
      const a = await big('big-a.pdf');
      const b = await big('big-b.pdf');
      for (const id of [a, b])
        await pg.query(
          "update documents set status = 'ready', stage = 'done', index_status = 'done' where id = $1",
          [id],
        );
      const exportId = crypto.randomUUID();
      await pg.query("insert into exports (id, user_id, status) values ($1, $2, 'queued')", [
        exportId,
        alice.userId,
      ]);

      const processor = worker.get(ExportProcessor);
      const storage = worker.get(StorageService);
      const getStream = storage.getStream.bind(storage);
      const uploadPart = storage.uploadPart.bind(storage);
      const sentParts: number[] = [];
      let crash = true;
      storage.uploadPart = async (key, uploadId, n, body) => {
        sentParts.push(n);
        return uploadPart(key, uploadId, n, body);
      };
      storage.getStream = async (key) => {
        if (crash && key === storageKeys.original(alice.userId, b)) throw new Error('simulated crash');
        return getStream(key);
      };
      try {
        await expect(
          processor.process({ userId: alice.userId, exportId }, { attempt: 1, maxAttempts: 6 }),
        ).rejects.toThrow('simulated crash');
        const cp = (await pg.query('select checkpoint from exports where id = $1', [exportId])).rows[0]
          .checkpoint;
        expect(cp.nextFile).toBeGreaterThan(0);
        const partsBefore = cp.parts.length as number;
        expect(partsBefore).toBeGreaterThan(0);
        crash = false;
        sentParts.length = 0;
        await processor.process({ userId: alice.userId, exportId }, { attempt: 2, maxAttempts: 6 });
        expect(Math.min(...sentParts)).toBe(partsBefore + 1); // parts before the checkpoint were kept
      } finally {
        storage.getStream = getStream;
        storage.uploadPart = uploadPart;
      }
      const done = (await api().get(`/v1/exports/${exportId}`).set(alice.auth).expect(200)).body;
      expect(done.status).toBe('ready');
      const files = unzip(await fetchBytes(done.downloadUrl as string));
      for (const id of [a, b]) {
        const name = [...files.keys()].find((k) => k.includes(id === a ? 'big-a' : 'big-b'))!;
        expect(files.get(name)).toEqual(await original(alice, id));
      }
    });

    it('cancel discards the export; another user cannot see it', async () => {
      const exportId = crypto.randomUUID();
      await pg.query("insert into exports (id, user_id, status) values ($1, $2, 'failed')", [
        exportId,
        alice.userId,
      ]);
      await api().get(`/v1/exports/${exportId}`).set(bob.auth).expect(404);
      const r = await api().post(`/v1/exports/${exportId}/cancel`).set(alice.auth).expect(200);
      expect(r.body.status).toBe('cancelled');
    });
  });

  describe('delete all data and close account (PRIV-4)', () => {
    it('needs a fresh email code and the typed word; the token is single use', async () => {
      const carol = await signIn(app, mailer, 'carol-priv@example.com');
      await api()
        .post('/v1/account/delete')
        .set(carol.auth)
        .send({ reauthToken: 'x'.repeat(43), confirm: 'DELETE' })
        .expect(403);
      await api().post('/v1/auth/reauth/start').set(carol.auth).expect(202);
      const code = mailer.lastCodeFor('carol-priv@example.com');
      expect(mailer.sent.at(-1)!.subject).toMatch(/delete your DocVault account/);
      const v = await api().post('/v1/auth/reauth/verify').set(carol.auth).send({ code }).expect(200);
      assertMatchesSchema('ReauthTokenDto', v.body);
      await api()
        .post('/v1/account/delete')
        .set(carol.auth)
        .send({ reauthToken: v.body.reauthToken, confirm: 'delete' })
        .expect(400);
      const ok = await api()
        .post('/v1/account/delete')
        .set(carol.auth)
        .send({ reauthToken: v.body.reauthToken, confirm: 'DELETE' })
        .expect(202);
      expect(ok.body.reference).toMatch(/^DV-[A-Z0-9]{4}-\d{4}$/);
    });

    it('leaves zero rows and objects for the user except an anonymised receipt; sessions end; a receipt is emailed', async () => {
      const dana = await signIn(app, mailer, 'dana-priv@example.com');
      const doc = await seedReadDocument(ctx(), dana, 'dana-lease.pdf', ['Rent\r\nDana pays £900.']);
      await ready(dana, doc);
      await api().post(`/v1/documents/${doc}/share`).set(dana.auth).send({ expiresInDays: 7 }).expect(201);
      await api()
        .post('/v1/conversations')
        .set(dana.auth)
        .send({ scope: { type: 'all', ids: [] } })
        .expect(201);
      const storage = worker.get(StorageService);
      expect(await storage.countPrefix(storageKeys.userPrefix(dana.userId))).toBeGreaterThan(0);

      await api().post('/v1/auth/reauth/start').set(dana.auth).expect(202);
      const v = await api()
        .post('/v1/auth/reauth/verify')
        .set(dana.auth)
        .send({ code: mailer.lastCodeFor('dana-priv@example.com') })
        .expect(200);
      const { body } = await api()
        .post('/v1/account/delete')
        .set(dana.auth)
        .send({ reauthToken: v.body.reauthToken, confirm: 'DELETE' })
        .expect(202);
      // Sessions end at once.
      await api().post('/v1/auth/refresh').send({ refreshToken: dana.refreshToken }).expect(401);

      await until(
        () =>
          pg
            .query('select completed_at from deletion_receipts where reference = $1', [body.reference])
            .then((r) => r.rows[0]?.completed_at),
        (c) => Boolean(c),
        60_000,
      );
      // Every table with a user_id column: no rows left for Dana.
      const cols = await pg.query(
        "select table_name from information_schema.columns where table_schema = 'public' and column_name = 'user_id' and table_name <> 'deletion_receipts'",
      );
      for (const { table_name } of cols.rows) {
        const n = (
          await pg.query(`select count(*)::int as n from "${table_name}" where user_id = $1`, [dana.userId])
        ).rows[0].n;
        expect({ table: table_name, rows: n }).toEqual({ table: table_name, rows: 0 });
      }
      expect(
        (await pg.query('select count(*)::int as n from users where id = $1', [dana.userId])).rows[0].n,
      ).toBe(0);
      expect(await storage.countPrefix(storageKeys.userPrefix(dana.userId))).toBe(0);
      const receipt = (
        await pg.query('select * from deletion_receipts where reference = $1', [body.reference])
      ).rows[0];
      expect(receipt.documents_deleted).toBe(1);
      expect(JSON.stringify(receipt)).not.toContain('dana-priv');
      const mail = workerMail.sent.find((m) => m.to === 'dana-priv@example.com');
      expect(mail?.subject).toContain(body.reference);
      expect(mail?.text).toMatch(/removed within 30 days/);
      // A new sign-in with the same email starts a fresh, empty account.
      const again = await signIn(app, mailer, 'dana-priv@example.com');
      expect(again.userId).not.toBe(dana.userId);
    });

    it('signing in is refused while the purge runs', async () => {
      const erin = await signIn(app, mailer, 'erin-priv@example.com');
      await pg.query('update users set deleting_at = now() where id = $1', [erin.userId]);
      await api().post('/v1/auth/email/start').send({ email: 'erin-priv@example.com' }).expect(202);
      const r = await api()
        .post('/v1/auth/email/verify')
        .send({
          email: 'erin-priv@example.com',
          code: mailer.lastCodeFor('erin-priv@example.com'),
          device: { id: crypto.randomUUID(), platform: 'android' },
        })
        .expect(403);
      expect(r.body.error.code).toBe('ACCOUNT_DELETING');
    });
  });
});
