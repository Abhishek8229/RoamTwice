import {
  CreateBucketCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type { Env } from '../env';

/** Private object storage. Objects are never public; access goes through short-lived signed URLs after authorisation. */
export function createStorage(env: Env) {
  const client = new S3Client({
    region: env.S3_REGION,
    endpoint: env.S3_ENDPOINT || undefined,
    forcePathStyle: env.S3_FORCE_PATH_STYLE,
    // Default flexible checksums add signed query parameters some S3-compatible stores reject.
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
    credentials:
      env.S3_ACCESS_KEY_ID && env.S3_SECRET_ACCESS_KEY
        ? { accessKeyId: env.S3_ACCESS_KEY_ID, secretAccessKey: env.S3_SECRET_ACCESS_KEY }
        : undefined,
  });
  const Bucket = env.S3_BUCKET;
  return {
    bucket: Bucket,
    async ensureBucket(): Promise<void> {
      try {
        await client.send(new HeadBucketCommand({ Bucket }));
      } catch {
        await client.send(new CreateBucketCommand({ Bucket }));
      }
    },
    async ping(): Promise<boolean> {
      try {
        await client.send(new HeadBucketCommand({ Bucket }));
        return true;
      } catch {
        return false;
      }
    },
    async put(key: string, body: Buffer | Uint8Array | string, contentType: string): Promise<void> {
      await client.send(
        new PutObjectCommand({ Bucket, Key: key, Body: body, ContentType: contentType }),
      );
    },
    async get(key: string): Promise<Buffer> {
      const out = await client.send(new GetObjectCommand({ Bucket, Key: key }));
      const bytes = await out.Body!.transformToByteArray();
      return Buffer.from(bytes);
    },
    /** Stored size in bytes, without downloading the object. */
    async size(key: string): Promise<number> {
      const out = await client.send(new HeadObjectCommand({ Bucket, Key: key }));
      return out.ContentLength ?? 0;
    },
    async remove(key: string): Promise<void> {
      await client.send(new DeleteObjectCommand({ Bucket, Key: key }));
    },
    async signedGet(key: string, seconds = 300, filename?: string): Promise<string> {
      return getSignedUrl(
        client,
        new GetObjectCommand({
          Bucket,
          Key: key,
          ResponseContentDisposition: filename ? `attachment; filename="${filename}"` : undefined,
        }),
        { expiresIn: seconds },
      );
    },
    /** The signature covers the declared length, so the store refuses a larger body. */
    async signedPut(
      key: string,
      contentType: string,
      bytes: number,
      seconds = 300,
    ): Promise<string> {
      return getSignedUrl(
        client,
        new PutObjectCommand({ Bucket, Key: key, ContentType: contentType, ContentLength: bytes }),
        { expiresIn: seconds, signableHeaders: new Set(['content-type', 'content-length']) },
      );
    },
  };
}
export type Storage = ReturnType<typeof createStorage>;
