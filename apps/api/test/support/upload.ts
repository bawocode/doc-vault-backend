import type { INestApplication } from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import request from 'supertest';
import { v7 } from 'uuid';

export interface Part {
  partNumber: number;
  url: string;
}

export const sha256Hex = (b: Buffer) => createHash('sha256').update(b).digest('hex');

/** PUTs each part's slice straight to S3 using the presigned URL, as the phone does. */
export async function putParts(file: Buffer, partSize: number, parts: Part[]): Promise<void> {
  for (const p of parts) {
    const body = file.subarray((p.partNumber - 1) * partSize, p.partNumber * partSize);
    const res = await fetch(p.url, { method: 'PUT', body });
    if (res.status !== 200) throw new Error(`part ${p.partNumber} → ${res.status} ${await res.text()}`);
  }
}

/** Full happy-path upload through the API; returns the completed document payload. */
export async function uploadFile(
  app: INestApplication,
  auth: Record<string, string>,
  file: Buffer,
  opts: { filename?: string; mimeType?: string; categoryIds?: string[] } = {},
) {
  const http = request(app.getHttpServer());
  const init = await http
    .post('/v1/uploads')
    .set(auth)
    .send({
      documentId: v7(),
      filename: opts.filename ?? 'policy.pdf',
      mimeType: opts.mimeType ?? 'application/pdf',
      sizeBytes: file.length,
      sha256: sha256Hex(file),
      categoryIds: opts.categoryIds,
    });
  if (init.status !== 201) return { init, document: undefined };
  await putParts(file, init.body.partSize, init.body.parts);
  const done = await request(app.getHttpServer())
    .post(`/v1/uploads/${init.body.uploadId}/complete`)
    .set(auth)
    .expect(200);
  return { init, document: done.body.document };
}

export const randomPdfLike = (size: number) =>
  Buffer.concat([Buffer.from('%PDF-1.7\n'), randomBytes(Math.max(0, size - 9))]);
