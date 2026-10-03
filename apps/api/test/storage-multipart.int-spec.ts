import {
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListPartsCommand,
  S3Client,
  UploadPartCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { createHash, randomBytes } from 'node:crypto';
import { createS3Client } from '../src/infra/infra.module.js';
import { startInfra, TEST_BUCKET, type TestInfra } from './support/containers.js';

/**
 * ADR-0012 check: the Stage 2 upload design (data-flows §1) relies on presigned UploadPart URLs,
 * server-side ListParts (client never reports ETags), and CompleteMultipartUpload. Prove the local
 * S3 emulator supports exactly that flow before anything depends on it.
 */
describe('S3 presigned multipart flow on SeaweedFS', () => {
  let infra: TestInfra;
  let s3: S3Client;

  beforeAll(async () => {
    infra = await startInfra();
    s3 = createS3Client(infra.env);
  });
  afterAll(async () => {
    s3?.destroy();
    await infra?.stop();
  });

  it('uploads 5 MiB + remainder parts via presigned PUTs, completes from ListParts, and preserves bytes', async () => {
    const PART = 5 * 1024 * 1024;
    const file = randomBytes(PART + 1234);
    const key = 'u/00000000-0000-7000-8000-00000000000a/d/00000000-0000-7000-8000-0000000000d1/original';

    const { UploadId } = await s3.send(
      new CreateMultipartUploadCommand({ Bucket: TEST_BUCKET, Key: key, ContentType: 'application/pdf' }),
    );
    expect(UploadId).toBeTruthy();

    // The phone PUTs each part to a short-lived presigned URL; it never sees credentials.
    const parts = [file.subarray(0, PART), file.subarray(PART)];
    for (const [i, body] of parts.entries()) {
      const url = await getSignedUrl(
        s3,
        new UploadPartCommand({ Bucket: TEST_BUCKET, Key: key, UploadId, PartNumber: i + 1 }),
        { expiresIn: 900 },
      );
      const res = await fetch(url, { method: 'PUT', body });
      expect(res.status).toBe(200);
    }

    // Resume support + completion use server-side ListParts.
    const listed = await s3.send(new ListPartsCommand({ Bucket: TEST_BUCKET, Key: key, UploadId }));
    expect(listed.Parts?.map((p) => p.PartNumber)).toEqual([1, 2]);

    await s3.send(
      new CompleteMultipartUploadCommand({
        Bucket: TEST_BUCKET,
        Key: key,
        UploadId,
        MultipartUpload: { Parts: listed.Parts!.map((p) => ({ PartNumber: p.PartNumber, ETag: p.ETag })) },
      }),
    );

    const head = await s3.send(new HeadObjectCommand({ Bucket: TEST_BUCKET, Key: key }));
    expect(head.ContentLength).toBe(file.length);

    // Presigned GET (viewer download) returns identical bytes.
    const getUrl = await getSignedUrl(s3, new GetObjectCommand({ Bucket: TEST_BUCKET, Key: key }), {
      expiresIn: 300,
    });
    const downloaded = Buffer.from(await (await fetch(getUrl)).arrayBuffer());
    const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
    expect(sha(downloaded)).toBe(sha(file));
  });

  it('rejects a presigned URL after its signature is tampered with', async () => {
    const url = await getSignedUrl(
      s3,
      new GetObjectCommand({ Bucket: TEST_BUCKET, Key: 'u/x/d/y/original' }),
      { expiresIn: 300 },
    );
    const tampered = url.replace(
      /X-Amz-Signature=([0-9a-f])/,
      (_m, c: string) => `X-Amz-Signature=${c === 'a' ? 'b' : 'a'}`,
    );
    const res = await fetch(tampered);
    expect(res.status).toBe(403);
  });
});
