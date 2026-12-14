# R9 roles audit (frozen uncommitted snapshot), live API gym_r9_roles port 8371

Verdict: ACCEPT. No S1/S2 found. Every r8 finding I could attack is closed. Full backend suite on empty schema: 110 files, 1926/1926 pass.

## Findings (all S3/S4, none block)
S3-1 REPRODUCED. Login lock reveals that an account exists. 8 wrong logins for an unknown email: always the generic message.
  Existing email: 5th wrong try -> "登入已暫時鎖定，請於 300 秒後再試。" + Retry-After 300 (auth.ts:~108, login-policy.ts verifyLoginPassword).
  Anyone without the password can tell unknown from real emails after 5 tries. Remaining time is accurate (300 -> 280 after 20 s).
  Lock is per credential+source, correct password is refused while locked, other accounts unaffected.
S3-2 REPRODUCED. Cancelling a never-activated member's DRAFT contract sets INACTIVE -> EXPIRED
  (member-status.ts expireMemberAfterCancellation only skips SUSPENDED/BANNED). Also a member with only a DRAFT contract left becomes EXPIRED.
  Recoverable by activating a contract; decision 68 text says "cancelled or refunded contract", so arguably intended.
S3-3 REPRODUCED. Transfer away of the only contract (plan allow_transfer on): original member stays ACTIVE with no contract; recipient INACTIVE -> ACTIVE.
  Decision 68 names only cancel/full refund, so this is a gap, not a violation.
S3-4 REPRODUCED. Legacy reviews with creator null (seed rows, rows inserted by SQL, rows without an audit "create"): any admin/manager may decide,
  except the current reviewer. So the original author who reassigned the reviewer before the migration can still approve. Inherent to the backfill.
S3-5 REPRODUCED. member-lookup still lets any desk user list cross-branch members by name or member-code substring (2+ chars, cap 8, no paging):
  "MEM1" returns 8 members from 4 branches. Phone is NOT leaked: partial/prefix phone only matches own branch; cross-branch needs the exact full number.
  A full-number match confirms a number belongs to a member (by design). No throttle tested (RELAX_RATE_LIMITS on).
S4-1 REPRODUCED. Audit log for a manager hides basic_salary of EVERY employee row, not only higher ranks (audit-logs.ts:145). Stricter than decision 67, fine,
  but inconsistent with GET /api/employees where the manager sees peers' and lower pay.
S4-2 REPRODUCED. Own-branch phone search with contiguous digits does not match numbers stored with dashes ("988101" finds nothing for "0988-101-101"; "101-101" and the full number do).
S4-3 REPRODUCED. Lifting SUSPENDED/BANNED ignores the requested target: lift to INACTIVE/EXPIRED on a never-contracted member lands EXPIRED; with an ACTIVE contract an explicit EXPIRED becomes ACTIVE.

## Checked, holds (REPRODUCED)
1 Audit/salary: as manager.taipei, list + operation detail never contain basic_salary: GM row changed by direct SQL (direct_db actor), by admin API (own-record edit is blocked),
  lower-ranked staff by API, inserted/deleted employee row by SQL. Field listed in `redacted`. Ordinary edits (phone) visible, mixed phone+salary op shows phone only.
  salary_records/promotion_records/performance_reviews: 0 rows. Revert of those ops: 400 "missing original values", no payload. No search/export/resource-history routes (404); filters only
  by type/id/user/actor/date. Manager PATCH/POST on GM employee: 403 "只能修改較低職級", GET GM basicSalary null; payroll list/detail/export/approve/pay/patch/batch-approve on GM record: 404/empty.
  Front desk (decision 70): employee list has no salary key, own record basicSalary null, /auth/me and login body have none, payroll/users/audit 403, PATCH own 403.
2 Four-eyes (decision 63): new rows store creator user+employee. Author admin reassigns reviewer to manager or null, submit, approve/reject -> 403 for author, also for admin-without-employee author.
  Manager author reassigns to admin, admin submits: manager and admin(reviewer) both 403, a third manager/admin approves. PATCH with creator_* fields is ignored (stripped).
  Migration 0036: columns exist already after db:push; ran it twice on a table with 19 rows after nulling creators: 8 backfilled from audit create entries (identical to originals),
  11 stay null (seed/SQL/no actor); second run 0 rows; it never overwrites non-null. Run on a real pre-0036 DB (ADD COLUMN) not tested.
3 Decision 68: only ACTIVE contract cancelled (admin and manager) or fully refunded (payments route and cancel with refund) -> EXPIRED; another ACTIVE or PAUSED left -> unchanged;
  SUSPENDED/BANNED kept; partial refund unchanged (contract stays ACTIVE); 3 concurrent cancels of two contracts -> EXPIRED each time; new contract activation -> ACTIVE.
4 Decision 69: front desk PATCH status (every value) 403, create with status 403 (without status INACTIVE), delete 403, cancel 403, lift 403; no PUT/status/bulk/import route (404); lead convert ignores status in body -> INACTIVE; audit revert 403.
  Manager/admin: ACTIVE<->EXPIRED/INACTIVE by hand works and is restorable only with an ACTIVE contract (else 400). PAUSED-only: set ACTIVE refused (400), resume of the contract restores ACTIVE;
  lift of SUSPENDED on PAUSED-only -> EXPIRED. Suspend then lift on never-contracted -> EXPIRED, never ACTIVE. Create ACTIVE -> 400. Audit revert of a manual EXPIRED works with an ACTIVE contract, 409 conflict (field status only) after the contract was cancelled.
5 member-lookup: minimum 2 chars (1 char -> []); wildcards escaped; +886 / 09 / dashed / spaced formats match own-branch by exact normalised number.
6 Payroll: 31000 base, 1+1 day stepwise -> deductions 2067 net 28933 (equals single calc); four half days -> 517/1033/1550/2067; manual deduction edit kept (+delta); leave approved after APPROVED or PAID: record unchanged (recalculated 0, skipped 1), leave_days not refreshed either.
  Manager generate with GM id (alone, mixed with own staff, with branch_id): 404 "無效的員工", nothing written (all-or-nothing); without ids GM silently excluded. Admin can generate for GM.
7 Teaching material: coach and manager create/patch with file_id of another tenant or nonexistent -> 404 (same answer, no oracle), nothing stored; own file OK; null clears.
8-9 see above; regression green.

## Questions
- Is blanket hiding of pay in audit (S4-1) intended, or should managers see same/lower rank pay there as in employee list?
- Should a transfer of the last contract (S3-3) or cancelling a DRAFT for a never-activated member (S3-2) change member status?
- Is the account-existence signal in the lock message acceptable (S3-1)?

## Not checked
Online-payment webhook path; frontend; migration 0036 on a real pre-migration schema; lookup throttling; hr/vice_manager roles; coach-app JWT paths other than teaching materials;
leave submitted by the coach app; payroll promotions route (salary change via promotion); concurrency beyond cancel.

Cleanup: server PIDs 75755/75760 stopped (verified), suite process finished, databases gym_r9_roles and gym_r9_roles_t dropped (verified absent). Other databases untouched.
