import { Inject, Injectable } from '@nestjs/common';
import type { UploadIntentInput } from '@erp/contracts';
import { fileTypeFromBuffer } from 'file-type';
import { createHash, randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { CLOCK, type Clock } from '../../../common/clock.js';
import type { Config } from '../../../common/config.js';
import type { Db, Tx } from '../../../common/db.js';
import { errors } from '../../../common/errors.js';
import type { Actor, AuthContext } from '../../../common/request-context.js';
import { CONFIG, DB } from '../../../common/tokens.js';
import { audit } from '../../audit/index.js';
import { emit } from '../../platform/events/outbox.js';
import { ObjectStore } from '../infra/object-store.js';
import { SCANNER, type Scanner } from '../infra/scanner.js';

const MB = 1024 * 1024;
// SVG and HTML are deliberately absent: they can carry script.
const ALLOWED: Record<string, number> = {
  'application/pdf': 25 * MB,
  'image/jpeg': 15 * MB,
  'image/png': 15 * MB,
  'image/webp': 15 * MB,
  'text/csv': 10 * MB,
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 25 * MB,
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 25 * MB,
};

/** Decides whether a user may read files owned by a record of the given type. Registered by the owning module. */
export type FileOwnerResolver = (ownerId: string, auth: AuthContext) => Promise<boolean>;

@Injectable()
export class FilesService {
  private readonly resolvers = new Map<string, FileOwnerResolver>();
  private readonly store: ObjectStore;

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(CONFIG) private readonly config: Config,
    @Inject(SCANNER) private readonly scanner: Scanner,
  ) {
    this.store = new ObjectStore(config);
  }

  registerOwner(ownerType: string, resolver: FileOwnerResolver): void {
    this.resolvers.set(ownerType, resolver);
  }

  async createIntent(input: UploadIntentInput, actor: Actor) {
    const max = ALLOWED[input.mimeType];
    if (max === undefined) throw errors.rule('FILE_TYPE_NOT_ALLOWED', 'Upload a PDF, photo, CSV, Word or Excel file.');
    if (input.sizeBytes > max) throw errors.rule('FILE_TOO_LARGE', `This kind of file can be at most ${max / MB} MB.`);
    const bucket = this.config.S3_QUARANTINE_BUCKET;
    const file = await this.db.file.create({
      data: {
        bucket,
        objectKey: randomUUID(),
        originalName: input.name,
        mimeType: input.mimeType,
        sizeBytes: BigInt(input.sizeBytes),
        classification: input.classification,
        createdBy: actor.userId,
      },
    });
    return {
      id: file.id,
      uploadUrl: await this.store.presignPut(bucket, file.objectKey, input.mimeType, input.sizeBytes),
      headers: { 'Content-Type': input.mimeType },
    };
  }

  /**
   * Attaches an upload to the record that will own it, inside that record's transaction. Only the person who
   * uploaded a file can attach it, and only once. The owning module chooses the classification, not the uploader.
   */
  async attach(tx: Tx, id: string, owner: { type: string; id: string; classification: 'CONFIDENTIAL' | 'RESTRICTED' }, actor: Actor): Promise<void> {
    const r = await tx.file.updateMany({
      where: { id, createdBy: actor.userId, ownerType: null, scanStatus: { in: ['PENDING', 'CLEAN'] } },
      data: { ownerType: owner.type, ownerId: owner.id, classification: owner.classification, linkedAt: this.clock.now() },
    });
    if (r.count !== 1) throw errors.rule('FILE_NOT_USABLE', 'This file cannot be attached. Upload it again.');
  }

  /**
   * A checked image, cropped to the given size, as a JPEG. The caller has already decided that `viewer` may see it;
   * the look is recorded here, like a download.
   */
  async jpeg(id: string, width: number, height: number, viewer: Actor, fit: 'cover' | 'contain' = 'cover'): Promise<Buffer> {
    const file = await this.db.file.findUnique({ where: { id } });
    if (!file || file.scanStatus !== 'CLEAN') throw errors.notFound();
    if (file.classification === 'CONFIDENTIAL' || file.classification === 'RESTRICTED') {
      await this.db.fileAccessLog.create({ data: { fileId: id, userId: viewer.userId!, action: 'VIEW', ip: viewer.ip ?? '0.0.0.0', createdAt: this.clock.now() } });
    }
    const bytes = await this.store.get(file.bucket, file.objectKey);
    return sharp(bytes, { limitInputPixels: 40_000_000 }).resize(width, height, { fit, position: fit === 'cover' ? 'top' : 'centre', background: '#ffffff' }).flatten({ background: '#ffffff' }).jpeg({ quality: 82 }).toBuffer();
  }

  /**
   * Takes every file away from a record and deletes the stored bytes. The rows stay for the access log, with no
   * owner type anybody can read. A file still waiting for its scan is closed, so the scan cannot bring it back.
   */
  async discard(owner: { type: string; id: string }, within: (tx: Tx) => Promise<void>): Promise<void> {
    const gone = await this.db.$transaction(async (tx) => {
      const where = { ownerType: owner.type, ownerId: owner.id };
      const rows = await tx.file.findMany({ where, select: { id: true, bucket: true, objectKey: true } });
      const ids = rows.map((f) => f.id);
      await tx.file.updateMany({ where: { id: { in: ids }, scanStatus: 'PENDING' }, data: { scanStatus: 'ERROR' } });
      await tx.file.updateMany({ where: { id: { in: ids } }, data: { ownerType: `${owner.type}:removed` } });
      await within(tx);
      return rows;
    });
    // Both buckets: a scan may have moved a file between reading its row and now.
    for (const f of gone) {
      await this.store.delete(this.config.S3_QUARANTINE_BUCKET, f.objectKey);
      await this.store.delete(this.config.S3_BUCKET, f.objectKey);
    }
  }

  async complete(id: string, auth: AuthContext): Promise<void> {
    const file = await this.db.file.findUnique({ where: { id } });
    if (!file || file.createdBy !== auth.userId) throw errors.notFound();
    if (file.scanStatus !== 'PENDING') return;
    if ((await this.store.size(file.bucket, file.objectKey)) === null) {
      throw errors.rule('UPLOAD_MISSING', 'The file did not finish uploading. Try again.');
    }
    await this.db.$transaction((tx) =>
      emit(tx, { type: 'file.uploaded', aggregateType: 'file', aggregateId: id, payload: {} }),
    );
  }

  /**
   * Removes the stored bytes of uploads that were never attached to anything, once they are old enough that nobody is
   * still filling in the form. A file that a photo, document or import points at is never touched. The record stays for the access log.
   */
  async clearAbandoned(olderThanDays: number): Promise<number> {
    const cutoff = new Date(this.clock.now().getTime() - olderThanDays * 86_400_000);
    const abandoned = {
      ownerType: null, createdAt: { lt: cutoff },
      profiles: { none: {} }, photos: { none: {} }, importSources: { none: {} }, importErrors: { none: {} }, personDocuments: { none: {} },
      documentVersions: { none: {} }, applicationDocuments: { none: {} }, jobApplicationResume: { none: {} }, staffDocumentFile: { none: {} },
    };
    const files = await this.db.file.findMany({ where: abandoned, take: 200 });
    let cleared = 0;
    for (const f of files) {
      // Claimed first, with every condition checked again in the same statement: a file that was linked or used since the list was read is not taken.
      const r = await this.db.file.updateMany({ where: { id: f.id, ...abandoned }, data: { ownerType: 'abandoned' } });
      if (r.count === 0) continue;
      await this.store.delete(this.config.S3_QUARANTINE_BUCKET, f.objectKey);
      await this.store.delete(this.config.S3_BUCKET, f.objectKey);
      cleared++;
    }
    return cleared;
  }

  /** Run by the worker. Idempotent. Throws when a verdict cannot be reached, so the job is retried. */
  async process(id: string): Promise<void> {
    const file = await this.db.file.findUnique({ where: { id } });
    if (!file || file.scanStatus !== 'PENDING') return;
    const size = await this.store.size(file.bucket, file.objectKey);
    if (size === null) throw new Error(`Object for file ${id} is missing`);
    if (size > (ALLOWED[file.mimeType] ?? 0)) return this.reject(file, 'ERROR', 'too_large');

    let bytes = await this.store.get(file.bucket, file.objectKey);
    if ((await this.scanner.scan(bytes)) === 'INFECTED') return this.reject(file, 'INFECTED', 'malware');

    const sniffed = (await fileTypeFromBuffer(bytes))?.mime;
    const matches =
      file.mimeType === 'text/csv' ? sniffed === undefined && !bytes.includes(0) : sniffed === file.mimeType;
    if (!matches) return this.reject(file, 'ERROR', 'content_type_mismatch');

    if (file.mimeType.startsWith('image/')) {
      // Re-encoding drops EXIF (GPS position, device) after applying its rotation.
      try {
        bytes = await sharp(bytes, { limitInputPixels: 40_000_000 }).rotate().toBuffer();
      } catch {
        return this.reject(file, 'ERROR', 'unreadable_image');
      }
    }

    const target = this.config.S3_BUCKET;
    await this.store.put(target, file.objectKey, bytes, file.mimeType);
    // Only if it is still waiting: the file may have been removed while it was being scanned.
    const kept = await this.db.file.updateMany({
      where: { id, scanStatus: 'PENDING' },
      data: {
        bucket: target,
        scanStatus: 'CLEAN',
        sizeBytes: BigInt(bytes.length),
        sha256: createHash('sha256').update(bytes).digest('hex'),
      },
    });
    if (kept.count === 0) await this.store.delete(target, file.objectKey);
    await this.store.delete(file.bucket, file.objectKey);
  }

  private async reject(file: { id: string; bucket: string; objectKey: string }, status: 'INFECTED' | 'ERROR', reason: string) {
    await this.store.delete(file.bucket, file.objectKey);
    await this.db.$transaction(async (tx) => {
      await tx.file.update({ where: { id: file.id }, data: { scanStatus: status } });
      await audit(tx, { userId: null, requestId: `file-scan:${file.id}`, ip: null }, {
        action: status === 'INFECTED' ? 'file.infected' : 'file.rejected',
        entityType: 'file',
        entityId: file.id,
        reason,
      });
    });
  }

  async downloadUrl(id: string, auth: AuthContext, ip: string): Promise<{ url: string }> {
    const file = await this.db.file.findUnique({ where: { id } });
    if (!file || !(await this.mayRead(file, auth))) throw errors.notFound();
    if (file.scanStatus !== 'CLEAN') throw errors.rule('FILE_NOT_READY', 'This file is not available for download.');
    if (file.classification === 'CONFIDENTIAL' || file.classification === 'RESTRICTED') {
      await this.db.fileAccessLog.create({ data: { fileId: id, userId: auth.userId, action: 'DOWNLOAD', ip, createdAt: this.clock.now() } });
    }
    return { url: await this.store.presignDownload(file.bucket, file.objectKey, file.originalName) };
  }

  private async mayRead(
    file: { classification: string; ownerType: string | null; ownerId: string | null; createdBy: string | null },
    auth: AuthContext,
  ): Promise<boolean> {
    if (file.classification === 'PUBLIC') return true;
    if (file.ownerType && file.ownerId) {
      return (await this.resolvers.get(file.ownerType)?.(file.ownerId, auth)) ?? false;
    }
    return file.createdBy === auth.userId;
  }
}
