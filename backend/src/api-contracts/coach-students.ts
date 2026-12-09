import { z } from 'zod';

export const studentRoleSchema = z.object({ role: z.enum(['PRIMARY', 'SECONDARY']) });
export const studentNoteTypeSchema = z.enum(['PROGRESS', 'INJURY', 'PREFERENCE', 'GOAL', 'OTHER']);

export const createNoteSchema = z.object({
  note_type: studentNoteTypeSchema,
  content: z.string().trim().min(1, '請輸入內容'),
  is_private: z.boolean().optional().default(false),
});

export const updateNoteSchema = z.object({
  note_type: studentNoteTypeSchema.optional(),
  content: z.string().trim().min(1, '請輸入內容').optional(),
  is_private: z.boolean().optional(),
});
