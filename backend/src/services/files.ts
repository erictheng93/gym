import { S3Client, PutObjectCommand, DeleteObjectCommand, GetObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { db, files } from '../db/index.js';
import { and, eq } from 'drizzle-orm';
import { randomUUID } from 'crypto';
import { decryptField, encryptField } from './personal-data.js';
import { errorForLog } from '../utils/error-log.js';

const FILE_ID_RETURNING = {
  id: files.id,
} as const;

const FILE_STORAGE_KEY_SELECT = {
  storageKey: files.storageKey,
} as const;

const FILE_CONTENT_SELECT = {
  id: files.id,
  storageKey: files.storageKey,
  mimeType: files.mimeType,
  localContent: files.localContent,
} as const;

class FileService {
  private s3: S3Client | null = null;
  private bucket: string;

  constructor() {
    this.bucket = process.env.R2_BUCKET || 'gym-nexus-files';

    const endpoint = process.env.S3_COMPATIBLE_ENDPOINT;
    if ((endpoint || process.env.R2_ACCOUNT_ID) && process.env.R2_ACCESS_KEY_ID && process.env.R2_SECRET_ACCESS_KEY) {
      this.s3 = new S3Client({
        region: 'auto',
        endpoint: endpoint || `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
        forcePathStyle: !!endpoint,
        credentials: {
          accessKeyId: process.env.R2_ACCESS_KEY_ID,
          secretAccessKey: process.env.R2_SECRET_ACCESS_KEY,
        },
      });
    }
  }

  async upload(
    file: { name: string; type: string; size: number; data: ArrayBuffer },
    options: {
      folder?: string;
      tenantId?: string;
      branchId?: string;
      uploadedBy?: string;
    } = {}
  ): Promise<{ id: string; url: string } | null> {
    const local = !this.s3 && !!options.tenantId &&
      ((options.folder === 'contract-signatures' && file.type === 'image/png' && file.data.byteLength <= 512 * 1024) ||
       (options.folder === 'signed-contracts' && file.type === 'application/pdf' && file.data.byteLength <= 10 * 1024 * 1024));
    if (!this.s3 && !local) {
      console.warn('[Files] R2 not configured');
      return null;
    }

    const ext = file.name.split('.').pop() || '';
    // Storage keys are tenant-scoped so tenants never share an object namespace
    const baseKey = options.folder
      ? `${options.folder}/${randomUUID()}.${ext}`
      : `${randomUUID()}.${ext}`;
    const key = options.tenantId ? `${options.tenantId}/${baseKey}` : baseKey;

    try {
      if (this.s3) await this.s3.send(new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: Buffer.from(file.data),
        ContentType: file.type,
      }), { abortSignal: AbortSignal.timeout(30_000) });

      const id = randomUUID();
      const [newFile] = await db.transaction(async tx => tx.insert(files).values({
        id,
        filename: `${randomUUID()}.${ext}`,
        originalFilename: file.name,
        mimeType: file.type,
        size: file.size,
        storageKey: local ? 'db:' + key : key,
        localContent: local ? encryptField(`files.local_content:${id}`, Buffer.from(file.data).toString('base64')) : null,
        folder: options.folder,
        tenantId: options.tenantId,
        branchId: options.branchId,
        uploadedBy: options.uploadedBy,
      }).returning(FILE_ID_RETURNING));

      return {
        id: newFile.id,
        url: this.downloadPath(newFile.id),
      };
    } catch (error) {
      console.error('[Files] Upload failed:', errorForLog(error));
      return null;
    }
  }

  async delete(fileId: string, tenantId?: string): Promise<boolean> {
    const [file] = await db
      .select(FILE_STORAGE_KEY_SELECT)
      .from(files)
      .where(tenantId ? and(eq(files.id, fileId), eq(files.tenantId, tenantId)) : eq(files.id, fileId))
      .limit(1);

    if (!file) {
      return false;
    }

    try {
      if (!file.storageKey.startsWith('db:')) {
        if (!this.s3) return false;
        await this.s3.send(new DeleteObjectCommand({
          Bucket: this.bucket,
          Key: file.storageKey,
        }), { abortSignal: AbortSignal.timeout(30_000) });
      }

      await db.transaction(async tx => tx.delete(files).where(
        tenantId ? and(eq(files.id, fileId), eq(files.tenantId, tenantId)) : eq(files.id, fileId)
      ));

      return true;
    } catch (error) {
      console.error('[Files] Delete failed:', errorForLog(error));
      return false;
    }
  }

  async getSignedUrl(fileId: string, expiresIn = 3600, tenantId?: string): Promise<string | null> {
    const [file] = await db
      .select(FILE_STORAGE_KEY_SELECT)
      .from(files)
      .where(tenantId ? and(eq(files.id, fileId), eq(files.tenantId, tenantId)) : eq(files.id, fileId))
      .limit(1);

    if (!file) {
      return null;
    }

    try {
      if (file.storageKey.startsWith('db:') && tenantId) {
        const content = await this.getContent(fileId, tenantId);
        return content ? `data:${content.mimeType};base64,${content.data.toString('base64')}` : null;
      }
      if (!this.s3) return null;
      const command = new GetObjectCommand({
        Bucket: this.bucket,
        Key: file.storageKey,
      });

      return await getSignedUrl(this.s3, command, { expiresIn });
    } catch (error) {
      console.error('[Files] Get signed URL failed:', errorForLog(error));
      return null;
    }
  }

  /** Scope both storage backends to the authenticated tenant. */
  async getContent(fileId: string, tenantId: string): Promise<{ data: Buffer; mimeType: string | null } | null> {
    const [file] = await db
      .select(FILE_CONTENT_SELECT)
      .from(files)
      .where(and(eq(files.id, fileId), eq(files.tenantId, tenantId)))
      .limit(1);

    if (!file) {
      return null;
    }

    try {
      if (file.localContent != null) {
        return {
          data: Buffer.from(decryptField(`files.local_content:${file.id}`, file.localContent), 'base64'),
          mimeType: file.mimeType,
        };
      }
      if (!this.s3) return null;
      const object = await this.s3.send(new GetObjectCommand({
        Bucket: this.bucket,
        Key: file.storageKey,
      }), { abortSignal: AbortSignal.timeout(30_000) });
      if (!object.Body) return null;
      return { data: Buffer.from(await object.Body.transformToByteArray()), mimeType: file.mimeType };
    } catch (error) {
      console.error('[Files] Read failed:', errorForLog(error));
      return null;
    }
  }

  downloadPath(id: string): string {
    return `/api/files/${id}/download?redirect=1`;
  }
}

export const fileService = new FileService();
