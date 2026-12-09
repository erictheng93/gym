import { z } from 'zod';

export const memberQrResponseSchema = z.object({
  success: z.literal(true),
  data: z.object({
    token: z.string().min(1),
    expiresAt: z.iso.datetime(),
    ttlSeconds: z.number().int().positive(),
  }),
});
