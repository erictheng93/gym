import { z } from 'zod';

export const preferencesSchema = z.object({
  channels: z.object({
    push: z.boolean().optional(),
    email: z.boolean().optional(),
    line: z.boolean().optional(),
    sms: z.boolean().optional(),
  }).optional(),
  types: z.object({
    booking_confirmation: z.boolean().optional(),
    booking_reminder: z.boolean().optional(),
    contract_expiry: z.boolean().optional(),
    class_cancelled: z.boolean().optional(),
    payment_confirmation: z.boolean().optional(),
    promotions: z.boolean().optional(),
    system: z.boolean().optional(),
  }).optional(),
  quietHours: z.object({
    enabled: z.boolean().optional(),
    start: z.string().regex(/^\d{2}:\d{2}$/, '時間格式: HH:mm').optional(),
    end: z.string().regex(/^\d{2}:\d{2}$/, '時間格式: HH:mm').optional(),
  }).optional(),
  smsFallback: z.boolean().optional(),
});

export interface NotificationPreferences {
  channels: {
    push: boolean;
    email: boolean;
    line: boolean;
    sms: boolean;
  };
  types: {
    booking_confirmation: boolean;
    booking_reminder: boolean;
    contract_expiry: boolean;
    class_cancelled: boolean;
    payment_confirmation: boolean;
    promotions: boolean;
    system: boolean;
  };
  quietHours: {
    enabled: boolean;
    start: string; // HH:mm
    end: string;   // HH:mm
  };
  /** Fall back to SMS when the other channels fail (member-app 簡訊備援). */
  smsFallback: boolean;
}

// Default preferences stored as member metadata
export const DEFAULT_PREFERENCES: NotificationPreferences = {
  channels: {
    push: true,
    email: true,
    line: true,
    sms: false,
  },
  types: {
    booking_confirmation: true,
    booking_reminder: true,
    contract_expiry: true,
    class_cancelled: true,
    payment_confirmation: true,
    promotions: false,
    system: true,
  },
  quietHours: {
    enabled: false,
    start: '22:00',
    end: '08:00',
  },
  smsFallback: false,
};

/** Fills the gaps of a stored members.notification_preferences value with the defaults. */
export function memberPreferences(stored: unknown): NotificationPreferences {
  const prefs = stored as NotificationPreferences | null | undefined;
  return {
    channels: { ...DEFAULT_PREFERENCES.channels, ...prefs?.channels },
    types: { ...DEFAULT_PREFERENCES.types, ...prefs?.types },
    quietHours: { ...DEFAULT_PREFERENCES.quietHours, ...prefs?.quietHours },
    smsFallback: prefs?.smsFallback ?? DEFAULT_PREFERENCES.smsFallback,
  };
}

export function inQuietHours(prefs: NotificationPreferences, now: Date) {
  const time = now.toLocaleTimeString('en-GB', { timeZone: 'Asia/Taipei', hour: '2-digit', minute: '2-digit' });
  const { enabled, start, end } = prefs.quietHours;
  return enabled && (start < end ? start <= time && time < end : start > end && (time >= start || time < end));
}
