import { Hono } from 'hono';
import { zValidator } from '../utils/member-validator.js';
import { z } from 'zod';
import { db, teachingMaterials, files } from '../db/index.js';
import { eq, and, sql, like, or, inArray } from 'drizzle-orm';
import { coachAuthMiddleware, requireCoach } from '../middleware/index.js';
import type { CoachVariables } from '../middleware/index.js';

// =============================================================================
// COACH TEACHING MATERIALS ROUTES
// =============================================================================
// CRUD operations for teaching materials (exercises, videos, documents)

const app = new Hono<{ Variables: CoachVariables }>();

const TEACHING_MATERIAL_SELECT = {
  id: teachingMaterials.id,
  type: teachingMaterials.type,
  category: teachingMaterials.category,
  name: teachingMaterials.name,
  description: teachingMaterials.description,
  fileId: teachingMaterials.fileId,
  videoUrl: teachingMaterials.videoUrl,
  thumbnailUrl: teachingMaterials.thumbnailUrl,
  muscleGroups: teachingMaterials.muscleGroups,
  equipment: teachingMaterials.equipment,
  difficulty: teachingMaterials.difficulty,
  instructions: teachingMaterials.instructions,
  tips: teachingMaterials.tips,
  commonMistakes: teachingMaterials.commonMistakes,
  isActive: teachingMaterials.isActive,
  isPublic: teachingMaterials.isPublic,
  createdBy: teachingMaterials.createdBy,
  createdAt: teachingMaterials.createdAt,
  updatedAt: teachingMaterials.updatedAt,
  tenantId: teachingMaterials.tenantId,
};

const TEACHING_MATERIAL_COUNT_SELECT = {
  count: sql<number>`count(*)`,
};

const TEACHING_MATERIAL_LIST_SELECT = {
  id: teachingMaterials.id,
  type: teachingMaterials.type,
  category: teachingMaterials.category,
  name: teachingMaterials.name,
  description: teachingMaterials.description,
  fileId: teachingMaterials.fileId,
  videoUrl: teachingMaterials.videoUrl,
  thumbnailUrl: teachingMaterials.thumbnailUrl,
  muscleGroups: teachingMaterials.muscleGroups,
  equipment: teachingMaterials.equipment,
  difficulty: teachingMaterials.difficulty,
  isPublic: teachingMaterials.isPublic,
  createdAt: teachingMaterials.createdAt,
};

const TEACHING_MATERIAL_CATEGORY_SELECT = {
  type: teachingMaterials.type,
  category: teachingMaterials.category,
  count: sql<number>`count(*)`,
};

const TEACHING_MATERIAL_MUSCLE_GROUPS_SELECT = {
  muscleGroups: teachingMaterials.muscleGroups,
};

const TEACHING_MATERIAL_EQUIPMENT_SELECT = {
  equipment: teachingMaterials.equipment,
};

const TEACHING_MATERIAL_SEARCH_SELECT = {
  id: teachingMaterials.id,
  type: teachingMaterials.type,
  category: teachingMaterials.category,
  name: teachingMaterials.name,
  description: teachingMaterials.description,
  thumbnailUrl: teachingMaterials.thumbnailUrl,
  muscleGroups: teachingMaterials.muscleGroups,
  equipment: teachingMaterials.equipment,
  difficulty: teachingMaterials.difficulty,
  isPublic: teachingMaterials.isPublic,
};

const TEACHING_MATERIAL_RELATED_SELECT = {
  id: teachingMaterials.id,
  type: teachingMaterials.type,
  name: teachingMaterials.name,
  category: teachingMaterials.category,
  difficulty: teachingMaterials.difficulty,
  muscleGroups: teachingMaterials.muscleGroups,
  isPublic: teachingMaterials.isPublic,
};

const TEACHING_MATERIAL_CREATE_RETURNING = {
  id: teachingMaterials.id,
  type: teachingMaterials.type,
  name: teachingMaterials.name,
};

const TEACHING_MATERIAL_ID_RETURNING = {
  id: teachingMaterials.id,
};

export const TEACHING_MATERIAL_WITH_FILE_SELECT = {
  material: TEACHING_MATERIAL_SELECT,
  fileId: files.id,
  filename: files.filename,
  mimeType: files.mimeType,
  size: files.size,
};

// Decision 22: a coach sees active public materials and their own private ones.
const visibleTo = (coach: { id: string; tenantId: string }) => and(
  eq(teachingMaterials.tenantId, coach.tenantId),
  eq(teachingMaterials.isActive, true),
  or(eq(teachingMaterials.isPublic, true), eq(teachingMaterials.createdBy, coach.id)),
)!;

