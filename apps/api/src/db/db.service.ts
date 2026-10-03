import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { DB, type Db } from '../infra/infra.module.js';

/** A Drizzle transaction handle. Repositories accept this, never the pool-level `Db`. */
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/**
 * The only way application code touches user data (ADR-0007). Every call runs in one short
 * transaction with `app.user_id` set via SET LOCAL semantics (`set_config(..., true)`), so Postgres
 * RLS scopes every statement to that user even if a query forgets its own `user_id` predicate.
 * Never hold one of these open across slow I/O (AI streams, uploads).
 */
@Injectable()
export class DbService {
  constructor(@Inject(DB) private readonly db: Db) {}

  withUserTx<T>(userId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.user_id', ${userId}, true)`);
      return fn(tx);
    });
  }

  /**
   * No user context: RLS hides every user row. Only for the SECURITY DEFINER lookups that must run
   * before the user is known (sign-in, refresh).
   */
  withAnonymousTx<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    return this.db.transaction(fn);
  }
}
