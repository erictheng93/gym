# R6 ops audit: decisions 42/44/47/48/49/50, payroll, makeup, migrations (snapshot bddfe30)

## Verdict
MERGE-OK: no blocker found in decisions 48, 49, 50, 44, 42/47, the makeup flow or migrations 0011-0024. Three S3 findings and one question are listed below.

Method: own backend on :8262 and database `gym_nexus_r6_ops` (seeded), real HTTP as admin / store manager (Taipei, Taichung) / front desk (new `staff` user on EMP007) / coach token / member token, with SQL checks of the rows. Test rows are tagged `R6OPS`. The backend was stopped (recorded PIDs 71126 and 71128), and both databases (`gym_nexus_r6_ops`, `gym_nexus_r6_mig`) were dropped. Scripts and raw outputs are in `/private/tmp/claude-501/s/467711425742/scratchpad/r6-ops/t/` (`p1a.ts`..`p8.ts`, `out-*.txt`).

## Blockers
None.

## Findings that do not block (all REPRODUCED)

1. **S3. A full refund cancels every future booking of the member, including bookings held under another valid contract.** On main: n.a. (main has no refund-to-cancel linkage).
   - Repro: a member with an ACTIVE TIME_BASED contract and an ACTIVE COUNT_BASED pack books a class (booked under the time contract). `POST /api/payments {paymentType:'REFUND', amount:<full>}` on the pack returns 201. The booking made under the *time* contract becomes CANCELLED. The member can still book again afterwards. Evidence: `out-4.txt`, "Y3".
   - Code: `backend/src/services/booking.ts:169-181` (`cancelRefundBookings` filters by member only). Callers: `backend/src/routes/payments.ts` (REFUND branch) and `backend/src/routes/contracts.ts` (`/:id/cancel`).
   - Question for the owner: should decision 44 cancel only bookings charged to the refunded contract, or all of the member's bookings?

2. **S3. Flipping `includesGroupClasses` to false on a TIME_BASED plan blocks roll-call of already confirmed bookings.**
   - Repro: member C has a TIME_T contract and a CONFIRMED booking. Admin does `PATCH /api/membership-plans/<plan> {includesGroupClasses:false}`. Coach attendance and `POST /api/bookings/:id/attend` both return 400 "此合約未包含團課，請選擇計次合約" (`CHARGE_UNAVAILABLE`). The booking stays CONFIRMED. Restoring the flag makes attendance work again. Evidence: `out-7b.txt`.
   - Code: `backend/src/services/booking.ts:495` and `:543`.
   - The roll-call deadline cron would mark that member NO_SHOW even if they came.
   - Workaround: restore the flag before roll-call. A warning in the plan editor would help.

3. **S3. The seeded and migrated store-manager title (`MGR`) has `plans: read` only, so a store manager cannot create or edit plans.** On main: same.
   - Repro: as `manager.taipei`, `POST /api/membership-plans` and `PATCH /api/membership-plans/:id` both return 403 "權限不足". The cause is `backend/src/middleware/staff-permissions.ts:26` plus `plans:'r'` at `backend/src/db/seed.ts:87`. Migration 0014 does not grant it either.
   - The route itself allows managers (`backend/src/routes/membership-plans.ts:141`, `:175`), and the runbook says "Managers can change this in plan management". Decision 43 lists plans as writable by managers.
   - This also means a manager cannot change the new `includesGroupClasses` flag.
   - Note: system settings do work for the manager (`PATCH /api/tenant/settings` with `system` returned 200).

## Verified working

### Decision 48 (money)
Scenarios (a)-(g) and the coach / admin paths are in `out-1a.txt`, `out-1b.txt`, `out-1c.txt` and `out-7b.txt`.

| Member / contract setup | Result |
|---|---|
| (a) COUNT_BASED, flag true | Books. Attendance costs exactly 1 credit (5→4), with a CLASS_USED log. |
| (b) COUNT_BASED, flag false | Same as (a). The flag is ignored for packs. |
| (c) TIME_BASED, flag true | Books. Never charged (`count_deducted=false`, `deducted_counts=0`). |
| (d) TIME_BASED, flag false | Refused: 400 `NO_VALID_CONTRACT`, for member self-booking and for staff. |
| (e) TIME_BASED(true) + COUNT_BASED | The time contract is chosen and nothing is charged. With an explicit `contractId` of the pack, 1 credit is charged. |
| (f) two packs | The earliest-expiring pack is chosen and charged (a pack expiring 2027-01-15 over one expiring 2027-06-01). |
| (g) COUNT_BASED with 0 credits | Booking refused ("合約可預約堂數不足"). Joining a waitlist is refused too. |

- Attendance corrections on a COUNT_BASED booking:
  - Marking no-show after attended refunds the credit (4→5, CLASS_REFUND log, `deducted_counts` 0).
  - Marking attended again charges exactly 1 credit (5→4).
  - The cycle repeats cleanly through the coach token and through the admin endpoint.
  - Repeating the same status returns 200 for the coach (idempotent) and 400 for admin. No double charge.
