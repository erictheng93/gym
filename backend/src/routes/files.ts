/**
 * Files API Routes
 * Handles file uploads, downloads, and management
 */

import { getStaffBranchIds, managerBranchFilter } from '../middleware/staff-scope.js';
import { Hono, type Context } from 'hono';
import { db, files, contracts } from '../db/index.js';
import { eq, and, desc, or } from 'drizzle-orm';
import { fileService } from '../services/files.js';
import { requireAuth, requireTenant } from '../middleware/index.js';
import type { AuthVariables, TenantVariables } from '../middleware/index.js';

type Variables = AuthVariables & TenantVariables;

async function fileScope(c: Context<{ Variables: Variables }>) {
  return and(eq(files.tenantId, c.get('tenantId')!), await managerBranchFilter(c, files.branchId));
}

const FILE_RETURNING = {
  id: files.id,
  createdAt: files.createdAt,
  updatedAt: files.updatedAt,
  tenantId: files.tenantId,
  uploadedBy: files.uploadedBy,
  filename: files.filename,
  originalFilename: files.originalFilename,
  mimeType: files.mimeType,
  size: files.size,
  folder: files.folder,
  title: files.title,
  description: files.description,
  width: files.width,
  height: files.height,
  metadata: files.metadata,
};

const FILE_ID_SELECT = {
  id: files.id,
  folder: files.folder,
};

const FILE_STORAGE_STATS_SELECT = {
  size: files.size,
  mimeType: files.mimeType,
  folder: files.folder,
};

const app = new Hono<{ Variables: Variables }>();

app.use('*', requireAuth);
app.use('*', requireTenant);

/**
 * GET /api/files
 * List files with pagination
 */
app.get('/', async (c) => {
  const { page = '1', limit = '20', folder } = c.req.query();

  const pageNum = Math.max(1, parseInt(page));
  const limitNum = Math.min(100, Math.max(1, parseInt(limit)));
  const offset = (pageNum - 1) * limitNum;

  const conditions = [await fileScope(c)];
  if (folder) {
    conditions.push(eq(files.folder, folder));
  }

  const allFiles = await db
    .select(FILE_RETURNING)
    .from(files)
    .where(and(...conditions))
    .orderBy(desc(files.createdAt))
    .limit(limitNum)
    .offset(offset);

  // Add public URLs to files
  const filesWithUrls = allFiles.map(file => ({
    ...file,
    url: fileService.downloadPath(file.id),
  }));

  return c.json({
    success: true,
    data: filesWithUrls,
    pagination: {
      page: pageNum,
      limit: limitNum,
    },
  });
});

/**
 * GET /api/files/stats
 * Get storage statistics
 * Must be registered before GET /:id, which would otherwise match "stats" (#108)
 */
app.get('/stats', async (c) => {

  const allFiles = await db
    .select(FILE_STORAGE_STATS_SELECT)
    .from(files)
    .where(await fileScope(c));

  const totalSize = allFiles.reduce((sum, f) => sum + (f.size || 0), 0);
  const totalCount = allFiles.length;

  // Group by mime type
  const byType = allFiles.reduce((acc, f) => {
    const type = f.mimeType?.split('/')[0] || 'unknown';
    acc[type] = (acc[type] || 0) + 1;
    return acc;
  }, {} as Record<string, number>);

  // Group by folder
  const byFolder = allFiles.reduce((acc, f) => {
    const folder = f.folder || 'root';
    acc[folder] = (acc[folder] || 0) + 1;
    return acc;
  }, {} as Record<string, number>);

  return c.json({
    success: true,
    data: {
      totalFiles: totalCount,
      totalSizeBytes: totalSize,
      totalSizeMB: Math.round(totalSize / 1024 / 1024 * 100) / 100,
      byType,
      byFolder,
    },
  });
});

/**
 * GET /api/files/:id
 * Get file by ID
 */
app.get('/:id', async (c) => {
  const { id } = c.req.param();

  const [file] = await db
    .select(FILE_RETURNING)
    .from(files)
    .where(
      and(
        eq(files.id, id),
        await fileScope(c)
      )
    )
    .limit(1);

  if (!file) {
    return c.json({ success: false, error: '檔案不存在' }, 404);
  }

  return c.json({
    success: true,
    data: {
      ...file,
      url: fileService.downloadPath(file.id),
    },
  });
});

/**
 * GET /api/files/:id/download
 * Get signed download URL
 */
app.get('/:id/download', async (c) => {
  const tenantId = c.get('tenantId')!;
  const { id } = c.req.param();
  const { expires = '3600' } = c.req.query();

  const [file] = await db
    .select({ storageKey: files.storageKey })
    .from(files)
    .where(
      and(
        eq(files.id, id),
        await fileScope(c)
      )
    )
    .limit(1);

  if (!file) {
    return c.json({ success: false, error: '檔案不存在' }, 404);
  }

  const ttl = Number(expires);
  if (!Number.isInteger(ttl) || ttl < 1 || ttl > 3600) {
    return c.json({ success: false, error: '下載連結效期必須介於 1 至 3600 秒' }, 400);
  }
  c.header('Cache-Control', 'private, no-store');
  if (file.storageKey.startsWith('db:')) {
    if (c.req.query('redirect') !== '1') {
      return c.json({ success: true, data: { url: fileService.downloadPath(id), expiresIn: null } });
    }
    const content = await fileService.getContent(id, tenantId);
    if (!content) return c.json({ success: false, error: '無法讀取檔案' }, 500);
    return c.body(new Uint8Array(content.data), 200, { 'Content-Type': content.mimeType || 'application/octet-stream' });
  }
  const signedUrl = await fileService.getSignedUrl(id, ttl, tenantId);

  if (!signedUrl) {
    return c.json({ success: false, error: '無法生成下載連結' }, 500);
  }

  if (c.req.query('redirect') === '1') return c.redirect(signedUrl);
  return c.json({
    success: true,
    data: {
      url: signedUrl,
      expiresIn: ttl,
    },
  });
});