// Apply auth middleware to all routes
app.use('*', coachAuthMiddleware, requireCoach);

// -----------------------------------------------------------------------------
// Validation Schemas
// -----------------------------------------------------------------------------

export const createMaterialSchema = z.object({
  type: z.enum(['EXERCISE', 'VIDEO', 'DOCUMENT', 'TEMPLATE']),
  category: z.string().min(1, '請選擇分類'),
  name: z.string().min(1, '請輸入名稱'),
  description: z.string().optional(),
  file_id: z.string().uuid().optional(),
  video_url: z.string().url().optional(),
  thumbnail_url: z.string().url().max(500).optional(),
  muscle_groups: z.array(z.string()).optional().default([]),
  equipment: z.array(z.string()).optional().default([]),
  difficulty: z.string().optional(),
  instructions: z.array(z.string()).optional().default([]),
  tips: z.array(z.string()).optional().default([]),
  common_mistakes: z.array(z.string()).optional().default([]),
});

export const updateMaterialSchema = z.object({
  category: z.string().optional(),
  name: z.string().optional(),
  description: z.string().optional(),
  file_id: z.string().uuid().optional().nullable(),
  video_url: z.string().url().optional().nullable(),
  thumbnail_url: z.string().url().max(500).optional().nullable(),
  muscle_groups: z.array(z.string()).optional(),
  equipment: z.array(z.string()).optional(),
  difficulty: z.string().optional(),
  instructions: z.array(z.string()).optional(),
  tips: z.array(z.string()).optional(),
  common_mistakes: z.array(z.string()).optional(),
  is_active: z.boolean().optional(),
});

/** Insert values from a validated create body; visibility and ownership are set by the caller. */
export const toInsertValues = (data: z.infer<typeof createMaterialSchema>) => ({
  type: data.type,
  category: data.category,
  name: data.name,
  description: data.description,
  fileId: data.file_id,
  videoUrl: data.video_url,
  thumbnailUrl: data.thumbnail_url,
  muscleGroups: data.muscle_groups,
  equipment: data.equipment,
  difficulty: data.difficulty,
  instructions: data.instructions,
  tips: data.tips,
  commonMistakes: data.common_mistakes,
});

/** Update values from a validated PATCH body: only the fields that were sent. */
export function toUpdateValues(data: z.infer<typeof updateMaterialSchema>) {
  const updateData: Partial<typeof teachingMaterials.$inferInsert> = { updatedAt: new Date() };
  if (data.category !== undefined) updateData.category = data.category;
  if (data.name !== undefined) updateData.name = data.name;
  if (data.description !== undefined) updateData.description = data.description;
  if (data.file_id !== undefined) updateData.fileId = data.file_id;
  if (data.video_url !== undefined) updateData.videoUrl = data.video_url;
  if (data.thumbnail_url !== undefined) updateData.thumbnailUrl = data.thumbnail_url;
  if (data.muscle_groups !== undefined) updateData.muscleGroups = data.muscle_groups;
  if (data.equipment !== undefined) updateData.equipment = data.equipment;
  if (data.difficulty !== undefined) updateData.difficulty = data.difficulty;
  if (data.instructions !== undefined) updateData.instructions = data.instructions;
  if (data.tips !== undefined) updateData.tips = data.tips;
  if (data.common_mistakes !== undefined) updateData.commonMistakes = data.common_mistakes;
  if (data.is_active !== undefined) updateData.isActive = data.is_active;
  return updateData;
}

/** Detail response of one material joined with its file. */
export function toDetailResponse(result: {
  material: typeof teachingMaterials.$inferSelect;
  fileId: string | null; filename: string | null; mimeType: string | null; size: number | null;
}) {
  const { material } = result;
  return {
    id: material.id,
    type: material.type,
    category: material.category,
    name: material.name,
    description: material.description,
    file_id: material.fileId,
    file: result.fileId ? {
      id: result.fileId,
      filename: result.filename,
      mime_type: result.mimeType,
      size: result.size,
    } : null,
    video_url: material.videoUrl,
    thumbnail_url: material.thumbnailUrl,
    muscle_groups: material.muscleGroups,
    equipment: material.equipment,
    difficulty: material.difficulty,
    instructions: material.instructions,
    tips: material.tips,
    common_mistakes: material.commonMistakes,
    is_active: material.isActive,
    is_public: material.isPublic,
    created_at: material.createdAt,
    updated_at: material.updatedAt,
  };
}