- Session cancelled by the coach after attendance: the credit is refunded (4→5), the booking becomes CANCELLED and the session CANCELLED. This also holds for a no-show that was charged with `deductNoShow=true`.
- Reserved credits: with 2 credits, the third upcoming booking is refused. After the member cancels one, a new booking is accepted. Member cancellation never changes `remaining_counts`.
- Credit zeroed behind a confirmed booking: coach and admin attendance return 400 "剩餘次數不足" and the count stays 0, never negative.
- 4 concurrent attends (coach and admin mixed) produce exactly 1 CLASS_USED log and 1 credit.
- Last credit with 3 concurrent bookings of non-overlapping sessions: exactly 1 succeeds.
- Waitlist: promotion skips a candidate whose credit is reserved elsewhere. The candidate keeps their place and gets a `waitlist_credit` notification. The next candidate is promoted. After the credit is freed, a later seat release promotes the first candidate. Two concurrent cancellations with one credit promote only one of the two waitlists.
- Front-desk entry check-in (`POST /api/check-ins`, manual and via a member `qrToken`) never charges, for packs and time contracts. `countDeducted:false` is returned and no `contract_logs` row is written.
- Roll-call by another coach: 403. Roll-call outside the window (30 minutes before to 2 hours after): 400 for both coach and admin.
- Manager override booking (no contract): attendance never charges. Front desk gets 403 on `override`.
- Changing the flag on a COUNT plan has no effect on booking or charging.

### Decision 49 (cron `closeOverdueClasses`, called from tsx on my instance)
Evidence: `out-2.txt`, `out-2b` run, `t/cron-run.mts`.
- Unmarked CONFIRMED bookings become NO_SHOW and the session becomes COMPLETED. A waitlisted booking becomes CANCELLED with a `booking_cancelled` / 候補未遞補 notification. An already ATTENDED booking is untouched.
- With `deductNoShow=false`, nothing is charged: counts stay the same and no new log rows appear.
- With `deductNoShow=true`, each COUNT_BASED no-show costs exactly 1 credit (5→4) with a `未到扣堂` log. TIME_BASED no-shows cost 0.
- A second run changes nothing. A session that ended 1 hour ago (within the 2-hour deadline) and a live session are untouched. After the deadline passes, a later run closes it.
- Corrections afterwards:
  - With `deductNoShow=false`, no-show → attended charges 1, then attended → no-show refunds 1.
  - With `deductNoShow=true`, a charged no-show → attended stays at 1 credit (no double charge).
  - After flipping the setting to false, re-marking a charged no-show refunds it (3→4) and a later attended charges it again (4→3).
  - Coach corrections after completion are refused (the session is closed). Admin corrections work.
- No negative counts anywhere (`remaining_counts < 0` count was 0).

### Decision 50
Evidence: `out-3.txt`.
- Overlapping bookings are refused ("此課程與已預約或候補的課程時間重疊"): partial overlap, containment, another branch, and overlap with a waitlisted booking. The staff route and the override route refuse them too.
- Back-to-back sessions (11:00 after 10:00-11:00) are allowed.
- Overnight sessions: 23:00-01:00 books. 00:30 the next day is refused as an overlap. 01:00 the next day is allowed, and 22:00-23:00 is allowed.
- Cross-branch: with `allowCrossBranchEntry` default (true), a Taipei member books Taichung. With false (set by the store manager through the API), it is refused for both the member and admin booking paths. A same-branch booking works. A Taipei manager cannot book into a Taichung session (404, branch scope).
- `advanceBookingDays`: the default of 14 allows day 13 and day 14 and refuses day 15. Setting it to 3 allows day 3 and refuses day 4 and day 13, for both the member and admin paths. Setting it to 30 allows day 20 and refuses day 31. Values 0 and 91 are rejected with 400.
- 10 concurrent bookings, cap 1: 1 CONFIRMED and 9 WAITLIST with positions 1-9, and the session shows 1/9. Cap 5: 5 CONFIRMED and 5 WAITLIST (positions 1-5).
- Concurrent cancel/join/cancel stays consistent. The same member clicking 6 times concurrently gives exactly 1 row and 5 responses of "您已預約此課程".

### Decision 44
Evidence: `out-4.txt`.
- Full refund via `/api/payments`: the contract becomes CANCELLED with payment status REFUNDED, and a CANCEL log is written. The member's 3 future bookings (1 waitlisted) are CANCELLED with reason 合約已全額退款 and the member is notified. The freed seats are filled: the waitlisted member behind them is promoted to CONFIRMED and session counts return to 1/0.
- Afterwards the member cannot book (`NO_VALID_CONTRACT`). Front-desk entry is refused (`NO_ACTIVE_CONTRACT`), both manual and with a QR token. A second refund is refused ("僅限有效合約退款").
- Partial refund (500 of 1000): the contract stays ACTIVE and the booking stays CONFIRMED.
- `POST /api/contracts/:id/cancel` with a full refund behaves the same.
- Exception: see finding 1.

