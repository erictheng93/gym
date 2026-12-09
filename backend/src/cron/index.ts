import postgres from 'postgres';
import { connectionString } from '../db/index.js';
import { purgeExpiredIdempotencyRequests } from '../services/idempotency.js';
import cron from 'node-cron';
import { runBillingTasks } from './billing.js';
import { runAnalyticsTasks } from './analytics.js';
import { runContractExpiryCheck } from './contract-expiry.js';
import { closeOverdueClasses } from './class-attendance.js';
import { runMemberReminders } from './reminders.js';
import { runRFMSegmentation } from './rfm.js';

// Leader connections stay independent of the pool used for the job itself.
const leaders = postgres(connectionString, { max: 5, idle_timeout: 30 });

export async function runAsLeader(name: string, run: () => Promise<unknown>, tick: Date) {
  // node-cron v3 gives us the scheduled Taipei wall clock in the Date's local fields.
  // Normalize those fields so replicas in different host time zones share one minute key.
  const slot = new Date(Date.UTC(tick.getFullYear(), tick.getMonth(), tick.getDate(), tick.getHours(), tick.getMinutes()))
    .toISOString().slice(0, 16);
  await leaders.begin(async tx => {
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
    await run();
  });
}

export function initCronJobs() {
  const schedule = (name: string, expression: string, run: () => Promise<unknown>) =>
    cron.schedule(expression, tick => runAsLeader(name, run, tick instanceof Date ? tick
      : new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Taipei' }))).catch(error => {
      console.error(`[Cron] ${name} failed`, error);
    }), { timezone: 'Asia/Taipei' });

  schedule('billing', '0 3 * * *', runBillingTasks);
  schedule('analytics', '0 4 * * *', runAnalyticsTasks);
  schedule('rfm', '0 5 * * 0', runRFMSegmentation);
  schedule('contract-expiry', '0 9 * * *', runContractExpiryCheck);
  schedule('member-reminders', '*/5 * * * *', runMemberReminders);
  schedule('class-attendance', '* * * * *', closeOverdueClasses);
  schedule('cleanup', '0 * * * *', runHourlyCleanup);

  console.log('[Cron] Scheduled jobs initialized');
  console.log('[Cron] Schedule:');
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
    await db.delete(sessions).where(lt(sessions.expiresAt, now));

    // Delete expired OTP tokens older than 24 hours
    const oneDayAgo = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    await db.delete(otpTokens).where(lt(otpTokens.expiresAt, oneDayAgo));

    await purgeExpiredIdempotencyRequests();

    console.log('[Cleanup] Hourly cleanup completed');
  } catch (error) {
    console.error('[Cleanup] Error running hourly cleanup:', error);
  }
}
