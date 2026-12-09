# R6 security audit: pull request #166 at bddfe30

- Auditor: R6 security agent. Date: 2026-12-09.
- Code: SNAPSHOT `/private/tmp/claude-501/s/467711425742/scratchpad/snapshot/gym`. Line numbers are snapshot line numbers. `main` was read with `git show main:<path>`.
- Own instance: `:8261`, DB `gym_nexus_r6_sec` (fresh `db:push` + `db:seed`). First run with `RELAX_RATE_LIMITS=true`, then restarted with `TRUST_PROXY=1` and production limits for the spoofing tests. Every lock, settings, account, job-title, payroll and refund test ran there. The shared stack was not touched except one health GET.
- Scripts and raw output: `/private/tmp/claude-501/s/467711425742/scratchpad/r6-security/` (`tA*.py`, `tB.py`, `tC*.py`, `tD*.py`, `tG.py`, `matrix6.py`; output in `out/*.txt`).
- Accounts (all `r6sec-<key>@example.test` / `<test-password>`): admin2 (admin, GM, TP), mgr2tp (manager, MGR, TP), vmtp (vice_manager, AMGR), hrtp (hr, FRONT + custom hr rights), mkttp (marketing), fdtp/fdtc (staff, FRONT, TP/TC), emptp (staff, title config `{}`), coachtp (role coach), plus seed admin, manager.taipei (mtp), manager.taichung (mtc), platform, coach.chen/huang. Tenant 2 `r6sec-t2` was created through the platform API, with an admin and a manager whose e-mail is `manager.taipei@gym.com`.

## Verdict

MERGE-OK: I found no blocker. Nothing below is an S1 that the pull request introduces or makes worse than `main`, and I found no S2 regression in the areas I tested.

## Blockers

None.

How I applied the blocker rule to the main candidate:
- **H1 still reproduces, but it is not worse than `main`.** On `main`, a store manager's API rights come only from the role. The title's `permissionsConfig` is not enforced anywhere: in `main` it is only read in `routes/auth.ts:296` for the UI. Every `main` manager can already create plans and delete members (`main:routes/membership-plans.ts:136`, `main:routes/members.ts:364`). A `main` manager can also change other employees' `jobTitleId` and edit job titles (`main:routes/job-titles.ts:85,104`).
- The over-privileged manager accounts that H1 produces get no right that every `main` manager does not already have.

## Findings (not blocking)

### N1: S3 (S1 by decision 51, but not worse than `main`). H1 still reproduces, plus a new self-relink variant (REPRODUCED)

There are still two level scales:
- `createJobTitleSchema` caps `level` at 0–10 (`backend/src/routes/job-titles.ts:19`).
- The seed titles use 10–100.
- The create check `actorLevel <= title.level` (`backend/src/routes/employees.ts:271-272`) therefore treats every title an admin creates as "lower".

```
admin POST /api/job-titles {"code":"R6FULL","level":10,"permissionsConfig":<GM config>} → 201   (level 11 / 100 → 400)
mtp   POST /api/employees {"jobTitleId":R6FULL,...}                                  → 201   (GM / MGR title → 403)
mtp   POST /api/users {"role":"manager","employeeId":<that employee>}                  → 201
mtp    POST /api/membership-plans → 403 ; minted POST /api/membership-plans → 201
mtp    DELETE /api/members/<nil> → 403 ; minted → 404 (passes the guard)
```

New variant: a manager can relink **their own** account to any unlinked employee in their branch, including one with a higher title, and so take that title's rights.
- The self-protection at `backend/src/routes/users.ts:323-326` covers only `isActive` and `role`.
- The new link is checked only against the branch (`users.ts:333-338`).

```
admin creates an unlinked GM-title employee in TP
mtp PATCH /api/users/<self> {"employeeId":<GM employee>} → 200
mtp POST /api/membership-plans → 201 (was 403)
```

- On main: worse. There is no level check at all, `jobTitleId` is editable by managers, and titles grant no API rights.
- Decision 51 ("不可指派或建立權限高於自己的職稱") is still not met. The fix direction is the one R5 gave: one level scale, plus refusing relinks to employees whose title outranks the actor's.

### N2: S3. A manager can lock themself out by setting their own employee to RESIGNED, even as the last top account (REPRODUCED)