### Payroll (decisions 42, 47)
Evidence: `out-56.txt`, `payroll.xlsx`.
- The store manager generated own-branch payroll (existing PENDING slips refreshed). Another branch is refused: `branch_id` returns 403, `employee_ids` of another branch returns 404, and no Taichung slip was created. Reading, editing, approving or paying a Taichung slip returns 404, and batch-approve approves 0.
- Manager edits (bonus, commission, deductions, overtime pay): net is recomputed (45000 → 47600.50). 0.001 is refused. A deduction that makes net negative is refused.
- The manager cannot edit their own slip (403 "不可調整自己的薪資"). Decision 42 only asks for own-slip approval and payment, so this is consistent.
- Approving: single approve works. Batch approve of [own slip, 2 colleagues, 1 other-branch slip] approves 3 and leaves the other-branch slip PENDING. The manager's own slip is approved and then paid. The admin approving their own slip is refused (403).
- Stored fields: `approved_by`, `approved_by_user_id`, `approved_at`, `paid_by`, `paid_by_user_id`, `paid_at` are all set and match the manager's employee and user ids. Paying before approval and paying twice are refused (400).
- Front desk gets 403 on approve, pay, generate and list. A coach token gets 401.
- Recalculation after a corrected attendance: a CHECK_OUT makeup moved EMP004 overtime on the PENDING slip 6.50 → 8.50, with manual amounts kept. After approval and after payment, re-generate leaves overtime unchanged (the response reports them as skipped). Previous-month APPROVED (2026-11) and PAID (2026-10) slips were unchanged after a corrected attendance and a generate.
- Export: CSV starts with a UTF-8 BOM, has the header 員工編號…狀態, and shows leave as readable text ("病假 1 天、特休 0.5 天", or "無"). Status is localised (待審核, 已核准, 已發放). The XLSX is a valid zip with the same shared strings. Export of another branch returns 403, and the CSV contains only the manager's own branch.

### Coach makeup (補打卡)
- The coach token can create requests for their own employee id and list them. Creating for another employee returns 403. A future date, today, out < in, or a missing reason returns 400. Another coach does not see the request.
- Store manager (own branch) lists and approves: attendance 08:00~19:00 (11.00 hours) is created. Approving again returns 409. Reject leaves attendance unchanged. The Taichung manager gets 404 on a Taipei request.
- Nobody can approve their own request: the manager (403, the admin can approve it) and the admin (403, the manager can approve it).
- The coach's staff account cannot log in to admin-web (403 `COACH_APP_REQUIRED`), per decision 13.

### Migrations
Evidence: `mig-apply.log`, `mig-counts-before.txt`, `mig-counts-after.txt`, `mig-rerun.log`.
- Built `gym_nexus_r6_mig` from `git archive main` (db:push --force and the main seed), then added data: phones with +886 / 886 / spaces, a zero and a negative payment, a platform admin linked to a tenant and employee with a session, employees with a NULL tenant, sms and otp rows, and 3 social accounts.
- Applied **0011** (the runbook lists it before 0012; the main schema has no `normalized_phone`) and 0012-0024 in order with `ON_ERROR_STOP`: no error. **Note:** applying 0017 or 0022 without 0011 first fails with `column "normalized_phone" of relation "members" does not exist`; an operator who skips 0011 gets an error and no change (the transaction rolls back).
- The result is as intended:
  - 0011 normalised 30 phones, and the test phones became `0912345610`..`0912345613`.
  - 0015 detached the platform admin and deleted its session.
  - 0014 updated the FRONT, MGR and AMGR job-title permissions.
  - 0021 set the NULL `employees.tenant_id` values.
  - 0022 added the phone CHECK and a NOT VALID payment constraint, so the zero and negative payment rows were kept.
- Row counts and content hashes before and after are identical for members, contracts, payments, bookings, employees, salary_records, membership_plans, class_sessions, contract_logs and check_ins. Only `users` (the platform admin detach) and `job_titles` (0014) changed.
- `bun run db:push` (no `--force`, stdin closed) ran without a prompt. It replaced only three constraint names on `salary_records` (`..._fkey` → `..._fk`), a harmless rename. The **second `db:push` reports "No changes detected"**.
- Re-running 0011-0024 a second time gave no error and no change in counts.
- After 0022, a malformed phone is rejected by the CHECK (`members_phone_valid_tw_mobile`), so the abort path of the migration was not separately exercised.

## Known / not blocking
- The pre-existing front-desk gaps (decision 46) were not re-tested.
- `class_sessions.current_count` stays at its last value (for example 5) after the cron completes a session, which is cosmetic.
- A COUNT_BASED member with 0 credits and no attended booking that day is refused at front-desk entry ("剩餘次數不足"). I did not compare this with main.

## Not checked
- The member app, coach app and admin UI screens (API only).
- The real web push, SMS and e-mail notifications. Only notification rows were checked.
- The H1/H2 job-title level scale issue (another agent).
- A migration abort path for malformed phones on a pre-0022 database. 0022 aborts by `RAISE EXCEPTION` per its source, but I did not trigger it.
- The seed sessions in `gym_nexus_r6_ops` that were also closed by the cron run (only my own tagged data was inspected).
- The `main` build was only used for the schema. Behaviour on main for the findings was judged by reading `git show main:<path>`: findings 1 and 2 concern code that does not exist on main, and finding 3 is the same on main.
