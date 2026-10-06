/**
 * X-1 / X-2 (acceptance-criteria.md, cross-cutting): user B can never read or change user A's data.
 * X-1 goes through HTTP (service checks + RLS). X-2 talks to Postgres as the restricted app role with
 * no application predicates at all, proving RLS alone isolates users.
 * Also: every route that OpenAPI marks as authenticated rejects anonymous requests (generated from
 * the spec, so new routes are covered automatically).
 */
import type { INestApplication } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { Client } from 'pg';
import request from 'supertest';
import { CapturingMailer, createTestApp, signIn, type SignedIn } from './support/app.js';
import { roleUri, startInfra, type TestInfra } from './support/containers.js';

describe('authorisation: cross-user isolation', () => {
  let infra: TestInfra;
  let app: INestApplication;
  const mailer = new CapturingMailer();
  let alice: SignedIn;
  let bob: SignedIn;
  let aliceCategoryId: string;
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    infra = await startInfra({ migrate: true });
    app = await createTestApp(infra.env, mailer);
    alice = await signIn(app, mailer, 'alice@example.com');
    bob = await signIn(app, mailer, 'bob@example.com');
    const created = await http()
      .post('/v1/categories')
      .set(alice.auth)
      .send({ name: 'Alice secrets', colorKey: 'rose', iconKey: 'lock' })
      .expect(201);
    aliceCategoryId = created.body.id;
  });
  afterAll(async () => {
    await app?.close();
    await infra?.stop();
  });

  describe('X-1 through the API', () => {
    it("lists only the caller's own categories", async () => {
      const r = await http().get('/v1/categories').set(bob.auth).expect(200);
      expect(r.body.items.map((c: { id: string }) => c.id)).not.toContain(aliceCategoryId);
      expect(r.body.items).toHaveLength(4); // Bob's sample categories only
    });

    it("can't rename, re-parent or delete another user's category (404, unchanged)", async () => {
      expect(
        (await http().patch(`/v1/categories/${aliceCategoryId}`).set(bob.auth).send({ name: 'pwned' }))
          .status,
      ).toBe(404);
      expect((await http().delete(`/v1/categories/${aliceCategoryId}`).set(bob.auth)).status).toBe(404);
      const own = (await http().get('/v1/categories').set(bob.auth)).body.items[0].id as string;
      const reparent = await http()
        .patch(`/v1/categories/${own}`)
        .set(bob.auth)
        .send({ parentId: aliceCategoryId });
      expect(reparent.status).toBe(404); // composite FK: can't hang a row under another user's row
      const create = await http()
        .post('/v1/categories')
        .set(bob.auth)
        .send({ name: 'Sneaky', colorKey: 'slate', iconKey: 'x', parentId: aliceCategoryId });
      expect(create.status).toBe(404);

      const still = await http().get('/v1/categories').set(alice.auth).expect(200);
      expect(still.body.items.find((c: { id: string }) => c.id === aliceCategoryId).name).toBe(
        'Alice secrets',
      );
    });

    it('/v1/me always describes the caller', async () => {
      expect((await http().get('/v1/me').set(bob.auth)).body.email).toBe('bob@example.com');
    });

    it('every authenticated route in the OpenAPI spec rejects anonymous calls', async () => {
      const spec = SwaggerModule.createDocument(app, new DocumentBuilder().addBearerAuth().build());
      const checked: string[] = [];
      for (const [path, item] of Object.entries(spec.paths)) {
        for (const method of ['get', 'post', 'patch', 'put', 'delete'] as const) {
          const op = item[method];
          if (!op?.security?.some((s) => 'bearer' in s)) continue;
          const url = path.replace(/\{[^}]+\}/g, '00000000-0000-7000-8000-000000000000');
          const res = await http()[method](url).send({});
          // On a mismatch, show what answered (a 200 here appeared once in a full run and never alone).
          const seen =
            res.status === 401
              ? 401
              : `${res.status} ${JSON.stringify(res.body).slice(0, 300)} ${JSON.stringify(res.headers).slice(0, 300)}`;
          expect([method, url, seen]).toEqual([method, url, 401]);
          checked.push(`${method.toUpperCase()} ${path}`);
        }
      }
      expect(checked.length).toBeGreaterThanOrEqual(7);
    });
  });

  describe('X-2 database row-level security alone', () => {
    let pg: Client;
    beforeAll(async () => {
      pg = new Client({ connectionString: roleUri(infra.postgres, 'docvault_api') });
      await pg.connect();
    });
    afterAll(() => pg?.end());

    const asUser = async <T>(userId: string, fn: () => Promise<T>): Promise<T> => {
      await pg.query('BEGIN');
      try {
        await pg.query("select set_config('app.user_id', $1, true)", [userId]);
        return await fn();
      } finally {
        await pg.query('ROLLBACK');
      }
    };

    it('queries without any user predicate return only the context user rows', async () => {
      await asUser(bob.userId, async () => {
        const { rows } = await pg.query('select id, user_id from categories');
        expect(rows.every((r) => r.user_id === bob.userId)).toBe(true);
        expect(rows.map((r) => r.id)).not.toContain(aliceCategoryId);
        expect((await pg.query('select email from users')).rows).toEqual([{ email: 'bob@example.com' }]);
        expect(
          (await pg.query('select count(*)::int as n from refresh_tokens where user_id = $1', [alice.userId]))
            .rows[0].n,
        ).toBe(0);
      });
    });

    it('no user context means no rows at all', async () => {
      await pg.query('BEGIN');
      try {
        expect((await pg.query('select count(*)::int as n from categories')).rows[0].n).toBe(0);
        expect((await pg.query('select count(*)::int as n from users')).rows[0].n).toBe(0);
      } finally {
        await pg.query('ROLLBACK');
      }
    });

    it("writes into another user's rows are rejected or affect nothing", async () => {
      await asUser(bob.userId, async () => {
        const upd = await pg.query("update categories set name = 'pwned' where id = $1", [aliceCategoryId]);
        expect(upd.rowCount).toBe(0);
        await expect(
          pg.query(
            "insert into categories (id, user_id, name, color_key, icon_key) values (gen_random_uuid(), $1, 'x', 'rose', 'x')",
            [alice.userId],
          ),
        ).rejects.toThrow(/row-level security/);
      });
    });

    it('the app role cannot read the audit log or bypass RLS', async () => {
      await asUser(bob.userId, async () => {
        await expect(pg.query('select * from audit_events')).rejects.toThrow(/permission denied/);
      });
      const { rows } = await pg.query("select rolbypassrls from pg_roles where rolname = 'docvault_api'");
      expect(rows[0].rolbypassrls).toBe(false);
    });
  });
});