// -----------------------------------------------------------------------------
// GET /api/coach/teaching-materials - List Teaching Materials
// -----------------------------------------------------------------------------

app.get('/', async (c) => {
  const coach = c.get('coach')!;
  const {
    type,
    category,
    difficulty,
    muscle_groups,
    equipment: equipmentFilter,
    search,
    limit = '20',
    offset = '0',
  } = c.req.query();

  const limitNum = Math.min(parseInt(limit), 100);
  const offsetNum = parseInt(offset);

  const conditions = [visibleTo(coach)];

  if (type) {
    conditions.push(eq(teachingMaterials.type, type as 'EXERCISE' | 'VIDEO' | 'DOCUMENT' | 'TEMPLATE'));
  }

  if (category) {
    conditions.push(eq(teachingMaterials.category, category));
  }

  if (difficulty) {
    conditions.push(eq(teachingMaterials.difficulty, difficulty));
  }

  if (search) {
    conditions.push(
      or(
        like(teachingMaterials.name, `%${search}%`),
        like(teachingMaterials.description, `%${search}%`)
      )!
    );
  }

  // For muscle_groups and equipment, we need to use JSON containment
  // This is a simplified approach - in production you might want GIN indexes

  // Get materials and total count in parallel
  const [initialMaterialsData, [countResult]] = await Promise.all([
    db
      .select(TEACHING_MATERIAL_LIST_SELECT)
      .from(teachingMaterials)
      .where(and(...conditions))
      .orderBy(teachingMaterials.category, teachingMaterials.name)
      .limit(limitNum)
      .offset(offsetNum),
    db
      .select(TEACHING_MATERIAL_COUNT_SELECT)
      .from(teachingMaterials)
      .where(and(...conditions)),
  ]);

  let materialsData = initialMaterialsData;

  // Filter by muscle_groups if provided
  if (muscle_groups) {
    const targetGroups = muscle_groups.split(',');
    materialsData = materialsData.filter(m => {
      const groups = m.muscleGroups as string[] || [];
      return targetGroups.some(g => groups.includes(g));
    });
  }

  // Filter by equipment if provided
  if (equipmentFilter) {
    const targetEquipment = equipmentFilter.split(',');
    materialsData = materialsData.filter(m => {
      const equip = m.equipment as string[] || [];
      return targetEquipment.some(e => equip.includes(e));
    });
  }

  return c.json({
    success: true,
    data: materialsData.map(m => ({
      id: m.id,
      type: m.type,
      category: m.category,
      name: m.name,
      description: m.description,
      file_id: m.fileId,
      video_url: m.videoUrl,
      thumbnail_url: m.thumbnailUrl,
      muscle_groups: m.muscleGroups,
      equipment: m.equipment,
      difficulty: m.difficulty,
      is_public: m.isPublic,
      created_at: m.createdAt,
    })),
    meta: {
      total: Number(countResult?.count || 0),
      limit: limitNum,
      offset: offsetNum,
    },
  });
});

// -----------------------------------------------------------------------------
// GET /api/coach/teaching-materials/categories - Get Categories by Type
// -----------------------------------------------------------------------------

app.get('/categories', async (c) => {
  const coach = c.get('coach')!;

  // Get categories grouped by type
  const categoriesData = await db
    .select(TEACHING_MATERIAL_CATEGORY_SELECT)
    .from(teachingMaterials)
    .where(visibleTo(coach))
    .groupBy(teachingMaterials.type, teachingMaterials.category)
    .orderBy(teachingMaterials.type, teachingMaterials.category);

  // Group by type
  const result: Record<string, Array<{ category: string; count: number }>> = {};

  for (const row of categoriesData) {
    if (!result[row.type]) {
      result[row.type] = [];
    }
    result[row.type].push({
      category: row.category,
      count: Number(row.count),
    });
  }

  return c.json({
    success: true,
    data: result,
  });
});

// -----------------------------------------------------------------------------
// GET /api/coach/teaching-materials/muscle-groups - Get Muscle Groups
// -----------------------------------------------------------------------------

