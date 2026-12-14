# R11 payroll incentives audit: commit 1f12b9b (PR #222), scope df7e8bb

Verdict: BLOCK (F1 is a wrong amount paid to staff on first use, introduced by this change; F2 and F3 are money leaks / double payment; rest are S3).
Rates used: coach 300, senior 500, group 600, commission 2.5% unless stated. Month = 2026-12 (today 2026-12-13). All figures REPRODUCED on a live API (seeded DB, direct HTTP), unless labelled CODE-READ.

## Findings

F1 (S1, REPRODUCED) First payslip of an employee with no earlier salary record replays ALL payment history. hr-payroll.ts:419-433 uses `'-infinity'` as the lower bound when `prior` is empty.
 Input: seller F (front desk). May income 5000 (+125), 2026-06-20 refund 2000 (-50), Oct 4000, Nov 3000, Dec 3000 (instalments of another contract). Decision 71: a refund reduces the commission of the refund month (June), which no payroll in the window covers.
 Expected Oct commission 100.00; actual Oct 50.00 (June refund clawed from the first generated month). Dec generated first showed 75.00 (debt absorbed by unrecorded Oct/Nov), then Oct/Nov/Dec generated later gave 50/75/75: result depends on generation order.
 Impact at go-live: every seller who has ever had a refund is underpaid in the first month; the debt is repriced at the current rate (refund 2000 at 2.55% clawed 51.00, not 50.00).
 (Test at tests/payroll-incentives.test.ts:60 asserts the previous-month case only; the unbounded replay is not tested.)

F2 (S2, REPRODUCED) Seller reassignment pays the same money twice. Manager PATCH /api/contracts/:id salesPersonId F->C (audit row kept). F's APPROVED Nov payslip keeps 100.00 (includes 75.00 from K1's 3000), C's PENDING Nov gets +75.00 from the same payment. Same for any approved/paid month. Past payments also move wholesale to the new seller. Front desk cannot PATCH (403), other-branch or resigned seller refused (400): good.

F3 (S2, REPRODUCED) Refund or payment dated in a month whose payslip is already APPROVED is silently dropped. L Oct APPROVED (carry 150.00); refund 1000 dated 10-25 entered afterwards: Nov carry stays 125.00 (expected 150.00 if it should reach the next open month), Oct regenerate returns skipped=1. Reason: next month's replay starts after the prior record's month (hr-payroll.ts:432). Decision wording ("不回頭修改") does not say dropped vs carried; the code drops, and late income is dropped the same way. No warning to the manager.

F4 (S3, REPRODUCED) Rate set back to 0 leaves earlier auto-filled amounts. C Dec: bonus 600.00/commission 125.00 computed, rates -> 0, regenerate: values stay (calculated_* become NULL). Decision: "未設定時不自動帶入". Manual amounts are protected as intended.

F5 (S3, REPRODUCED) Resigned seller: generate returns generated 0, recalculated 0, skipped 0 (employee filtered by status ACTIVE). Pending record keeps old commission; a 4000 payment afterwards (+100) is never paid; any carry is orphaned. No error to the manager.

F6 (S3, REPRODUCED) Bonus title is read at generation time: L changed COACH->SRCOACH mid-December, regenerate pays the whole month at 500: 4x500+600 = 2600.00 instead of 1800.00 (lessons were done as COACH). Other titles (CMGR/AMGR/MGR) teaching PT get 0 PT bonus, but group bonus applies to any instructor (CODE-READ for the title rule, hr-payroll.ts:412,460).

F7 (S4, REPRODUCED) Rounding is per month on the net sum, not per payment: 2 x 1001 at 2.55% = 51.05 (per payment would be 51.06). Consistent, 1 cent.

F8 (S4, REPRODUCED) A manual value equal to the stored calculation is later overwritten by a recalculation (edit detection is `bonus = calculated_bonus`, hr-payroll.ts:493); manual edit of a different value is frozen, and a later lesson correction only changes the shown calculated_bonus (manual 1700 kept, calculated 1200).

