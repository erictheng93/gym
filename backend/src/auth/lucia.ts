import { and, eq, gt } from 'drizzle-orm';
import { securitySettings } from '../services/login-policy.js';
import { readSystemSettings } from '../services/system-settings.js';
import { Lucia, TimeSpan } from 'lucia';
import { DrizzlePostgreSQLAdapter } from '@lucia-auth/adapter-drizzle';
import { db, users, sessions, tenants } from '../db/index.js';
import type { USER_ROLE } from '../db/schema.js';

const adapter = new DrizzlePostgreSQLAdapter(db, sessions, users);

const staffAuth = (minutes: number) => new Lucia(adapter, {
  sessionExpiresIn: new TimeSpan(minutes, 'm'),
  sessionCookie: {
    name: 'gym_session',
    expires: false,
    attributes: {
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
    },
  },
  getUserAttributes: (attributes) => ({
    email: attributes.email,
    role: attributes.role,
    employeeId: attributes.employeeId,
    tenantId: attributes.tenantId,
    isActive: attributes.isActive,
  }),
});

export const lucia = staffAuth(readSystemSettings(null).securitySettings.sessionTimeout);

export async function createStaffSession(user: { id: string; tenantId: string | null }) {
  const settings = await securitySettings(user.tenantId);
  return staffAuth(settings.sessionTimeout).createSession(user.id, {});
}

export async function validateStaffSession(id: string) {
  const [record] = await db.select({ settings: tenants.settings, expiresAt: sessions.expiresAt }).from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId)).leftJoin(tenants, eq(tenants.id, users.tenantId))
    .where(eq(sessions.id, id)).limit(1);
  if (!record) return { user: null, session: null };
  const { sessionTimeout } = readSystemSettings(record.settings).securitySettings;
  const latestExpiry = new Date(Date.now() + sessionTimeout * 60_000);
  if (record.expiresAt > latestExpiry) {
    await db.update(sessions).set({ expiresAt: latestExpiry }).where(and(eq(sessions.id, id), gt(sessions.expiresAt, latestExpiry)));
  }
  return staffAuth(sessionTimeout).validateSession(id);
}

declare module 'lucia' {
  interface Register {
    Lucia: typeof lucia;
    DatabaseUserAttributes: DatabaseUserAttributes;
  }
}

interface DatabaseUserAttributes {
  email: string;
  role: typeof USER_ROLE[number];
  employeeId: string | null;
  tenantId: string | null;
  isActive: boolean;
}

export type Auth = typeof lucia;
