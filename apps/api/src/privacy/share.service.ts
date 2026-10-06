import { HttpStatus, Injectable } from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import { and, desc, eq, sql } from 'drizzle-orm';
import { Inject } from '@nestjs/common';
import { AppError } from '../common/error-envelope.filter.js';
import { newId } from '../common/ids.js';
import { ENV } from '../config/config.module.js';
import type { Env } from '../config/env.js';
import { DbService } from '../db/db.service.js';
import { documents, shareLinks } from '../db/schema/index.js';
import { StorageService } from '../storage/storage.service.js';
import type { ShareLinkDto } from './privacy.dto.js';

export const SHARE_DAYS = [1, 7, 30] as const;

const notFound = () =>
  new AppError(HttpStatus.NOT_FOUND, 'DOCUMENT_NOT_FOUND', 'That document no longer exists.');
/** One answer for unknown, expired and revoked links: a link's state can't be probed. */
const linkGone = () =>
  new AppError(
    HttpStatus.NOT_FOUND,
    'LINK_NOT_AVAILABLE',
    'This link has expired or was turned off by its owner.',
  );

const hashToken = (token: string) => createHash('sha256').update(token).digest();

/** Shared links (PRIV-5, SEC-3): the only public route to a document, expiring and revocable. */
@Injectable()
export class ShareService {
  constructor(
    private readonly db: DbService,
    private readonly storage: StorageService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  /** Creates a link; the URL (with its token) is returned once and never stored. */
  async create(userId: string, documentId: string, days: number): Promise<ShareLinkDto & { url: string }> {
    const token = randomBytes(32).toString('base64url');
    const row = await this.db.withUserTx(userId, async (tx) => {
      const [doc] = await tx
        .select({ id: documents.id, title: documents.title, status: documents.status })
        .from(documents)
        .where(eq(documents.id, documentId));
      if (!doc || doc.status === 'deleting' || doc.status === 'uploading') throw notFound();
      const [link] = await tx
        .insert(shareLinks)
        .values({
          id: newId(),
          userId,
          documentId,
          tokenHash: hashToken(token),
          expiresAt: sql`now() + make_interval(days => ${days})`,
        })
        .returning();
      return { link: link!, title: doc.title };
    });
    return Object.assign(toDto(row.link, row.title), {
      url: `${this.env.PUBLIC_BASE_URL.replace(/\/$/, '')}/s/${token}`,
    });
  }

  /** Active links first, then recently ended ones (Privacy → Shared links). */
  async list(userId: string): Promise<ShareLinkDto[]> {
    const rows = await this.db.withUserTx(userId, (tx) =>
      tx
        .select({ link: shareLinks, title: documents.title })
        .from(shareLinks)
        .innerJoin(documents, eq(documents.id, shareLinks.documentId))
        .where(sql`${shareLinks.revokedAt} IS NULL AND ${shareLinks.expiresAt} > now() - interval '30 days'`)
        .orderBy(desc(shareLinks.createdAt))
        .limit(100),
    );
    return rows.map((r) => toDto(r.link, r.title)).sort((a, b) => Number(b.active) - Number(a.active));
  }

  async revoke(userId: string, id: string): Promise<void> {
    const updated = await this.db.withUserTx(userId, (tx) =>
      tx
        .update(shareLinks)
        .set({ revokedAt: sql`coalesce(${shareLinks.revokedAt}, now())` })
        .where(and(eq(shareLinks.id, id), eq(shareLinks.userId, userId)))
        .returning({ id: shareLinks.id }),
    );
    if (updated.length === 0)
      throw new AppError(HttpStatus.NOT_FOUND, 'LINK_NOT_FOUND', 'That link no longer exists.');
  }

  /** Public: a valid token gives a short-lived download of the original file, nothing else. */
  async resolve(token: string): Promise<string> {
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw linkGone();
    const found = await this.db.withAnonymousTx(async (tx) => {
      const r = await tx.execute<{
        id: string;
        user_id: string;
        document_id: string;
        expires_at: Date;
        revoked_at: Date | null;
      }>(sql`select * from share_resolve(${hashToken(token)})`);
      return r.rows[0];
    });
    if (!found || found.revoked_at || new Date(found.expires_at) <= new Date()) throw linkGone();
    const doc = await this.db.withUserTx(found.user_id, async (tx) => {
      const [d] = await tx
        .select({
          status: documents.status,
          blobKey: documents.blobKey,
          originalFilename: documents.originalFilename,
        })
        .from(documents)
        .where(eq(documents.id, found.document_id));
      if (d && d.status !== 'deleting' && d.status !== 'uploading') {
        await tx
          .update(shareLinks)
          .set({ useCount: sql`${shareLinks.useCount} + 1`, lastUsedAt: sql`now()` })
          .where(eq(shareLinks.id, found.id));
      }
      return d;
    });
    if (!doc || doc.status === 'deleting' || doc.status === 'uploading') throw linkGone();
    return this.storage.presignGet(doc.blobKey, { download: doc.originalFilename });
  }
}

function toDto(l: typeof shareLinks.$inferSelect, title: string): ShareLinkDto {
  return {
    id: l.id,
    documentId: l.documentId,
    documentTitle: title,
    expiresAt: l.expiresAt.toISOString(),
    active: !l.revokedAt && l.expiresAt > new Date(),
    useCount: l.useCount,
    createdAt: l.createdAt.toISOString(),
  };
}
