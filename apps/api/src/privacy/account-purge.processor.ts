import { Inject, Injectable, Logger } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import { DbService } from '../db/db.service.js';
import { categories, deletionReceipts, documents, uploadSessions, users } from '../db/schema/index.js';
import { deletionReceiptMail, MAILER, type Mailer } from '../mail/mail.service.js';
import { storageKeys } from '../storage/keys.js';
import { StorageService } from '../storage/storage.service.js';

/**
 * Account purge (PRIV-4): every object under the user's prefix, then the user row — which cascades to
 * every table — leaving only the anonymised receipt. Safe to re-run: each step tolerates a previous
 * partial run, and a missing user row means the purge already finished.
 */
@Injectable()
export class AccountPurgeProcessor {
  private readonly log = new Logger(AccountPurgeProcessor.name);

  constructor(
    private readonly db: DbService,
    private readonly storage: StorageService,
    @Inject(MAILER) private readonly mailer: Mailer,
  ) {}

  async process(data: { userId: string; reference: string; emailHash: string }): Promise<void> {
    const { userId, reference, emailHash } = data;
    const found = await this.db.withUserTx(userId, async (tx) => {
      const [u] = await tx
        .select({ email: users.email, deletingAt: users.deletingAt })
        .from(users)
        .where(eq(users.id, userId));
      if (!u) return null;
      const [stats] = await tx
        .select({
          n: sql<number>`count(*)::int`,
          bytes: sql<number>`coalesce(sum(${documents.sizeBytes}), 0)::bigint`,
        })
        .from(documents);
      const sessions = await tx
        .select({ key: uploadSessions.objectKey, id: uploadSessions.s3UploadId })
        .from(uploadSessions)
        .where(eq(uploadSessions.status, 'active'));
      return { ...u, documents: stats?.n ?? 0, bytes: Number(stats?.bytes ?? 0), sessions };
    });
    if (!found) return; // already purged
    if (!found.deletingAt) {
      this.log.warn(`account purge skipped: ${userId} is not marked for deletion`);
      return;
    }
    for (const s of found.sessions) await this.storage.abortMultipart(s.key, s.id);
    await this.storage.deletePrefix(storageKeys.userPrefix(userId));
    await this.db.withAnonymousTx((tx) =>
      tx
        .insert(deletionReceipts)
        .values({
          reference,
          emailHash: Buffer.from(emailHash, 'hex'),
          documentsDeleted: found.documents,
          bytesDeleted: found.bytes,
          requestedAt: found.deletingAt!,
        })
        .onConflictDoNothing(),
    );
    await this.db.withUserTx(userId, async (tx) => {
      await tx.execute(sql`select audit_anonymise()`);
      // Documents and categories first, while the user row exists: their delete triggers write
      // tombstones (FK to users), and the composite suggested-category FK would otherwise SET NULL
      // user_id too. The user delete then cascades everything else, tombstones included.
      await tx.update(documents).set({ suggestedCategoryId: null });
      await tx.delete(documents);
      await tx.delete(categories);
      await tx.delete(users).where(eq(users.id, userId)); // cascades: conversations, tokens, tombstones, …
    });
    await this.db.withAnonymousTx((tx) =>
      tx
        .update(deletionReceipts)
        .set({ completedAt: sql`now()` })
        .where(eq(deletionReceipts.reference, reference)),
    );
    // Last: if this fails the job retries, finds no user row, and stops (the purge itself is done).
    await this.mailer
      .send(deletionReceiptMail(found.email, reference, found.documents))
      .catch((e: Error) => this.log.error(`deletion receipt not sent: ${e.message}`));
  }
}