app.get('/muscle-groups', async (c) => {
  const coach = c.get('coach')!;

  // Get all unique muscle groups
  const materialsData = await db
    .select(TEACHING_MATERIAL_MUSCLE_GROUPS_SELECT)
    .from(teachingMaterials)
    .where(visibleTo(coach));

  // Extract unique muscle groups
  const muscleGroupsSet = new Set<string>();
  for (const m of materialsData) {
    const groups = m.muscleGroups as string[] || [];
    for (const g of groups) {
      muscleGroupsSet.add(g);
    }
  }

  const muscleGroups = Array.from(muscleGroupsSet).sort();

  return c.json({
    success: true,
    data: muscleGroups,
  });
});

// -----------------------------------------------------------------------------
// GET /api/coach/teaching-materials/equipment - Get Equipment Types
// -----------------------------------------------------------------------------

app.get('/equipment', async (c) => {
  const coach = c.get('coach')!;

  // Get all unique equipment
  const materialsData = await db
    .select(TEACHING_MATERIAL_EQUIPMENT_SELECT)
    .from(teachingMaterials)
    .where(visibleTo(coach));

  // Extract unique equipment
  const equipmentSet = new Set<string>();
  for (const m of materialsData) {
    const equip = m.equipment as string[] || [];
    for (const e of equip) {
      equipmentSet.add(e);
    }
  }

  const equipment = Array.from(equipmentSet).sort();

  return c.json({
    success: true,
    data: equipment,
  });
});

// -----------------------------------------------------------------------------
// GET /api/coach/teaching-materials/search - Search Materials
// -----------------------------------------------------------------------------

app.get('/search', async (c) => {
  const coach = c.get('coach')!;
  const {
    q,
    muscle_groups,
    equipment: equipmentFilter,
    difficulty,
    types,
    limit = '20',
  } = c.req.query();

  const limitNum = Math.min(parseInt(limit), 50);

  const conditions = [visibleTo(coach)];

  if (q) {
    conditions.push(
      or(
        like(teachingMaterials.name, `%${q}%`),
        like(teachingMaterials.description, `%${q}%`),
        like(teachingMaterials.category, `%${q}%`)
      )!
    );
  }

  if (difficulty) {
    conditions.push(eq(teachingMaterials.difficulty, difficulty));
  }

  if (types) {
    const typeList = types.split(',') as Array<'EXERCISE' | 'VIDEO' | 'DOCUMENT' | 'TEMPLATE'>;
    conditions.push(inArray(teachingMaterials.type, typeList));
  }

  // Get materials
  let materialsData = await db
    .select(TEACHING_MATERIAL_SEARCH_SELECT)
    .from(teachingMaterials)
    .where(and(...conditions))
    .orderBy(teachingMaterials.name)
    .limit(limitNum);

  // Filter by muscle_groups if provided
  if (muscle_groups) {
    const targetGroups = muscle_groups.split(',');
    materialsData = materialsData.filter(m => {
      const groups = m.muscleGroups as string[] || [];
      return targetGroups.some(g => groups.includes(g));
    });
  }

  // Filter by equipment if provided
  if (equipmentFilter) {
    const targetEquipment = equipmentFilter.split(',');
    materialsData = materialsData.filter(m => {
      const equip = m.equipment as string[] || [];
      return targetEquipment.some(e => equip.includes(e));
    });
  }

  return c.json({
    success: true,
    data: materialsData.map(m => ({
      id: m.id,
      type: m.type,
      category: m.category,
      name: m.name,
      description: m.description,
      thumbnail_url: m.thumbnailUrl,
      muscle_groups: m.muscleGroups,
      equipment: m.equipment,
      difficulty: m.difficulty,
      is_public: m.isPublic,
    })),
  });
});

// -----------------------------------------------------------------------------
// GET /api/coach/teaching-materials/:id - Get Material Details
// -----------------------------------------------------------------------------

