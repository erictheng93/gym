import { randomBytes } from 'node:crypto';
import { hash } from '@node-rs/argon2';
import { z } from 'zod';
import { runAsSystem } from '../services/audit-context.js';
import { branches, db, tenants, users } from './index.js';

const input = z.object({
  tenantName: z.string().trim().min(1).max(255),
  tenantSlug: z.string().trim().min(2).max(100).regex(/^[a-z0-9]+(-[a-z0-9]+)*$/),
  adminEmail: z.string().trim().toLowerCase().email().max(255),
  platformEmail: z.string().trim().toLowerCase().email().max(255),
}).refine(v => v.adminEmail !== v.platformEmail, 'ADMIN_EMAIL and PLATFORM_EMAIL must differ');

/**
 * The only way to create accounts on an empty production database: the platform operator,
 * one gym with its headquarter branch, and that gym's admin. Refuses once any account exists,
 * so it cannot be used later to add a privileged login.
 */
export async function createFirstAdmin(raw: z.input<typeof input>) {
  const v = input.parse(raw);
  const passwords = { admin: randomBytes(18).toString('base64url'), platform: randomBytes(18).toString('base64url') };
  const options = { memoryCost: 19456, timeCost: 2, outputLen: 32, parallelism: 1 };
  const [adminHash, platformHash] = await Promise.all([hash(passwords.admin, options), hash(passwords.platform, options)]);
  await runAsSystem('bootstrap:first-admin', () => db.transaction(async tx => {
    // Serialize concurrent runs so the emptiness check holds.
    await tx.execute('lock table users in share row exclusive mode');
    if ((await tx.select({ id: users.id }).from(users).limit(1)).length) throw new Error('Accounts already exist; refusing to create more');
    const [tenant] = await tx.insert(tenants).values({
      name: v.tenantName, slug: v.tenantSlug, email: v.adminEmail, tenantStatus: 'active',
      settings: { timezone: 'Asia/Taipei', currency: 'TWD', language: 'zh-TW' },
    }).returning({ id: tenants.id });
    await tx.insert(branches).values({ name: `${v.tenantName} 總店`, code: 'HQ', type: 'HEADQUARTER', tenantId: tenant!.id });
    await tx.insert(users).values([
      { email: v.adminEmail, passwordHash: adminHash, role: 'admin', tenantId: tenant!.id, isActive: true },
      { email: v.platformEmail, passwordHash: platformHash, role: 'super_admin', tenantId: null, isActive: true },
    ]);
  }));
  return { ...v, passwords };
}
