import { HttpStatus, Injectable } from '@nestjs/common';
import { and, asc, eq, gte, or } from 'drizzle-orm';
import { AppError } from '../common/error-envelope.filter.js';
import { DbService } from '../db/db.service.js';
import { PG, pgCode } from '../db/pg-errors.js';
import { documentFacts, documents, reminders } from '../db/schema/index.js';
import { EventsPublisher } from '../events/events.publisher.js';
import type { ReminderDto, SaveReminderDto } from './reminders.dto.js';

const notFound = (what = 'reminder') =>
  new AppError(HttpStatus.NOT_FOUND, `${what.toUpperCase()}_NOT_FOUND`, `That ${what} no longer exists.`);

function toDto(r: typeof reminders.$inferSelect): ReminderDto {
  return {
    id: r.id,
    documentId: r.documentId,
    factId: r.factId,
    title: r.title,
    dueDate: r.dueDate,
    leadDays: r.leadDays,
    notifyAt: r.notifyAt.toISOString(),
    status: r.status,
    snoozedUntil: r.snoozedUntil?.toISOString() ?? null,
    updatedAt: r.updatedAt.toISOString(),
  };
}

/** Server-side reminders (synced across devices; the phone schedules the notifications). */
@Injectable()
export class RemindersService {
  constructor(
    private readonly db: DbService,
    private readonly events: EventsPublisher,
  ) {}

  /** Active reminders, and done/cancelled ones from the last 30 days (so other devices catch up). */
  async list(userId: string): Promise<ReminderDto[]> {
    const since = new Date(Date.now() - 30 * 86_400_000);
    const rows = await this.db.withUserTx(userId, (tx) =>
      tx
        .select()
        .from(reminders)
        .where(
          and(
            eq(reminders.userId, userId),
            or(eq(reminders.status, 'active'), gte(reminders.updatedAt, since)),
          ),
        )
        .orderBy(asc(reminders.dueDate)),
    );
    return rows.map(toDto);
  }

  async save(userId: string, id: string, body: SaveReminderDto): Promise<ReminderDto> {
    let saved: ReminderDto;
    try {
      saved = await this.db.withUserTx(userId, async (tx) => {
        if (body.documentId) {
          const [d] = await tx
            .select({ status: documents.status })
            .from(documents)
            .where(and(eq(documents.id, body.documentId), eq(documents.userId, userId)));
          if (!d || d.status === 'deleting') throw notFound('document');
        }
        if (body.factId) {
          const [f] = await tx
            .select({ id: documentFacts.id })
            .from(documentFacts)
            .where(eq(documentFacts.id, body.factId));
          if (!f) throw notFound('fact');
        }
        const values = {
          documentId: body.documentId ?? null,
          factId: body.factId ?? null,
          title: body.title.trim(),
          dueDate: body.dueDate,
          leadDays: body.leadDays,
          notifyAt: new Date(body.notifyAt),
          status: body.status ?? 'active',
          snoozedUntil: body.snoozedUntil ? new Date(body.snoozedUntil) : null,
        };
        const [existing] = await tx.select({ id: reminders.id }).from(reminders).where(eq(reminders.id, id));
        const [row] = existing
          ? await tx.update(reminders).set(values).where(eq(reminders.id, id)).returning()
          : await tx
              .insert(reminders)
              .values({ id, userId, ...values })
              .returning();
        return toDto(row!);
      });
    } catch (e) {
      // Another account's id (invisible under RLS): never reveal it exists.
      if (pgCode(e) === PG.uniqueViolation) throw notFound();
      throw e;
    }
    // Other phones pull reminders with their next sync.
    await this.events.publish(userId, { type: 'sync' });
    return saved;
  }

  async remove(userId: string, id: string): Promise<void> {
    const removed = await this.db.withUserTx(userId, (tx) =>
      tx.delete(reminders).where(eq(reminders.id, id)).returning({ id: reminders.id }),
    );
    if (removed.length === 0) throw notFound();
    await this.events.publish(userId, { type: 'sync' });
  }
}
