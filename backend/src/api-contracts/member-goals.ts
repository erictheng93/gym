import { z } from 'zod';

const measurementSchema = z.object({
  value: z.number(),
  unit: z.string().optional(),
});

const targetValueSchema = measurementSchema.extend({
  value: z.number().optional(),
  description: z.string().trim().min(1).max(1000).optional(),
}).refine(target => target.value !== undefined || target.description !== undefined, {
  message: '請填寫目標數值或描述',
});

export const createGoalSchema = z.object({
  goalType: z.enum(['WEIGHT_LOSS', 'MUSCLE_GAIN', 'BODY_SHAPE', 'HEALTH', 'OTHER']),
  targetValue: targetValueSchema,
  currentValue: measurementSchema.optional(),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, '日期格式: YYYY-MM-DD'),
  targetDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  notes: z.string().max(1000).optional(),
});

export const updateGoalSchema = z.object({
  targetValue: targetValueSchema.optional(),
  currentValue: measurementSchema.optional(),
  targetDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  status: z.enum(['IN_PROGRESS', 'ACHIEVED', 'ABANDONED']).optional(),
  notes: z.string().max(1000).optional(),
});
