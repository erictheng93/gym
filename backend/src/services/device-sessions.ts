import { eq, lte, sql } from 'drizzle-orm';
import { appSpentRefreshTokens, db, memberRevokedSessions } from '../db/index.js';
import { REFRESH_TOKEN_EXPIRY } from './member-jwt.js';

type App = 'member' | 'coach';

// Member keys predate the coach app. Preserve all existing revocations during upgrade.
const deviceKey = (app: App, sid: string) => app === 'member' ? sid : `coach:${sid}`;

// This read intentionally bypasses the account cache. A logout committed by any replica
// must reject the next protected request, including reads that previously warmed the cache.
export async function isDeviceActive(app: App, sid: string | undefined) {
  if (!sid) return false;
  const [revoked] = await db.select({ id: memberRevokedSessions.id }).from(memberRevokedSessions)
    .where(eq(memberRevokedSessions.id, deviceKey(app, sid))).limit(1);
  return !revoked;
}

// Serialize refresh and logout for one device. A duplicate refresh permanently closes
// the family, including the successor issued by the winner of a simultaneous refresh.
export async function updateDeviceSession(app: App, sid: string, spentJti?: string): Promise<boolean> {
  const id = deviceKey(app, sid);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + REFRESH_TOKEN_EXPIRY * 1000);
  return db.transaction(async tx => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${id}, 0))`);
    if (spentJti) {
      const [revoked] = await tx.select({ id: memberRevokedSessions.id }).from(memberRevokedSessions)
        .where(eq(memberRevokedSessions.id, id)).limit(1);
      if (revoked) return false;
      await tx.delete(appSpentRefreshTokens).where(lte(appSpentRefreshTokens.expiresAt, now));
      const spent = await tx.insert(appSpentRefreshTokens).values({ id: `${app}:${spentJti}`, expiresAt })
        .onConflictDoNothing().returning({ id: appSpentRefreshTokens.id });
      if (spent.length) return true;
    }
    await tx.delete(memberRevokedSessions).where(lte(memberRevokedSessions.expiresAt, now));
    await tx.insert(memberRevokedSessions).values({ id, expiresAt })
      .onConflictDoUpdate({ target: memberRevokedSessions.id, set: { expiresAt } });
    return false;
  });
}
