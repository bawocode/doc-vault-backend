import { Injectable, Logger } from '@nestjs/common';
import { UnrecoverableError } from 'bullmq';
import { and, asc, eq, inArray, notInArray, sql } from 'drizzle-orm';
import { DbService } from '../db/db.service.js';
import {
  categories,
  conversations,
  documentCategories,
  documents,
  documentTags,
  type ExportCheckpoint,
  exportsTable,
  messages,
  tags,
  highlights,
} from '../db/schema/index.js';
import type { JobAttempt } from '../jobs/worker.runner.js';
import { storageKeys } from '../storage/keys.js';
import { QueueService } from '../jobs/queue.service.js';
import { StorageService } from '../storage/storage.service.js';
import { safeSegment, Zip, type ZipEntry } from './zip-writer.js';

/** S3 needs ≥ 5 MiB for every part but the last; parts are flushed at 8 MiB. */
const PART_BYTES = 8 * 1024 * 1024;
const MIN_PART_BYTES = 5 * 1024 * 1024;
const LINK_DAYS = 7;

/** One planned entry: an original (by document id) or a generated index file. */
type PlannedFile = {
  name: string;
  documentId?: string;
  generated?: 'index.json' | 'index.csv' | 'conversations.json' | 'README.txt';
  size: number;
};

type Checkpoint = ExportCheckpoint & { files: PlannedFile[] };

/**
 * Export everything (PRIV-2): a ZIP with every original in category folders, plus index.json, index.csv
 * and the user's Ask conversations. Streams to a multipart upload; checkpoints at file boundaries where
 * a part was just flushed, so a retry resumes there instead of starting over.
 */
@Injectable()
export class ExportProcessor {
  private readonly log = new Logger(ExportProcessor.name);

  constructor(
    private readonly db: DbService,
    private readonly storage: StorageService,
    private readonly queues: QueueService,
  ) {}

  async process(data: { userId: string; exportId: string }, attempt: JobAttempt): Promise<void> {
    const { userId, exportId } = data;
    const row = await this.load(userId, exportId);
    if (!row || row.status === 'cancelled' || row.status === 'ready' || row.status === 'expired') return;
    const key = `${storageKeys.userPrefix(userId)}exports/${exportId}.zip`;
    try {
      await this.run(userId, exportId, key, row.checkpoint as Checkpoint | null);
    } catch (e) {
      if (e instanceof Cancelled) return;
      if (attempt.attempt >= attempt.maxAttempts) {
        await this.update(userId, exportId, { status: 'failed', errorCode: 'EXPORT_FAILED' });
        throw new UnrecoverableError((e as Error).message);
      }
      throw e; // retried by BullMQ; resumes from the checkpoint
    }
  }

  private async run(userId: string, exportId: string, key: string, saved: Checkpoint | null): Promise<void> {
    await this.update(userId, exportId, { status: 'running', phase: 'collecting' });
    const cp: Checkpoint = saved ?? (await this.plan(userId, exportId, key));
    const bytesTotal = cp.files.reduce((n, f) => n + f.size, 0);
    await this.update(userId, exportId, { phase: 'packaging', filesTotal: cp.files.length, bytesTotal });

    let offset = cp.offset;
    let entries: ZipEntry[] = [...cp.entries];
    const parts = [...cp.parts];
    let buffer: Buffer[] = [];
    let buffered = 0;
    let bytesDone = cp.files.slice(0, cp.nextFile).reduce((n, f) => n + f.size, 0);
    const flush = async () => {
      if (buffered === 0) return;
      const partNumber = parts.length + 1;
      const etag = await this.storage.uploadPart(
        key,
        cp.multipartUploadId,
        partNumber,
        Buffer.concat(buffer, buffered),
      );
      parts.push({ partNumber, etag });
      buffer = [];
      buffered = 0;
    };
    const write = async (b: Buffer) => {
      buffer.push(b);
      buffered += b.length;
      offset += b.length;
      if (buffered >= PART_BYTES) await flush();
    };

    const generated = await this.generatedFiles(userId, cp.files);
    for (let i = cp.nextFile; i < cp.files.length; i++) {
      await this.ensureNotCancelled(userId, exportId, key, cp.multipartUploadId);
      const f = cp.files[i]!;
      const { dosTime, dosDate } = Zip.dos(new Date());
      const entryOffset = offset;
      let crc = 0;
      let size = 0;
      const source = f.documentId
        ? await this.storage.getStream(storageKeys.original(userId, f.documentId))
        : [generated.get(f.generated!)!];
      if (!source) continue; // deleted while exporting: skip it (resume points stay at file boundaries)
      await write(Zip.localHeader(f.name, dosTime, dosDate));
      for await (const chunk of source) {
        const b = Buffer.from(chunk);
        crc = Zip.crc(b, crc);
        size += b.length;
        await write(b);
      }
      await write(Zip.dataDescriptor(crc, size));
      entries.push({ name: f.name, crc32: crc, size, offset: entryOffset, dosTime, dosDate });
      bytesDone += f.size;
      // A safe resume point: a part ends exactly here.
      if (buffered >= MIN_PART_BYTES) {
        await flush();
        await this.update(userId, exportId, {
          checkpoint: { ...cp, nextFile: i + 1, offset, parts: [...parts], entries },
        });
      }
      await this.update(userId, exportId, { filesDone: i + 1, bytesDone: Math.min(bytesDone, bytesTotal) });
    }

    await this.update(userId, exportId, { phase: 'finishing' });
    await write(Zip.end(entries, offset));
    await flush();
    await this.storage.completeMultipart(
      key,
      cp.multipartUploadId,
      parts.map((p) => ({ PartNumber: p.partNumber, ETag: p.etag })),
    );
    entries = [];
    await this.update(userId, exportId, {
      status: 'ready',
      phase: 'done',
      objectKey: key,
      sizeBytes: offset,
      checkpoint: null,
      completedAt: sql`now()`,
      expiresAt: sql`now() + make_interval(days => ${LINK_DAYS})`,
      filesDone: cp.files.length,
      bytesDone: bytesTotal,
    });
    await this.queues.notifyExportReady(userId, exportId).catch(() => undefined);
  }

