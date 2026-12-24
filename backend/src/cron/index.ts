import { errorForLog } from '../utils/error-log.js';
import { runAsSystem } from '../services/audit-context.js';
import postgres from 'postgres';
import { connectionString } from '../db/index.js';
import { purgeExpiredIdempotencyRequests } from '../services/idempotency.js';
import cron from 'node-cron';
import { runBillingTasks } from './billing.js';
import { runAnalyticsTasks } from './analytics.js';
import { runContractExpiryCheck } from './contract-expiry.js';
import { closeOverduePtSessions } from './pt-attendance.js';
import { closeOverdueClasses } from './class-attendance.js';
import { runMemberReminders } from './reminders.js';
import { runRFMSegmentation } from './rfm.js';
import { runPromotionApply } from './promotions.js';

// Leader connections stay independent of the pool used for the job itself.
const leaders = postgres(connectionString, { max: 5, idle_timeout: 30 });

export async function runAsLeader(name: string, run: () => Promise<unknown>, slot: string) {
  await leaders.begin(async tx => {
    // This transaction sits idle while the job runs on the pool; the server's 30 s limit would drop the lock mid-job.
    await tx.unsafe('set local idle_in_transaction_session_timeout = 0');
    const [lock] = await tx.unsafe('select pg_try_advisory_xact_lock(hashtextextended($1, 0)) as acquired', ['gym.cron.' + name]);
    if (!lock.acquired) {
      console.info(`[Cron] ${name} skipped at ${slot}: already running`);
      return;
    }
    const claimed = await tx.unsafe(`
      INSERT INTO cron_job_slots (name, last_slot) VALUES ($1, $2)
      ON CONFLICT (name) DO UPDATE SET last_slot = excluded.last_slot
      WHERE cron_job_slots.last_slot < excluded.last_slot
      RETURNING name
    `, [name, slot]);
    if (!claimed.length) {
      console.info(`[Cron] ${name} skipped at ${slot}: slot already processed`);
      return;
    }
    await runAsSystem(`cron:${name}`, run);
  });
}

export function initCronJobs() {
  const schedule = (name: string, expression: string, run: () => Promise<unknown>) =>
    cron.schedule(expression, ({ dateLocalIso }) => runAsLeader(name, run, dateLocalIso.slice(0, 16)).catch(error => {
      console.error(`[Cron] ${name} failed`, errorForLog(error));
    }), { timezone: 'Asia/Taipei' });

  schedule('billing', '0 3 * * *', runBillingTasks);
  schedule('analytics', '0 4 * * *', runAnalyticsTasks);
  schedule('rfm', '0 5 * * 0', runRFMSegmentation);
  schedule('contract-expiry', '0 9 * * *', runContractExpiryCheck);
  schedule('member-reminders', '*/5 * * * *', runMemberReminders);
  schedule('pt-attendance', '*/10 * * * *', closeOverduePtSessions);
  schedule('class-attendance', '* * * * *', closeOverdueClasses);
  schedule('cleanup', '0 * * * *', runHourlyCleanup);
  schedule('promotions', '5 0 * * *', runPromotionApply);

  console.log('[Cron] Scheduled jobs initialized');
  console.log('[Cron] Schedule:');
  console.log('[Cron]   - 00:05 Daily: Apply due promotion records');
  console.log('[Cron]   - 03:00 Daily: Billing tasks');
  console.log('[Cron]   - 04:00 Daily: Analytics snapshot');
  console.log('[Cron]   - 05:00 Sunday: RFM segmentation');
  console.log('[Cron]   - 09:00 Daily: Contract expiry check');
  console.log('[Cron]   - Every hour: Cleanup tasks');
}

/**
 * Hourly cleanup tasks
 * - Remove expired sessions
 * - Clean old OTP tokens
 */
async function runHourlyCleanup() {
  try {
    // Import here to avoid circular dependencies
    const { db, sessions, otpTokens } = await import('../db/index.js');
    const { lt } = await import('drizzle-orm');

    const now = new Date();

    // Delete expired sessions
    await db.transaction(async tx => tx.delete(sessions).where(lt(sessions.expiresAt, now)));

    // Delete expired OTP tokens older than 24 hours
    const oneDayAgo = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    await db.transaction(async tx => tx.delete(otpTokens).where(lt(otpTokens.expiresAt, oneDayAgo)));

    await purgeExpiredIdempotencyRequests();

    console.log('[Cleanup] Hourly cleanup completed');
  } catch (error) {
    console.error('[Cleanup] Error running hourly cleanup:', errorForLog(error));
  }
}
