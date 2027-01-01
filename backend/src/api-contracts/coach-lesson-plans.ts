import { z } from 'zod';

const exerciseSchema = z.object({
  id: z.string().optional(),
  name: z.string(),
  sets: z.number().optional(),
  reps: z.string().optional(), // Can be "10-12" format
  weight: z.string().optional(),
  duration: z.string().optional(),
  rest: z.string().optional(),
  rest_seconds: z.union([z.number().nonnegative(), z.string()]).optional(),
  notes: z.string().optional(),
  material_id: z.string().optional(),
});

const planFieldsSchema = z.object({
  title: z.string().trim().min(1, '請輸入標題'),
  objectives: z.array(z.string()),
  warmup_exercises: z.array(exerciseSchema),
  main_exercises: z.array(exerciseSchema),
  cooldown_exercises: z.array(exerciseSchema),
  notes: z.string().optional(),
  is_template: z.boolean(),
  template_category: z.string().optional(),
  difficulty: z.string().optional(),
  duration_minutes: z.number().optional(),
  session_id: z.string().uuid().optional(),
});

export const createPlanSchema = planFieldsSchema.extend({
  objectives: planFieldsSchema.shape.objectives.optional().default([]),
  warmup_exercises: planFieldsSchema.shape.warmup_exercises.optional().default([]),
  main_exercises: planFieldsSchema.shape.main_exercises.optional().default([]),
  cooldown_exercises: planFieldsSchema.shape.cooldown_exercises.optional().default([]),
  is_template: planFieldsSchema.shape.is_template.optional().default(false),
});

// No defaults: a PATCH must only touch the fields it sends
// null clears a field
export const updatePlanSchema = planFieldsSchema.extend({
  notes: planFieldsSchema.shape.notes.nullable(),
  template_category: planFieldsSchema.shape.template_category.nullable(),
  difficulty: planFieldsSchema.shape.difficulty.nullable(),
}).partial();
