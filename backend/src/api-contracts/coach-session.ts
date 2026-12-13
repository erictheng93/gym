import { z } from 'zod';

// Fields consumed by the coach's class, schedule and roster views.
export const coachSessionSchema = z.object({
  id: z.uuid(),
  class_name: z.string(),
  scheduled_at: z.iso.datetime({ local: true }),
  duration_minutes: z.number(),
  status: z.string().nullable(),
  bookings: z.array(z.object({
    member_id: z.uuid(),
    member_name: z.string(),
    member_code: z.string(),
    booking_status: z.string().nullable(),
    attendance_method: z.enum(['QR', 'MANUAL']).nullish(),
  })),
});

export const coachSessionDetailSchema = coachSessionSchema.extend({
  bookings: z.array(coachSessionSchema.shape.bookings.element.extend({ id: z.uuid() })),
});
