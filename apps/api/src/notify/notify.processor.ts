import { Inject, Injectable, Logger } from '@nestjs/common';
import { and, asc, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import { DbService } from '../db/db.service.js';
import { devices, documents, exportsTable, researchRuns, users } from '../db/schema/index.js';
import { NotifyCopy, PUSH_SENDER, type PushMessage, type PushSender } from './push.js';

export interface NotifyJob {
  userId: string;
  kind: 'documents_ready' | 'research_finished' | 'export_ready';
  refId?: string;
}

/**
 * Sends one batched notification (OQ-15). "Documents ready" covers every document that became ready
 * and hasn't been notified (marked even when the user has notifications off, so turning them on later
 * doesn't replay old ones). Tokens the push service rejects are forgotten.
 */
@Injectable()
export class NotifyProcessor {
  private readonly log = new Logger(NotifyProcessor.name);

  constructor(
    private readonly db: DbService,
    @Inject(PUSH_SENDER) private readonly push: PushSender,
  ) {}

  async process(job: NotifyJob): Promise<{ sent: number }> {
    const plan = await this.db.withUserTx(job.userId, async (tx) => {
      const [u] = await tx.select({ settings: users.settings }).from(users).where(eq(users.id, job.userId));
      if (!u) return null;
      const n = u.settings.notifications ?? {};
      const targets = await tx
        .select({ id: devices.id, token: devices.pushToken, platform: devices.platform })
        .from(devices)
        .where(isNotNull(devices.pushToken));
      let message: PushMessage | null = null;
      if (job.kind === 'documents_ready') {
        const ready = await tx
          .select({ id: documents.id, title: documents.title })
          .from(documents)
          .where(
            and(
              eq(documents.status, 'ready'),
              isNull(documents.readyNotifiedAt),
              sql`${documents.readyAt} > now() - interval '1 day'`,
            ),
          )
          .orderBy(asc(documents.readyAt))
          .limit(500);
        if (ready.length === 0) return null;
        await tx
          .update(documents)
          .set({ readyNotifiedAt: sql`now()` })
          .where(
            inArray(
              documents.id,
              ready.map((d) => d.id),
            ),
          );
        if (n.documentReady === false) return null;
        message = {
          ...NotifyCopy.documentsReady(
            ready.map((d) => d.title),
            n.showTitles !== false,
          ),
          data: ready.length === 1 ? { kind: job.kind, documentId: ready[0]!.id } : { kind: job.kind },
        };
      } else if (job.kind === 'research_finished' && job.refId) {
        const [r] = await tx
          .select({ status: researchRuns.status, question: researchRuns.question })
          .from(researchRuns)
          .where(eq(researchRuns.id, job.refId));
        if (r?.status !== 'complete' || n.researchFinished === false) return null;
        message = {
          ...NotifyCopy.researchFinished(r.question, n.showTitles !== false),
          data: { kind: job.kind, researchId: job.refId },
        };
      } else if (job.kind === 'export_ready' && job.refId) {
        const [e] = await tx
          .select({ status: exportsTable.status })
          .from(exportsTable)
          .where(eq(exportsTable.id, job.refId));
        if (e?.status !== 'ready') return null;
        message = { ...NotifyCopy.exportReady, data: { kind: job.kind, exportId: job.refId } };
      }
      return message ? { message, targets } : null;
    });
    if (!plan) return { sent: 0 };

    let sent = 0;
    for (const t of plan.targets) {
      const result = await this.push.send(t.token!, t.platform as 'android' | 'ios', plan.message);
      if (result === 'sent') sent++;
      else {
        await this.db.withUserTx(job.userId, (tx) =>
          tx
            .update(devices)
            .set({ pushToken: null })
            .where(and(eq(devices.id, t.id), eq(devices.pushToken, t.token!))),
        );
        this.log.log('forgot a push token the provider rejected');
      }
    }
    return { sent };
  }
}