- `PATCH /api/employees/<self> {"status":"RESIGNED"}` → 200. `SELF_LOCKED_FIELDS` (`employees.ts:49`) omits `status`, and the protection block at `:327` is skipped when `id === user.employeeId`.
- The new status check (`backend/src/middleware/staff-permissions.ts:46`) then returns 403 on every module.
- Test setup: only mtp and mgr2tp active as top accounts, then mtp deactivates mgr2tp (→ 200) and resigns themself (→ 200). After that, members and settings → 403. The gym has no working top account.
- This breaks decision 51's "不可停用自己" and the "keep one top account" rule. It needs a deliberate self-action, and it can be recovered (see N3, or the database).
- On main: absent, but only because `main` ignores employee status completely (a RESIGNED manager keeps full access on `main`). That is not a security regression.

### N3: S3. A RESIGNED manager keeps `/api/users` (REPRODUCED)

- `staff-permissions.ts:28` passes `resource === 'users'` before the status check at `:46`.
- The guard in `users.ts:106-114` checks only role and branch.
- While RESIGNED, mtp could still list users (`GET /api/users` → 200) and change a peer manager's e-mail (`PATCH /api/users/<mgr2tp> {"email":…}` → 200).
- Account takeover is possible because reset-password goes through the same guard.
- Archiving with `DELETE /api/employees` deactivates the account. Only `PATCH status` leaves this gap.
- On main: worse. A RESIGNED manager keeps every right.

### N4: S3 / question. A full refund of one contract cancels the member's future bookings on all their other contracts too (REPRODUCED once)

- `cancelRefundBookings` selects every future booking of the member (`backend/src/services/booking.ts:144-154,169-175`), not only the refunded contract's bookings.
- Repro:

```
member with MONTHLY A (paid) and CLASS10 B (paid); booking under A
mtp REFUND 5000 on B → 201 ; B CANCELLED/REFUNDED, A ACTIVE/PAID
booking under A → CANCELLED (member is also notified), check-in with A → 201
```

- Decision 44 says "既有的未來預約一併取消". This reads as the refunded contract's bookings. See Q1.
- On main: n.a. (`main` never cancels on refund).

### N5: S4. Amount strings use `Number()` (H10, unchanged; REPRODUCED)

`paymentAmountSchema` (`backend/src/api-contracts/admin-writes.ts:3`) accepts `"0x10"` (16), `"0b11"` (3), `"0o7"` (7), `"1e1"` and `" 50 "`. It rejects:
- negative numbers, 0, 3 decimals, 0.001, 1e9, 100000000, `""`, null, true, `[1]`, `"Infinity"`, `"NaN"` and `"1,000"` (all 400)
- `"99999999.99"`, which passes the schema but is stopped by the refund cap (400).

It is still capped by the amount paid or the balance due, so there is no money impact.

## Verified working

Section 1: decisions 45 and 51.
- Self-demote, self-deactivate and self-delete through `/api/users` are refused for both manager and admin (400). This is new compared with R5 H3.
- Concurrent mutual demotion, run twice per pair:
  - admin↔admin2: one 200 and one 400 "場館必須保留至少一個啟用的最高權限帳號"; one admin remains.
  - Manager-only gym (mtp↔mgr2tp), `role` and `isActive` variants: one 200 and one 400 each; one top account remains.
  - Mechanism: a tenant row lock (`backend/src/services/account-protection.ts:8-19`).
- When the admin archives their own employee, the last admin is protected (400). With a second admin present it deactivates the actor (200). That matches `main`, where it was not protected at all.
- A manager on admin, admin2, platform or other-branch accounts gets 404 for GET, PATCH, reset and DELETE. A manager creating `role:"admin"` or PATCHing to admin gets 403. `super_admin` → 400.
- vice_manager, hr and front desk on `/api/users` → 403.
- On `/api/employees`, a manager cannot change `jobTitleId`, `customPermissions` or job titles (403). The admin and peer-manager employee rows are protected (403).
- Across tenants, the T2 admin and T2 manager get 404 on tenant-1 users and employees for GET, PATCH, reset, DELETE and link. Tenant-1 mtp on a T2 user → 404.
- On `main`, `/api/users` is admin-only. Self-deactivate and self-delete are blocked, but self-demote and last-admin are not (`main:routes/users.ts:99,308,431`).

Section 2: login.
- Staff, coach and member logins lock after 5 failures per account and source, for 5 minutes (`locked_until − now` = 294 s). These cases all return the same 401 body:
  - correct password during the lock
  - a non-existent account
  - another account with a wrong password
