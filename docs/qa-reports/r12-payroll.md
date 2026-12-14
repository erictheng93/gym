# R12 payroll incentives audit: commit 2786f5a (PR #222 head), scope 59f10f9 + migration 0039

Verdict: BLOCK. Three paths still give a wrong commission amount (N1, N2, N3). Everything r11 reported as F1-F7 is fixed. F8 is not.
Rates used: coach 300, senior 500, group 600, commission 2.5% unless stated. Live API on a seeded DB, payments inserted through SQL (the DB trigger attributes them) or the desk API. Today 2026-12-13. Payroll window is current month + 2 previous only, so only Oct/Nov/Dec can be generated.

## r11 findings re-tested
- F1 FIXED. Start date stored in tenant settings payrollSettings.commissionStartDate. r11 numbers with start 2026-10-01 (May 5000, June refund 2000, Oct 4000, Nov 3000, Dec 3000): Oct 100.00, Nov 75.00, Dec 75.00. Dec generated first, then Oct/Nov/Dec: identical amounts. Rate 2.5 -> 10 afterwards: recorded months keep 2.5 (percent stored on slip). Default start: first non-zero set gives 2026-12-01; zeroed, set again: date kept; manual edit and explicit null: null ignored (cannot clear).
- F2 FIXED. Seller A->B via PATCH after A's Nov slip approved (75.00): A keeps 75.00 for Nov and Dec, B gets 0.00 for those payments; payment made after the change goes to B. Body fields commissionEmployeeId/commissionPeriod on POST /payments (admin, manager) are stripped and the trigger sets them (value always equals the contract's seller). Webhook path (PENDING -> COMPLETED, simulated by SQL UPDATE) gets attribution and period of completion month. Only INSERT/UPDATE status paths exist in code (desk, cancel refund, transfer fee, webhook); activation and renewal create no payment.
- F3 mostly FIXED. Oct PAID, Nov APPROVED, Dec PENDING (75): late Oct +2000 and Nov refund -1000 get commission_period 2026-12; Dec = 100.00 (75+50-25), regenerate twice still 100.00; after Dec approved a third late Oct payment is stored with period 2027-01 (not lost; Jan generation CODE-READ only). See N1 for the remaining hole.
- F4 FIXED. Rates -> 0: auto bonus 1600 cleared to 0.00, manual commission 90 kept (net 30090.00); rates back: manual 90 kept, calculated 75.
- F5 FIXED/ok. Resigned seller: Nov slip generated with base 0.00, commission 50.00 (75-25), net 50.00; Dec 100.00 net 100.00; approve works; patch of approved 400. Resigned with no payments: no slip. Base pay cannot be paid through this slip (base always 0 for RESIGNED, even for a month the person worked: Question 4).
- F6 FIXED. Coach CC: 4 lessons (12-02, 12-03, 12-09, 12-10), promotion to SRCOACH effective 12-08 through POST /payroll/promotions: 2x300+2x500 = 1600.00 (before the promotion the same lessons gave 1200). Direct PATCH /employees title change today: earlier lessons stay at 1200 (audit-log fallback works). No history: current title.
- F7 FIXED. 2 x 1001 at 2.55%: 51.06 (per payment).
- F8 NOT FIXED (S4, REPRODUCED). Manager sets commission 75 (equal to calculated 75), a further payment 1000 is entered, regenerate: commission becomes 100.00. Manual value equal to calculation is overwritten.

## New findings
N1 (S2, money, REPRODUCED) Payment entered while the month's slip is PENDING, then slip approved without regenerate, is lost for good. Seller L2: Oct slip PENDING 100.00; payment 2000 dated 10-20 entered afterwards (commission_period 2026-10); approve; generate Nov and Dec: Oct stays 100.00, Nov 75, Dec 75; the +50.00 is never paid. Cause: capture trigger only bumps the period past slips already APPROVED/PAID at insert time (audit-triggers.sql:86); next month replays only periods after the last record (hr-payroll.ts, `commission_period > prior`). Decision 81 says "不可遺失". Approve does not recalculate.
N2 (S2, money, REPRODUCED) Refund is attributed to the contract's seller at refund time, not to the person who got the commission for the original payment. A sold 3000 (Nov, A kept 75.00), contract reassigned to B, refund 1500 on 12-11: B's Dec slip = commission 0.00 with carry 12.50 (B income 1000 -> 25.00 minus 37.50); A keeps 75.00. Refund rows carry no link to the original payment. Decision 81 wording does not settle it (Question 1).
N3 (S2, money, REPRODUCED) Refund after the start date of a payment made before it is clawed back. Start 2026-10-01; payment 5000 on 09-10 (never commissioned); refund 2000 on 11-20: Nov commission 25.00 instead of 75.00. Decision 80 says refunds before start are not counted; this case is not stated (Question 2).
N4 (S3, REPRODUCED at SQL level) New capture_commission trigger takes `FOR SHARE` on the contract (audit-triggers.sql:83). Two gateway webhooks completing two PENDING payments of one contract run `UPDATE payments` then `recalculateContractPayment` (`FOR UPDATE` on contract): psql two sessions give "deadlock detected" for one of them; same test with the trigger disabled: both commit. Gateway retries, so rare/self-healing, but it is new. payments.ts has a comment about exactly this lock order.
N5 (S3, REPRODUCED) Voiding a completed payment after its month is approved claws nothing back (Oct 4000 voided after Oct approved at 100.00: Dec unchanged, Oct stays 100.00). Refunds carry, voids do not (Question 3).
N6 (S3, REPRODUCED) Start date accepts any date: 2099-01-01 accepted (commission silently zero for everyone). Moving it earlier (2026-05-01) recomputes PENDING Oct from 100.00 to 50.00 (replays May income and June refund into the first slip); approved slips untouched. Moving later: Oct goes to 0.00.
N7 (S4, REPRODUCED) A PENDING slip never takes a new rate: stored percent wins (rate 2.5 -> 10, regenerate Dec: stays 2.5). Matches decision 80 literally; manager has no way to reprice a pending slip except deleting it (no delete route seen).
N8 (S4, CODE-READ + audit list) Manager's audit log shows payments rows with commission_employee_id and commission_period (period 2027-01 reveals that the seller's Oct-Dec slips are approved/paid). No amounts. salary_records operations: manager sees 0, admin sees 46 (decision 77 holds); new column commission_percent lives in that table so it stays hidden.

