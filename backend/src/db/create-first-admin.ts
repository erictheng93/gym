import 'dotenv/config';
import { createFirstAdmin } from './first-admin.js';

const { TENANT_NAME, TENANT_SLUG, ADMIN_EMAIL, PLATFORM_EMAIL } = process.env;
try {
  const r = await createFirstAdmin({ tenantName: TENANT_NAME ?? '', tenantSlug: TENANT_SLUG ?? '', adminEmail: ADMIN_EMAIL ?? '', platformEmail: PLATFORM_EMAIL ?? '' });
  // Shown once and stored nowhere: change both after the first sign-in.
  console.log(`Created gym "${r.tenantName}" (${r.tenantSlug})\n  Gym admin:         ${r.adminEmail}  password: ${r.passwords.admin}\n  Platform operator: ${r.platformEmail}  password: ${r.passwords.platform}\nThese passwords are not shown again. Change them after signing in.`);
  process.exit(0);
} catch (error) {
  const issues = (error as { issues?: { path: PropertyKey[]; message: string }[] }).issues;
  console.error('create-first-admin failed:', issues ? issues.map(i => [i.path.join('.'), i.message].filter(Boolean).join(': ')).join('; ')
    : error instanceof Error ? error.message : error);
  console.error('Set TENANT_NAME, TENANT_SLUG (lowercase letters, digits, hyphens), ADMIN_EMAIL and PLATFORM_EMAIL.');
  process.exit(1);
}