- The correct password from `::1` → 200.
- Spoofed XFF without `TRUST_PROXY` is ignored.
- An admin password reset unlocks the account (the key includes the password hash, `backend/src/services/login-policy.ts:39`).
- Timing: wrong password about 23 ms, non-existent about 19 ms, locked about 22 ms.
- tenantSlug scoping:
  - T2 manager with the same e-mail: → 200 with or without the slug.
  - Tenant-1 password with the T2 slug → 401.
  - Coach and member with a wrong slug → 401; member with the right slug → 200.
- `TRUST_PROXY=1`: only the right-most XFF entry counts. A forged left part does not help: chain `locked, other` → 200 and `other, locked` → 401. Behaviour is the same as R5 H7: an attacker who can reach the API directly with `TRUST_PROXY=1` can rotate XFF or lock a chosen address. `main` has the same `getClientIp` and no lock at all.

Section 3: role matrix.
- 92 routes × 7 roles; compared cell by cell with R5 `out/matrix.txt`. Only two cells changed:
  - Manager `PATCH /api/tenant/settings` DENY → ok. Intended by decision 43.
  - hr `PATCH payroll/salary-records/:id` ok → DENY. Narrower.
- No other widening.
- Path tricks against the middleware (`/api//members`, `/API/members`, `/api/Members`, `%6d`, `/./`, `;x`, `%2e`) give 404 or 403.

Section 4: refunds (decision 44).
- Full refund: contract CANCELLED, payment status REFUNDED, a REFUND row, a CANCEL log, and both future bookings CANCELLED.
- After that, check-in → 400 NO_ACTIVE_CONTRACT and booking → 400. Further INCOME or REFUND, activate and PATCH ACTIVE all → 400, or are a no-op.
- Partial refund of 500 keeps the contract ACTIVE, and entry → 201.
- Refund cap and races:
  - 10×600 on 1500 → 2×201 (1200).
  - 6×1000 → 1×201.
  - 3 refunds + 3 cancel-with-refund of 1500, run twice → exactly one success each time (refunded 1500, one row).
- Branch and tenant scope:
  - mtc → 403 or 404.
  - T2 admin → 404.
  - Another member's contract → 404.
- Payroll: other-branch generate, list, export, GET, PATCH, approve, pay and batch → 403, 404 or `approved_count 0`.

Section 5: manager `PATCH /api/tenant/settings`.
- Only `system`; `branding`, arbitrary keys and `__proto__` → 403 (`backend/src/routes/tenant.ts:239`).
- Out-of-range values, unknown keys, wrong types, `null` and `[]` → 400.
- vmtp, hrtp, fdtp, mkttp → 403.
- The T2 manager changed only T2's row. The tenant comes from the session only (`backend/src/middleware/tenant-context.ts:10`).

Section 6.
- Attendance (self-only clock, no self-correction or self-delete) and leave or make-up review (same branch, active reviewer) are stricter than `main`.
- Coach makeup is self-only (403 for other employees). A coach JWT on staff routes → 401.

## Known / not blocking

- Front desk may still refund, including a full refund that cancels the contract (201). This is decision 46, not built yet.
- R5 H7: per-source lock vs distributed guessing. R5 Q2: a peer manager can raise another manager's bonus before that manager self-approves.
- Invalid JSON on settings → 500 (R5 H9). Settings keys other than `system` are still writable by an admin.
- The member app sends an empty tenantSlug by default (R5 H8). Not re-tested.
- Decision 43 is only partly built. On a fresh seed the MGR title has `plans:{read}` only, so the manager's plan, class and job-title writes → 403, even though the routes allow the manager role. This contradicts the claim "plans writable by manager", but it is under-permission, not a hole.
- Manager-approved own leave: `canReview(…, allowOwnLeave)` (`backend/src/routes/hr-requests.ts:43-55`). Q2.

## Questions

- **Q1.** Decision 44: should a full refund cancel only the refunded contract's future bookings, or every booking the member has (N4)?
- **Q2.** Should a store manager approve their own leave, as the code allows? Decision 42 covers own payroll only.

## Not checked

- Migrations 0012–0024: there is no `drizzle/migrations` directory in the snapshot backend, so I used `db:push`.
- The frontend route guard and navigation.
- A real Cloudflare chain. OAuth flows. The member OTP and password-reset unlock (code-read only: the lock key includes the hash).
- Coach-app routes other than makeup. The cron no-show function. Booking limits (decision 50).

## Clean-up

- The own backend (`:8261`, PIDs in `r6-security/own/pids.txt`) is stopped; nothing listens on 8261.
- DB `gym_nexus_r6_sec` is dropped.
- The shared stack is untouched (one health GET to `:8256`).
