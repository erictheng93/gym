# R8 roles audit, ref 342e6a3 (PR #219), live API on gym_r8_roles, port 8361

Verdict: DEFECTS-FOUND (S1: 1, S2: 2, S3: 4, S4: 1). Full backend suite on a fresh schema: 1919/1919 pass.
Note: the PR's backend change is the range 26fa127^..86726bf (the 9c8fb10..342e6a3 diff is empty for src).

## Findings

S1-1 REPRODUCED. Audit log leaks salary of higher-ranked staff to a manager (decision 67).
  /api/audit-logs/operations/:id as manager.taipei returns the `employees` change rows with
  oldValues {"basic_salary":90000} newValues {"basic_salary":200000} for the GM (EMP001, level 100), `redacted":[]`.
  Cause: backend/src/routes/audit-logs.ts:17 hides only salary_records/performance_reviews/promotion_records;
  the `employees` table rows (basic_salary column) are visible, and salaryLevelCap is not applied there.
  (My change was a SQL UPDATE; the audit trigger records any writer, so an admin edit by API is the same path.)
  Payroll list/detail/export/approve/pay/patch/generate, employees list/detail, promotions (new_base_salary null for
  managers) are all correctly closed (REPRODUCED, see below).

S2-1 REPRODUCED. Decision 63 four-eyes bypass through draft reassignment.
  Admin creates review (reviewer=admin), PATCH reviewer_id to the manager (or to null), submits, approves: all by one person.
  Result APPROVED, 200. With reviewer_id=null the author approves directly. Reassigning to self is refused (OK).
  Cause: "author" is only the mutable reviewerId (hr-performance.ts PATCH /reviews/:id, approve check at ~479); no immutable created_by.
  Same for a manager: author reassigns to a coach, admin submits, the author-manager approves (passes).

S2-2 REPRODUCED. A member with a valid contract can be locked out and only a workaround restores them (decision 66).
  Front desk PATCH status EXPIRED (or INACTIVE) on a paid ACTIVE member succeeds (only SUSPENDED/BANNED are restricted for staff).
  Desk entry then refused (MEMBER_EXPIRED); manager and admin PATCH ACTIVE refused ("無法手動設為有效"). Only
  manager SUSPENDED then ACTIVE restores it. Same workaround lets a manager turn a never-contracted INACTIVE member ACTIVE
  (INACTIVE -> SUSPENDED -> ACTIVE; no contract needed). Cause: members.ts isManualActivationBlocked only exempts from-SUSPENDED/BANNED.

S3-1 REPRODUCED. member-lookup is a phone-number oracle. Query matches members.phone (check-ins.ts member-lookup, ilike on phone and
  normalized_phone), so a desk user recovers a cross-branch member's full phone by extending digit prefixes (recovered 8 of 10 digits in a
  quick script, result cap 8 hid the rest). Defeats "no full phone". No minimum query length (1 char returns 8 rows), no paging, sorted by name:
  whole member list enumerable by prefix walking. Wildcards %, _, \ are escaped (0 rows), empty query returns []. Cap 8 REPRODUCED.
S3-2 REPRODUCED. Late-approved leave: recalculation delta is rounded per step, so totals drift by $1
  (31000 base: 1 day = 1033, 2 days = 2066, exact 2067). Cause hr-payroll.ts personalLeaveDeltaSql. Also leave approved after the
  record is APPROVED/PAID is never deducted (record untouched, correct but a gap; see Questions).
S3-3 REPRODUCED. Reviews: front desk can see their own base salary (GET /api/employees/:id own record returned 31000.00); decision 62 says front desk cannot see salary. (Own pay: question.)
S3-4 CODE-READ ONLY. payment-webhooks.ts handlePaymentSuccess now activates the member via activateMemberForContract; not exercised (no gateway).
S4-1 REPRODUCED. Silent empty result: manager POST /api/payroll/generate with employee_ids=[GM] returns success with generated 0 instead of 404/refusal.

## Verified OK (REPRODUCED unless marked)
1. New member (desk create, manager create, lead convert) = INACTIVE; POST status ACTIVE -> 400. Desk check-in INACTIVE -> MEMBER_NOT_ACTIVATED;
   member QR endpoint refused for INACTIVE; a QR issued while ACTIVE and used after becoming INACTIVE -> refused at the desk.
   Class booking (member and staff) and PT booking refused (INACTIVE). Member PUT /api/member/me ignores status. Contract activation (desk),
   resume from pause, transfer to INACTIVE recipient flip INACTIVE->ACTIVE; SUSPENDED/BANNED stay (BANNED resume stays BANNED; transfer to
   BANNED refused). FD cannot lift (403). Manager lifts SUSPENDED->ACTIVE. No bulk/import endpoint writes status; cron only ACTIVE->EXPIRED;
   audit revert only restores earlier states (CODE-READ, not run).
2. member-lookup: unauth 401, member token 401, staff coach login 401; FD, manager, admin allowed. Fields: id, memberCode, fullName, status, avatar,
   branchId, branchName, contract {id, contractNo, dates, remainingCounts, plan name/type}, contractRefusal. No email/phone/address/ID/money.
   Second tenant member never returned (by name, code, phone). allowCrossBranchEntry=false: desk sees own branch only, admin all, entry refused.
   Cross-branch visit recorded at desk branch, list shows name; GET/PATCH member, member contracts, contracts, payments for that member -> not found/0.
3. Reviews: manager approves own-branch staff review authored by admin OK; refuses own review, authored by self, GM review (outranked),
   other branch (404); admin cannot decide own-authored (approve and reject).
4. Payroll math: 2.5 days personal at base 30000 -> 2500; 2 days at 45000 -> 3000; 2 days at 200000 -> 13333; sick/annual untouched; month-spanning leave split
   (Nov30-Dec2 gives 2 Dec days); second recalc idempotent; manual deductions/bonus kept; approved record unchanged on recalc.
   Manager view of GM salary: list, filter by employee_id, detail, export CSV, approve, batch-approve, pay, patch, generate, employees list/detail all hidden or 404.
   Audit: salary_records/performance_reviews hidden for managers (0 rows).
5. Front desk: members/contracts/payments/leads export, refund, contract cancel, suspend/ban/delete member, create BANNED member, payroll,
   export, performance, audit-logs, users, employee create/patch/delete, reports/dashboard: all 403/404.
6. Regression: first run on the seeded, mutated DB gave 88 failed files (fixture UUID FK errors: not a code defect, DB was not clean);
   fresh schema with no seed: 109 files, 1919 tests, all passed.

## Questions
- Contract cancelled/refunded, member's only contract: member stays ACTIVE (no code sets EXPIRED/INACTIVE; cron only handles expiry); desk refuses
  entry (NO_ACTIVE_CONTRACT) but the member list shows ACTIVE. Intended?
- Personal leave counts calendar days (incl. weekends)? Leave approved after payroll is APPROVED/PAID is never deducted: intended?
- May the front desk see their own base salary?
- Should staff be allowed to set a valid member to EXPIRED/INACTIVE by hand?

## Not checked
Online-payment webhook live (gateways off); frontend; audit revert run live; rate limiting (RELAX_RATE_LIMITS on) so lookup throttling untested;
manager with no job title level; hr/vice_manager accounts (not seeded); real approval of leave via the leave API (leave rows inserted by SQL).

Cleanup: server PIDs 89249/89251 stopped; gym_r8_roles dropped. Other databases untouched.