## Migration 0039 (DB built from origin/main init.sql, plus seeded subset, second tenant)
16 payments: rows -> attributed to:
- never changed seller: seller. Changed later WITH audit row (old_values.sales_person_id): the seller before the change (C2: payments 5000 and 2000 -> SA, current seller SB). Two changes (SA->SB->F1): Oct payment SA, Nov payment SB, Dec payment F1. Seller null at payment then set later: null. Null seller never changed: null. Other tenant: its own seller. PENDING/FAILED/VOIDED rows: both columns stay NULL. Period = Taipei month of payment_date.
- Seller changed WITHOUT audit row (C4): attributed to the CURRENT seller, i.e. the wrong person if the change happened after the payment. Cannot be detected from data; runbook comment says it falls back (fine, but say so in release notes).
- Not a risk: other tenant's audit rows (resource_id is a uuid unique to the contract), UUID cast (value comes from uuid column), deleted contract (FK prevents). Legacy audit rows with camelCase keys: CODE-READ only, not tested.
- Second run: ALTER NOTICE skips, UPDATE 0, CREATE INDEX skip; row hash identical.
- 200,016 payments + 10,005 audit rows: no audit trigger on payments: UPDATE 200,013 rows 3.3 s, index 0.1 s. With audit trigger on payments (as in production): 14.4 s and +200,013 audit_logs rows (audit_logs 119 MB), actor direct_db. Runbook does not mention the audit rows. ALTER briefly takes ACCESS EXCLUSIVE, CREATE INDEX blocks writes ~0.1 s at this size; runbook already says stop writes.
- Runbook entry present (docs/deployment-runbook.md after 0038). CI: ci.yml drops the new columns before replay and selects them afterwards; init.sql and schema.ts agree (columns, index). Not run by me (CODE-READ).

## Regression
Zero rates: manual 100/200 survive two regenerates (net 30300). Boundaries: 09-30 23:30 excluded (start 10-01), 10-01 00:30 Oct, 10-31 23:30 Oct (2000+4000 -> 150.00), 11-01 00:30 Nov (200.00). PENDING/FAILED/VOIDED ignored; PENDING completed 12-12 -> Dec 2.50. Approved/paid never rewritten (skipped=1). 6 parallel generates: 1 insert, 5 recalcs, 1 row. Unpaid leave 2 days: 30000+50-2000 = 28050.00. Manager Taipei generate for Taichung employee: 404/400 "無效的員工"; front desk 403 on generate and list; GM/admin slips absent from manager list.

## Tests (empty DB, no seed, now dropped)
payroll-incentives.test.ts: 4/4. Ten files referencing payroll (audit-events, audit-logs-api, export, hr-attendance-shifts, hr-perf-coupon-gaps, hr-tenant-scope, payroll-incentives, permission-escalation, role-permissions, war-room): 276/276. Extra payment/audit/contract files (audit-triggers, payments-real-db, payment-webhook-routes, payment-routes, contracts-lifecycle-real-db, contracts-transfer-renew-signature-real-db): 221/221.
Mutations (one at a time, restored): start-date filter removed: 2 tests fail; same everywhere incl. resigned clause: 2 fail; attribution by current contract seller instead of commission_employee_id: 2 fail; late-entry carry loop removed from trigger: 1 fail; lesson-date title lookup replaced by current title: 1 fail; approved/paid no-rewrite (`setWhere` PENDING) removed: 0 fail (4/4 pass, NOT caught). Not tested by any test: N1-N5, stale approve, F8.

## Questions
1. Should a refund claw back from the seller who got the original payment's commission (needs a link from refund to payment), or the seller at refund time?
2. Refund after start date of a pre-start payment: claw back or ignore?
3. Should a voided payment in an approved month be clawed back like a refund?
4. Resigned employee's slip: base is always 0, also for the last worked month. Intended?
5. Should approve recalculate (or refuse) when payments changed after generation?

## Not checked
Frontend, e2e, real webhooks (SQL simulation only), cancel/transfer-fee routes end to end (trigger shared), legacy audit row formats, Jan 2027 generation of carried rows, vice_manager token, concurrent refund vs generate, group session instructor change, class bonus branch filter.

Stopped: server wrapper and node child killed (port 8401 down); databases gym_r12_payroll and gym_r12_payroll_t dropped (0 left). Nothing written in the repo.
