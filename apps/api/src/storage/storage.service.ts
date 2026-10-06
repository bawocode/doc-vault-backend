import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  ListPartsCommand,
  type Part,
  S3Client,
  UploadPartCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { Inject, Injectable } from '@nestjs/common';
import { ENV } from '../config/config.module.js';
import type { Env } from '../config/env.js';
import { createS3Client, S3 } from '../infra/infra.module.js';

export const PART_SIZE = 5 * 1024 * 1024; // S3 minimum for non-final parts; matches HO-3 "5 MB parts"
const UPLOAD_URL_TTL_S = 15 * 60;
const VIEW_URL_TTL_S = 5 * 60;

/**
 * The only component that talks to object storage. Clients never get credentials or choose keys:
 * they receive short-lived presigned URLs for keys the server derived from (userId, documentId).
 */
@Injectable()
export class StorageService {
  /** Signs client-facing URLs against S3_PUBLIC_ENDPOINT when set; never used to send requests. */
  private readonly signer: S3Client;

  constructor(
    @Inject(S3) private readonly s3: S3Client,
    @Inject(ENV) private readonly env: Env,
  ) {
    this.signer = env.S3_PUBLIC_ENDPOINT
      ? createS3Client({ ...env, S3_ENDPOINT: env.S3_PUBLIC_ENDPOINT })
      : s3;
  }

  private get bucket() {
    return this.env.S3_BUCKET;
  }

  async createMultipart(key: string, contentType: string): Promise<string> {
    const r = await this.s3.send(
      new CreateMultipartUploadCommand({ Bucket: this.bucket, Key: key, ContentType: contentType }),
    );
    if (!r.UploadId) throw new Error('S3 returned no UploadId');
    return r.UploadId;
  }

  presignPart(key: string, uploadId: string, partNumber: number): Promise<string> {
    return getSignedUrl(
      this.signer,
      new UploadPartCommand({ Bucket: this.bucket, Key: key, UploadId: uploadId, PartNumber: partNumber }),
      {
        expiresIn: UPLOAD_URL_TTL_S,
      },
    );
  }

  uploadUrlExpiry(): Date {
    return new Date(Date.now() + UPLOAD_URL_TTL_S * 1000);
  }

  /** All uploaded parts (paginated). The client never reports ETags; the server asks S3. */
  async listParts(key: string, uploadId: string): Promise<Part[]> {
    const parts: Part[] = [];
    let marker: string | undefined;
    do {
      const r = await this.s3.send(
        new ListPartsCommand({ Bucket: this.bucket, Key: key, UploadId: uploadId, PartNumberMarker: marker }),
      );
      parts.push(...(r.Parts ?? []));
      marker = r.IsTruncated ? r.NextPartNumberMarker : undefined;
    } while (marker);
    return parts;
  }

  async completeMultipart(key: string, uploadId: string, parts: Part[]): Promise<void> {
    await this.s3.send(
      new CompleteMultipartUploadCommand({
        Bucket: this.bucket,
        Key: key,
        UploadId: uploadId,
        MultipartUpload: { Parts: parts.map((p) => ({ PartNumber: p.PartNumber, ETag: p.ETag })) },
      }),
    );
  }

  async abortMultipart(key: string, uploadId: string): Promise<void> {
    await this.s3
      .send(new AbortMultipartUploadCommand({ Bucket: this.bucket, Key: key, UploadId: uploadId }))
      .catch(() => undefined);
  }

  /** Short-lived GET; `download` forces an attachment with a safe filename. */
  presignGet(key: string, opts: { download?: string } = {}): Promise<string> {
    return getSignedUrl(
      this.signer,
      new GetObjectCommand({
        Bucket: this.bucket,
        Key: key,
        ResponseCacheControl: 'private, no-store',
        ...(opts.download
          ? {
              ResponseContentDisposition: `attachment; filename="${opts.download.replace(/["\\\r\n]/g, '_')}"`,
            }
          : {}),
      }),
      { expiresIn: VIEW_URL_TTL_S },
    );
  }

  /** Server-side read of an object as a stream (export); null if it doesn't exist. */
  async getStream(key: string): Promise<AsyncIterable<Uint8Array> | null> {
    try {
      const r = await this.s3.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
      return (r.Body as AsyncIterable<Uint8Array> | undefined) ?? null;
    } catch (e) {
      if ((e as { name?: string }).name === 'NoSuchKey') return null;
      throw e;
    }
  }

  /** Server-side multipart part (export ZIP); returns the part's ETag. */
  async uploadPart(key: string, uploadId: string, partNumber: number, body: Buffer): Promise<string> {
    const r = await this.s3.send(
      new UploadPartCommand({
        Bucket: this.bucket,
        Key: key,
        UploadId: uploadId,
        PartNumber: partNumber,
        Body: body,
      }),
    );
    return r.ETag ?? '';
  }

  async deleteObject(key: string): Promise<void> {
    await this.s3.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
  }

  /** A download link for an export, valid as long as the export (S3 caps presigned URLs at 7 days). */
  presignDownload(key: string, filename: string, expiresAt: Date): Promise<string> {
    const seconds = Math.max(
      60,
      Math.min(7 * 24 * 3600, Math.floor((expiresAt.getTime() - Date.now()) / 1000)),
    );
    return getSignedUrl(
      this.signer,
      new GetObjectCommand({
        Bucket: this.bucket,
        Key: key,
        ResponseCacheControl: 'private, no-store',
        ResponseContentDisposition: `attachment; filename="${filename.replace(/["\\\r\n]/g, '_')}"`,
      }),
      { expiresIn: seconds },
    );
  }

  /** Object size in bytes, or null if it doesn't exist. */
  async size(key: string): Promise<number | null> {
    try {
      const r = await this.s3.send(new HeadObjectCommand({ Bucket: this.bucket, Key: key }));
      return r.ContentLength ?? null;
    } catch {
      return null;
    }
  }

  viewUrlExpiry(): Date {
    return new Date(Date.now() + VIEW_URL_TTL_S * 1000);
  }

  /** Deletes every object under a prefix (paginated, 1000 per batch). Missing objects are fine. */
  async deletePrefix(prefix: string): Promise<number> {
    let deleted = 0;
    let token: string | undefined;
    do {
      const list = await this.s3.send(
        new ListObjectsV2Command({ Bucket: this.bucket, Prefix: prefix, ContinuationToken: token }),
      );
      const keys = (list.Contents ?? []).map((o) => ({ Key: o.Key! }));
      if (keys.length) {
        await this.s3.send(
          new DeleteObjectsCommand({ Bucket: this.bucket, Delete: { Objects: keys, Quiet: true } }),
        );
        deleted += keys.length;
      }
      token = list.IsTruncated ? list.NextContinuationToken : undefined;
    } while (token);
    return deleted;
  }

  async countPrefix(prefix: string): Promise<number> {
    const r = await this.s3.send(new ListObjectsV2Command({ Bucket: this.bucket, Prefix: prefix }));
    return r.KeyCount ?? 0;
  }
}