  /** The file list, fixed at the start so a resumed run writes the same archive. */
  private async plan(userId: string, exportId: string, key: string): Promise<Checkpoint> {
    const docs = await this.db.withUserTx(userId, (tx) =>
      tx
        .select({
          id: documents.id,
          title: documents.title,
          originalFilename: documents.originalFilename,
          sizeBytes: documents.sizeBytes,
        })
        .from(documents)
        .where(notInArray(documents.status, ['uploading', 'deleting']))
        .orderBy(asc(documents.createdAt), asc(documents.id)),
    );
    const links = await this.categoryLinks(userId);
    const used = new Set<string>();
    const unique = (path: string) => {
      const dot = path.lastIndexOf('.');
      const [base, ext] = dot > path.lastIndexOf('/') ? [path.slice(0, dot), path.slice(dot)] : [path, ''];
      let candidate = path;
      for (let n = 2; used.has(candidate.toLowerCase()); n++) candidate = `${base} (${n})${ext}`;
      used.add(candidate.toLowerCase());
      return candidate;
    };
    const files: PlannedFile[] = docs.map((d) => {
      const folder = safeSegment(links.get(d.id)?.[0] ?? 'Uncategorised');
      const ext = (d.originalFilename.match(/\.[A-Za-z0-9]{1,8}$/)?.[0] ?? '').toLowerCase();
      return { name: unique(`${folder}/${safeSegment(d.title)}${ext}`), documentId: d.id, size: d.sizeBytes };
    });
    for (const g of ['index.json', 'index.csv', 'conversations.json', 'README.txt'] as const)
      files.push({ name: g, generated: g, size: 0 });
    const uploadId = await this.storage.createMultipart(key, 'application/zip');
    const cp: Checkpoint = {
      files,
      nextFile: 0,
      offset: 0,
      multipartUploadId: uploadId,
      parts: [],
      entries: [],
    };
    await this.update(userId, exportId, { checkpoint: cp });
    return cp;
  }

  private async categoryLinks(userId: string): Promise<Map<string, string[]>> {
    const rows = await this.db.withUserTx(userId, (tx) =>
      tx
        .select({ documentId: documentCategories.documentId, name: categories.name })
        .from(documentCategories)
        .innerJoin(categories, eq(categories.id, documentCategories.categoryId))
        .orderBy(asc(categories.sortOrder), asc(categories.name)),
    );
    const map = new Map<string, string[]>();
    for (const r of rows) map.set(r.documentId, [...(map.get(r.documentId) ?? []), r.name]);
    return map;
  }

