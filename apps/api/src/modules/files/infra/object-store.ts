import {
  DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, NotFound, PutObjectCommand, S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type { Config } from '../../../common/config.js';

export class ObjectStore {
  private readonly client: S3Client;

  constructor(config: Config) {
    this.client = new S3Client({
      region: config.S3_REGION,
      requestChecksumCalculation: 'WHEN_REQUIRED',
      // Without an endpoint and keys the SDK uses real S3 and the task's IAM role.
      ...(config.S3_ENDPOINT ? { endpoint: config.S3_ENDPOINT, forcePathStyle: true } : {}),
      ...(config.S3_ACCESS_KEY && config.S3_SECRET_KEY
        ? { credentials: { accessKeyId: config.S3_ACCESS_KEY, secretAccessKey: config.S3_SECRET_KEY } }
        : {}),
    });
  }

  presignPut(Bucket: string, Key: string, ContentType: string, ContentLength: number): Promise<string> {
    return getSignedUrl(this.client, new PutObjectCommand({ Bucket, Key, ContentType, ContentLength }), { expiresIn: 300 });
  }

  presignDownload(Bucket: string, Key: string, filename: string): Promise<string> {
    const ResponseContentDisposition = `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`;
    return getSignedUrl(this.client, new GetObjectCommand({ Bucket, Key, ResponseContentDisposition }), { expiresIn: 300 });
  }

  async size(Bucket: string, Key: string): Promise<number | null> {
    try {
      return (await this.client.send(new HeadObjectCommand({ Bucket, Key }))).ContentLength ?? 0;
    } catch (e) {
      if (e instanceof NotFound || (e as { name?: string }).name === 'NotFound') return null;
      throw e;
    }
  }

  async get(Bucket: string, Key: string): Promise<Buffer> {
    const r = await this.client.send(new GetObjectCommand({ Bucket, Key }));
    return Buffer.from(await r.Body!.transformToByteArray());
  }

  async put(Bucket: string, Key: string, body: Buffer, ContentType: string): Promise<void> {
    await this.client.send(new PutObjectCommand({ Bucket, Key, Body: body, ContentType }));
  }

  async delete(Bucket: string, Key: string): Promise<void> {
    await this.client.send(new DeleteObjectCommand({ Bucket, Key }));
  }
}