/**
 * POST /api/files
 * Upload a new file
 */
app.post('/', async (c) => {
  const user = c.get('user');
  const tenantId = c.get('tenantId')!;

  const body = await c.req.parseBody();
  const file = body['file'];

  if (!file || !(file instanceof File)) {
    return c.json({ success: false, error: '請選擇檔案' }, 400);
  }

  const branchIds = await getStaffBranchIds(c);
  const tenantAdmin = user?.role === 'admin' || user?.role === 'super_admin';
  const branchId = typeof body.branchId === 'string' ? body.branchId : tenantAdmin ? undefined : branchIds[0];
  if ((!tenantAdmin && !branchId) || (branchId !== undefined && !branchIds.includes(branchId))) {
    return c.json({ success: false, error: '無法存取此分店' }, 403);
  }

  const folder = typeof body['folder'] === 'string' ? body['folder'] : undefined;
  if (folder === 'contract-signatures' || folder === 'signed-contracts') {
    return c.json({ success: false, error: '請透過合約簽署流程存入此資料夾' }, 400);
  }
  const title = typeof body['title'] === 'string' ? body['title'] : undefined;
  const description = typeof body['description'] === 'string' ? body['description'] : undefined;

  // Validate file size (max 50MB)
  if (file.size > 50 * 1024 * 1024) {
    return c.json({ success: false, error: '檔案大小不得超過 50MB' }, 400);
  }

  // Validate file type
  const allowedTypes = [
    'image/jpeg', 'image/png', 'image/gif', 'image/webp',
    'application/pdf',
    'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.ms-excel', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'text/plain', 'text/csv',
  ];

  if (!allowedTypes.includes(file.type)) {
    return c.json({ success: false, error: '不支援的檔案類型' }, 400);
  }

  const arrayBuffer = await file.arrayBuffer();

  const result = await fileService.upload(
    {
      name: file.name,
      type: file.type,
      size: file.size,
      data: arrayBuffer,
    },
    {
      folder,
      branchId,
      tenantId,
      uploadedBy: user?.id,
    }
  );

  if (!result) {
    return c.json({ success: false, error: '上傳失敗' }, 500);
  }

  // Update title and description if provided
  if (title || description) {
    await db.transaction(async tx => tx
      .update(files)
      .set({
        title,
        description,
        updatedAt: new Date(),
      })
      .where(and(eq(files.id, result.id), eq(files.tenantId, tenantId))));
  }

  return c.json({
    success: true,
    data: {
      id: result.id,
      url: result.url,
    },
  }, 201);
});

/**
 * PATCH /api/files/:id
 * Update file metadata
 */
app.patch('/:id', async (c) => {
  const { id } = c.req.param();

  const body = await c.req.json<{
    title?: string;
    description?: string;
    folder?: string;
  }>();

  const scope = await fileScope(c);
  const [updated] = await db.transaction(async tx => tx
    .update(files)
    .set({
      title: body.title,
      description: body.description,
      folder: body.folder,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(files.id, id),
        scope
      )
    )
    .returning(FILE_RETURNING));

  if (!updated) {
    return c.json({ success: false, error: '檔案不存在' }, 404);
  }

  return c.json({
    success: true,
    data: {
      ...updated,
      url: fileService.downloadPath(updated.id),
    },
  });
});

/**
 * DELETE /api/files/:id
 * Delete a file
 */
app.delete('/:id', async (c) => {
  const tenantId = c.get('tenantId')!;
  const { id } = c.req.param();

  const [existingFile] = await db
    .select(FILE_ID_SELECT)
    .from(files)
    .where(
      and(
        eq(files.id, id),
        await fileScope(c)
      )
    )
    .limit(1);

  if (!existingFile) {
    return c.json({ success: false, error: '檔案不存在' }, 404);
  }

  // A signed contract's signature is immutable; deleting the image would leave it "signed" without one.
  const [signedContract] = await db.select({ id: contracts.id }).from(contracts)
    .where(or(eq(contracts.digitalSignature, id), eq(contracts.contractPdf, id))).limit(1);
  if (signedContract || ['contract-signatures', 'signed-contracts'].includes(existingFile.folder ?? '')) {
    return c.json({ success: false, error: '此檔案為合約簽名，無法刪除' }, 409);
  }

  const deleted = await fileService.delete(id, tenantId);

  if (!deleted) {
    return c.json({ success: false, error: '刪除失敗' }, 500);
  }

  return c.json({ success: true, message: '檔案已刪除' });
});

export default app;