  /** index.json / index.csv describe the documents in the archive; conversations.json holds Ask answers. */
  private async generatedFiles(userId: string, files: PlannedFile[]): Promise<Map<string, Buffer>> {
    const ids = files.flatMap((f) => (f.documentId ? [f.documentId] : []));
    const pathOf = new Map(files.flatMap((f) => (f.documentId ? [[f.documentId, f.name] as const] : [])));
    const [docs, tagRows, links, convs, msgs, highlightRows] = await this.db.withUserTx(
      userId,
      async (tx) =>
        [
          ids.length
            ? await tx
                .select()
                .from(documents)
                .where(inArray(documents.id, ids))
                .orderBy(asc(documents.createdAt), asc(documents.id))
            : [],
          ids.length
            ? await tx
                .select({
                  documentId: documentTags.documentId,
                  name: tags.name,
                  confirmed: documentTags.confirmed,
                })
                .from(documentTags)
                .innerJoin(tags, eq(tags.id, documentTags.tagId))
                .where(inArray(documentTags.documentId, ids))
            : [],
          await this.categoryLinks(userId),
          await tx.select().from(conversations).orderBy(asc(conversations.createdAt)),
          await tx.select().from(messages).orderBy(asc(messages.createdAt), asc(messages.id)),
          await tx.select().from(highlights).orderBy(asc(highlights.page), asc(highlights.startOffset)),
        ] as const,
    );
    const tagsOf = new Map<string, string[]>();
    for (const t of tagRows)
      if (t.confirmed) tagsOf.set(t.documentId, [...(tagsOf.get(t.documentId) ?? []), t.name]);
    const index = docs.map((d) => ({
      id: d.id,
      path: pathOf.get(d.id),
      title: d.title,
      originalFilename: d.originalFilename,
      fileType: d.fileType,
      sizeBytes: d.sizeBytes,
      pageCount: d.pageCount,
      categories: links.get(d.id) ?? [],
      tags: tagsOf.get(d.id) ?? [],
      summary: d.summary,
      keyPoints: d.keyPoints.map((k) => k.text),
      addedAt: d.createdAt.toISOString(),
      favourite: d.favouritedAt !== null,
      highlights: highlightRows
        .filter((h) => h.documentId === d.id)
        .map((h) => ({ page: h.page, text: h.text, color: h.color, note: h.note })),
    }));
    const csvCell = (v: unknown) => {
      const s =
        v == null
          ? ''
          : Array.isArray(v)
            ? v.join('; ')
            : typeof v === 'object'
              ? JSON.stringify(v)
              : String(v as string | number);
      return /[",\n\r]/.test(s) || /^[=+\-@]/.test(s)
        ? `"${(/^[=+\-@]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"`
        : s;
    };
    const cols = [
      'path',
      'title',
      'originalFilename',
      'fileType',
      'sizeBytes',
      'pageCount',
      'categories',
      'tags',
      'summary',
      'addedAt',
      'favourite',
    ] as const;
    const csv =
      [cols.join(','), ...index.map((d) => cols.map((c) => csvCell(d[c])).join(','))].join('\r\n') + '\r\n';
    const conversationsJson = convs.map((c) => ({
      title: c.title,
      createdAt: c.createdAt.toISOString(),
      messages: msgs
        .filter((m) => m.conversationId === c.id)
        .map((m) => ({
          role: m.role,
          status: m.status,
          text: m.content,
          citations: (m.citations ?? [])
            .filter((x) => !x.deleted)
            .map((x) => ({ index: x.index, document: x.documentTitle, page: x.page, quote: x.quote })),
          at: m.createdAt.toISOString(),
        })),
    }));
    const readme = [
      'DocVault export',
      '',
      'Original files are in folders named after their first category ("Uncategorised" if none).',
      'index.json and index.csv list every document with its title, categories, tags, summary, key points and',
      'whether it is a favourite; index.json also holds your highlights and their notes.',
      'conversations.json holds your Ask questions and answers with their citations.',
      '',
    ].join('\n');
    return new Map([
      [
        'index.json',
        Buffer.from(JSON.stringify({ exportedAt: new Date().toISOString(), documents: index }, null, 2)),
      ],
      ['index.csv', Buffer.from(`﻿${csv}`)],
      ['conversations.json', Buffer.from(JSON.stringify(conversationsJson, null, 2))],
      ['README.txt', Buffer.from(readme)],
    ]);
  }

  private async ensureNotCancelled(
    userId: string,
    exportId: string,
    key: string,
    uploadId: string,
  ): Promise<void> {
    const r = await this.load(userId, exportId);
    if (r?.status === 'cancelled') {
      await this.storage.abortMultipart(key, uploadId);
      await this.update(userId, exportId, { checkpoint: null });
      throw new Cancelled();
    }
  }

  private async load(userId: string, exportId: string) {
    const [r] = await this.db.withUserTx(userId, (tx) =>
      tx.select().from(exportsTable).where(eq(exportsTable.id, exportId)),
    );
    return r;
  }

  private async update(
    userId: string,
    exportId: string,
    set: Partial<typeof exportsTable.$inferInsert> | Record<string, unknown>,
  ) {
    await this.db.withUserTx(userId, (tx) =>
      tx
        .update(exportsTable)
        .set(set as Partial<typeof exportsTable.$inferInsert>)
        .where(and(eq(exportsTable.id, exportId), eq(exportsTable.userId, userId))),
    );
  }
}

class Cancelled extends Error {}