## What worked (REPRODUCED)
1. Settings: GET shows payrollSettings only to manager/admin (front desk: absent). Front desk PATCH 403. Rejected: -1, 1000001, "abc", 10.5, null, 999999.9, percent 101/-1/"5"/2.555/1e-7, unknown key. Accepted 0.07, 2.55, 33.33. Partial patch merges. Defaults 0. With 0: hand-entered commission 100 / bonus 200 survived two regenerations and a rate on/off cycle. Rates are tenant-wide: the Taichung manager changed them (Question 1).
2. Class bonus: Dec L with 2 completed, 1 no-show charged, 1 no-show not charged, 1 cancelled (charged flag true, still excluded), 2 booked: 4 lessons incl. 12-01 00:30; Nov 30 23:30 lesson counted in Nov (1). Dec 4x300+600 = 1800 (matches), Nov 300+10x600 = 6300 (10 completed group sessions incl. zero-attendee ones; cancelled/scheduled excluded). Correction COMPLETED->NO_SHOW uncharged then regenerate: 1500 (correct). QR+manual: one pt_sessions row per lesson, second scan returns alreadyAttended (CODE-READ personal-training.ts:156,203). Coach branch is not filtered (CODE-READ). Group session goes to the instructor_id at generation time (CODE-READ).
3. Commission: base = COMPLETED payments in Taipei month (23:30 on 11-30 -> Nov, 00:30 on 12-01 -> Dec); instalments split by month; voided (audit revert) 125.00 -> 75.00; PENDING/FAILED/REFUNDED rows ignored; contract without seller pays nobody (31 seeded contracts, none changed any payslip).
4. Claw-back: C refund 6000 in Oct on an 8000 Sept payment: Oct 0/carry 150, Nov (income 1000) 0/carry 125, Dec (income 2000) 0/carry 75. Skipping Nov generation still gives Dec carry 75. Rate 2.5->10->2.5 on Dec: carry stored in money (Dec 75.00 at 10%, 0 at 2.5%). Rate 0: carry preserved (150). Commission never negative; net not pushed below base by commission. Class bonus not clawed back. Partial-then-full refund and orphan carry on resignation: CODE-READ only.
5. Lifecycle: generate twice no doubling; PENDING recalc keeps manual; APPROVED record not rewritten by correction/regenerate (skipped=1), PATCH on approved 400; 2 days personal leave (-2000) with commission 50 -> net 28050.00 (30000+50-2000); 6 parallel generates -> 1 insert, 5 recalcs, 1 row.
6. Visibility: manager generate for GM / other-branch employee -> 400/404 "無效的員工"; list, detail, export, approve, patch of their slips -> not found / absent; front desk 403 on list and generate; coach token rejected; manager audit log shows no salary_records or tenants rows (admin sees 22 and 4).
7. Migration 0038: from c84eed4 init.sql, 3 rows (PAID/APPROVED/PENDING, commission 500, bonus 500): apply twice, 2nd is NOTICE skip; new rows get calculated_bonus NULL, calculated_commission NULL, commission_carry 0.00; hash of old columns identical before/after. init.sql and schema.ts agree (numeric(12,2), NULL, NULL, numeric(12,2) NOT NULL DEFAULT 0). Runbook line and CI check added.
8. Tests (empty DB, no seed): payroll-incentives.test.ts 1/1 pass (one `it`). No other file named payroll/salary; the 9 files touching payroll (audit, export, hr-*, permission, role): 9 files, 208 tests pass. Mutations, one at a time, all caught (1 failing test each): removed `setWhere PENDING`; removed `- debt`; removed `count_deducted`; manual-keep guard; `p.status='COMPLETED'` filter; Taipei tz -> UTC. Not caught by any test: unbounded history replay (F1), seller change (F2), dropped late refund (F3), rates-to-0 stale values (F4).

## Questions
1. Rates are per tenant: may a manager of any branch change them for all branches (decision 71 says "店長可調")?
2. Is clawing back pre-launch refunds intended (F1)? If the previous month is the only intended carry, bound the replay.
3. Should a late refund or payment in an approved month go to the next open month (F3) or be reported to the manager?
4. Should zero-attendee completed group sessions pay the per-session bonus? Code pays.
5. Which title rate applies when the title changes mid-month (F6)?

## Not checked
Frontend pages and e2e; vice_manager token; payslip export contents of calculated fields; manager as seller approving their own commission (decision 42 allows); concurrent regenerate against concurrent refund; payments by REFUND-then-void; COUNT_BASED contract cancel flow generating the refund row (only the same REFUND type tested through /payments); group session instructor change; cron-driven completion.

Stopped: server wrapper and node children killed (verified no process left on 8391); databases gym_r11_payroll and gym_r11_payroll_t dropped (0 left).