app.get('/:id', async (c) => {
  const coach = c.get('coach')!;
  const { id } = c.req.param();
  // Get material and file info in a single query
  const [result] = await db
    .select(TEACHING_MATERIAL_WITH_FILE_SELECT)
    .from(teachingMaterials)
    .leftJoin(files, and(eq(teachingMaterials.fileId, files.id), eq(files.tenantId, teachingMaterials.tenantId)))
    .where(and(eq(teachingMaterials.id, id), visibleTo(coach)))
    .limit(1);

  if (!result) {
    return c.json({
      success: false,
      error: '找不到教學資源',
      code: 'NOT_FOUND',
    }, 404);
  }

  const { material } = result;

  // Get related materials (same muscle groups or category)
  const muscleGroups = material.muscleGroups as string[] || [];
  let related: Array<{
    id: string;
    type: string;
    name: string;
    category: string;
    difficulty: string | null;
    muscleGroups: unknown;
    isPublic: boolean;
  }> = [];

  if (muscleGroups.length > 0) {
    const allMaterials = await db
      .select(TEACHING_MATERIAL_RELATED_SELECT)
      .from(teachingMaterials)
      .where(and(visibleTo(coach), sql`${teachingMaterials.id} != ${id}`))
      .limit(50);

    // Filter by shared muscle groups
    related = allMaterials
      .filter(m => {
        const groups = m.muscleGroups as string[] || [];
        return muscleGroups.some(g => groups.includes(g));
      })
      .slice(0, 5);
  }

  return c.json({
    success: true,
    data: {
      ...toDetailResponse(result),
      related: related.map(r => ({
        id: r.id,
        type: r.type,
        name: r.name,
        category: r.category,
        difficulty: r.difficulty,
        muscle_groups: r.muscleGroups,
        is_public: r.isPublic,
      })),
    },
  });
});

// -----------------------------------------------------------------------------
// POST /api/coach/teaching-materials - Create Teaching Material
// -----------------------------------------------------------------------------

export async function validMaterialFile(tenantId: string, fileId?: string | null) {
  if (!fileId) return true;
  const [file] = await db.select({ id: files.id }).from(files)
    .where(and(eq(files.id, fileId), eq(files.tenantId, tenantId))).limit(1);
  return !!file;
}

app.post(
  '/',
  zValidator('json', createMaterialSchema),
  async (c) => {
    const coach = c.get('coach')!;
    const data = c.req.valid('json');
    if (!await validMaterialFile(coach.tenantId, data.file_id)) return c.json({ success: false, error: '找不到檔案' }, 404);

    // Create material
    const [material] = await db.transaction(async tx => tx
      .insert(teachingMaterials)
      .values({
        ...toInsertValues(data),
        isPublic: false,
        createdBy: coach.id,
        tenantId: coach.tenantId,
      })
      .returning(TEACHING_MATERIAL_CREATE_RETURNING));

    return c.json({
      success: true,
      message: '教學資源已建立',
      data: {
        id: material.id,
        type: material.type,
        name: material.name,
      },
    }, 201);
  }
);

// -----------------------------------------------------------------------------
// PATCH /api/coach/teaching-materials/:id - Update Teaching Material
// -----------------------------------------------------------------------------

app.patch(
  '/:id',
  zValidator('json', updateMaterialSchema),
  async (c) => {
    const coach = c.get('coach')!;
    const { id } = c.req.param();
    const data = c.req.valid('json');
    if (!await validMaterialFile(coach.tenantId, data.file_id)) return c.json({ success: false, error: '找不到檔案' }, 404);

    // Atomic update with tenant check
    const [updatedMaterial] = await db.transaction(async tx => tx
      .update(teachingMaterials)
      .set(toUpdateValues(data))
      .where(
        and(
          eq(teachingMaterials.id, id),
          eq(teachingMaterials.tenantId, coach.tenantId),
          eq(teachingMaterials.createdBy, coach.id),
          eq(teachingMaterials.isPublic, false)
        )
      )
      .returning(TEACHING_MATERIAL_ID_RETURNING));

    if (!updatedMaterial) {
      return c.json({
        success: false,
        error: '找不到教學資源',
        code: 'NOT_FOUND',
      }, 404);
    }

    return c.json({
      success: true,
      message: '教學資源已更新',
    });
  }
);

// -----------------------------------------------------------------------------
// DELETE /api/coach/teaching-materials/:id - Soft Delete Teaching Material
// -----------------------------------------------------------------------------

app.delete('/:id', async (c) => {
  const coach = c.get('coach')!;
  const { id } = c.req.param();

  // Atomic soft delete with tenant check
  const [deletedMaterial] = await db.transaction(async tx => tx
    .update(teachingMaterials)
    .set({
      isActive: false,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(teachingMaterials.id, id),
        eq(teachingMaterials.tenantId, coach.tenantId),
        eq(teachingMaterials.createdBy, coach.id),
        eq(teachingMaterials.isPublic, false),
        eq(teachingMaterials.isActive, true)
      )
    )
    .returning(TEACHING_MATERIAL_ID_RETURNING));

  if (!deletedMaterial) {
    return c.json({
      success: false,
      error: '找不到教學資源',
      code: 'NOT_FOUND',
    }, 404);
  }

  return c.json({
    success: true,
    message: '教學資源已刪除',
  });
});

export default app;
