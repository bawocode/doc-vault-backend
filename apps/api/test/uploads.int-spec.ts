import type { INestApplication } from '@nestjs/common';
import { assertMatchesSchema, assertQueuePayload } from '@docvault/contracts/openapi-validator';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { Client } from 'pg';
import request from 'supertest';
import { v7 } from 'uuid';
import { QUEUE_PREFIX } from '../src/jobs/queues.js';
import { CapturingMailer, createTestApp, signIn, type SignedIn } from './support/app.js';
import { roleUri, startInfra, type TestInfra } from './support/containers.js';
import { putParts, randomPdfLike, sha256Hex, uploadFile } from './support/upload.js';

const MiB = 1024 * 1024;

describe('uploads: presigned multipart, dedupe, limits (data-flows §1)', () => {
  let infra: TestInfra;
  let app: INestApplication;
  let alice: SignedIn;
  let bob: SignedIn;
  let readQueue: Queue;
  let redis: Redis;
  const mailer = new CapturingMailer();
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    infra = await startInfra({ migrate: true });
    app = await createTestApp({ ...infra.env, MAX_UPLOAD_BYTES: 30 * MiB }, mailer);
    alice = await signIn(app, mailer, 'alice@example.com');
    bob = await signIn(app, mailer, 'bob@example.com');
    redis = new Redis(infra.env.REDIS_URL, { maxRetriesPerRequest: null });
    readQueue = new Queue('ingest-read', { connection: redis, prefix: QUEUE_PREFIX });
  });
  afterAll(async () => {
    await readQueue?.close();
    redis?.disconnect();
    await app?.close();
    await infra?.stop();
  });

  it('uploads a 12 MiB file in 3 parts, completes, and queues the read stage with a contract-valid payload', async () => {
    const file = randomPdfLike(12 * MiB);
    const { init, document } = await uploadFile(app, alice.auth, file, {
      filename: 'Lease Agreement — Flat 4B.pdf',
    });
    expect(init.status).toBe(201);
    assertMatchesSchema('InitiateUploadResponseDto', init.body);
    expect(init.body).toMatchObject({ status: 'upload', partSize: 5 * MiB, partCount: 3 });
    assertMatchesSchema('DocumentDto', document);
    expect(document).toMatchObject({
      title: 'Lease Agreement — Flat 4B',
      fileType: 'pdf',
      status: 'processing',
      stage: 'read',
      sha256: sha256Hex(file),
      sizeBytes: file.length,
    });

    const job = await readQueue.getJob(`read.${document.id}.1.1`);
    expect(job).toBeDefined();
    assertQueuePayload('IngestRead', job!.data);
    expect(job!.data).toMatchObject({
      userId: alice.userId,
      documentId: document.id,
      declaredFileType: 'pdf',
      sha256: sha256Hex(file),
    });

    const me = await http().get('/v1/me').set(alice.auth).expect(200);
    expect(me.body.storageUsedBytes).toBe(file.length);
  });

  it('initiate is idempotent on documentId; resume lists finished parts; complete is repeatable', async () => {
    const file = randomPdfLike(11 * MiB);
    const body = {
      documentId: v7(),
      filename: 'big.pdf',
      mimeType: 'application/pdf',
      sizeBytes: file.length,
      sha256: sha256Hex(file),
    };
    const first = await http().post('/v1/uploads').set(alice.auth).send(body).expect(201);
    await putParts(file, first.body.partSize, first.body.parts.slice(0, 1)); // "app killed" after part 1

    const status = await http().get(`/v1/uploads/${first.body.uploadId}`).set(alice.auth).expect(200);
    expect(status.body).toMatchObject({ status: 'active', partCount: 3, completedParts: [1] });

    const again = await http().post('/v1/uploads').set(alice.auth).send(body).expect(201);
    expect(again.body.uploadId).toBe(first.body.uploadId);
    expect(again.body.parts.map((p: { partNumber: number }) => p.partNumber)).toEqual([2, 3]); // only what's missing

    const early = await http().post(`/v1/uploads/${first.body.uploadId}/complete`).set(alice.auth);
    expect(early.status).toBe(422);
    expect(early.body.error).toMatchObject({ code: 'UPLOAD_INCOMPLETE', details: { missingParts: [2, 3] } });

    const fresh = await http()
      .post(`/v1/uploads/${first.body.uploadId}/parts`)
      .set(alice.auth)
      .send({ partNumbers: [2, 3] })
      .expect(200);
    await putParts(file, first.body.partSize, fresh.body.parts);
    const done1 = await http()
      .post(`/v1/uploads/${first.body.uploadId}/complete`)
      .set(alice.auth)
      .expect(200);
    const done2 = await http()
      .post(`/v1/uploads/${first.body.uploadId}/complete`)
      .set(alice.auth)
      .expect(200);
    expect(done2.body.document.id).toBe(done1.body.document.id);
    expect(await readQueue.getJobCounts('waiting', 'active', 'delayed')).toBeDefined();
  });

  it('same bytes again: duplicate, no new document or upload, categories linked (UPL-6)', async () => {
    const file = randomPdfLike(1 * MiB);
    const { document } = await uploadFile(app, alice.auth, file);
    const cats = (await http().get('/v1/categories').set(alice.auth)).body.items as {
      id: string;
      name: string;
    }[];
    const finance = cats.find((c) => c.name === 'Finance')!.id;

    const dup = await http()
      .post('/v1/uploads')
      .set(alice.auth)
      .send({
        documentId: v7(),
        filename: 'copy.pdf',
        mimeType: 'application/pdf',
        sizeBytes: file.length,
        sha256: sha256Hex(file),
        categoryIds: [finance],
      })
      .expect(200);
    expect(dup.body).toEqual({ status: 'duplicate', documentId: document.id, linkedCategoryIds: [finance] });

    // Bob uploading the same bytes gets his own document (dedupe never crosses users).
    const bobs = await uploadFile(app, bob.auth, file);
    expect(bobs.init.status).toBe(201);
    expect(bobs.document.id).not.toBe(document.id);
  });

  it('unsupported types are stored as files only: ready, never queued (UPL-4)', async () => {
    const file = Buffer.from('not a pdf, a .pages bundle');
    const { document } = await uploadFile(app, alice.auth, file, {
      filename: 'Meridian handbook.pages',
      mimeType: 'application/octet-stream',
    });
    expect(document).toMatchObject({
      fileType: 'other',
      status: 'ready',
      summaryStatus: 'not_applicable',
      indexStatus: 'not_applicable',
    });
    expect(await readQueue.getJob(`read.${document.id}.1.1`)).toBeUndefined();
  });

  it('rejects files over the server ceiling and categories the caller does not own', async () => {
    const tooBig = await http()
      .post('/v1/uploads')
      .set(alice.auth)
      .send({
        documentId: v7(),
        filename: 'huge.pdf',
        mimeType: 'application/pdf',
        sizeBytes: 31 * MiB,
        sha256: 'a'.repeat(64),
      });
    expect(tooBig.status).toBe(413);
    expect(tooBig.body.error.code).toBe('FILE_TOO_LARGE');

    const bobCategory = (await http().get('/v1/categories').set(bob.auth)).body.items[0].id;
    const foreign = await http()
      .post('/v1/uploads')
      .set(alice.auth)
      .send({
        documentId: v7(),
        filename: 'x.pdf',
        mimeType: 'application/pdf',
        sizeBytes: 10,
        sha256: 'b'.repeat(64),
        categoryIds: [bobCategory],
      });
    expect(foreign.status).toBe(404);
  });

  it("another user can't see, extend, complete or abort my upload", async () => {
    const file = randomPdfLike(1024);
    const init = await http()
      .post('/v1/uploads')
      .set(alice.auth)
      .send({
        documentId: v7(),
        filename: 'mine.pdf',
        mimeType: 'application/pdf',
        sizeBytes: file.length,
        sha256: sha256Hex(file),
      })
      .expect(201);
    const id = init.body.uploadId;
    expect((await http().get(`/v1/uploads/${id}`).set(bob.auth)).status).toBe(404);
    expect(
      (
        await http()
          .post(`/v1/uploads/${id}/parts`)
          .set(bob.auth)
          .send({ partNumbers: [1] })
      ).status,
    ).toBe(404);
    expect((await http().post(`/v1/uploads/${id}/complete`).set(bob.auth)).status).toBe(404);
    expect((await http().delete(`/v1/uploads/${id}`).set(bob.auth)).status).toBe(404);
  });

  it('abort removes the record and leaves a tombstone for sync', async () => {
    const file = randomPdfLike(1024);
    const documentId = v7();
    const init = await http()
      .post('/v1/uploads')
      .set(alice.auth)
      .send({
        documentId,
        filename: 'oops.pdf',
        mimeType: 'application/pdf',
        sizeBytes: file.length,
        sha256: sha256Hex(file),
      })
      .expect(201);
    await http().delete(`/v1/uploads/${init.body.uploadId}`).set(alice.auth).expect(204);
    const pg = new Client({ connectionString: infra.postgres.getConnectionUri() });
    await pg.connect();
    try {
      expect(
        (await pg.query('select count(*)::int as n from documents where id = $1', [documentId])).rows[0].n,
      ).toBe(0);
      expect(
        (
          await pg.query(
            "select count(*)::int as n from tombstones where entity = 'document' and entity_id = $1",
            [documentId],
          )
        ).rows[0].n,
      ).toBe(1);
    } finally {
      await pg.end();
    }
    void roleUri; // (superuser connection used above only to inspect residue)
  });
});
