# R4 security and money-flow acceptance: Hono API (re-attack after the fix round)

- Auditor: R4 security agent. Date: 2026-12-09 (Taipei afternoon).
- Code: SNAPSHOT `/private/tmp/claude-501/s/467711425742/scratchpad/snapshot/gym`. Line numbers below are snapshot line numbers.
- Shared stack: API `http://localhost:8256`, DB `gym_nexus_qa`, tag `QA-SEC-`.
- Own instance: `:8410`, DB `gym_nexus_r4_sec`. Used for the lockout, settings and ECPay tests. It is now stopped.
- Scripts and raw output: `/private/tmp/claude-501/s/467711425742/scratchpad/r4-security/` (`out/*.txt`, `own/*.txt`).
- Evidence labels: REPRODUCED / SEEN ONCE / CODE-READ ONLY.

## How the reproductions are written

Every curl below uses the same cookie jar and Origin as `r4-security/api.sh`:

```
curl -s -b ck/WHO.txt -c ck/WHO.txt -H 'Origin: http://localhost:3201' -H 'content-type: application/json' -X METHOD --data-binary 'BODY' http://localhost:8256PATH
```

They are shortened to `WHO METHOD PATH BODY`. Logins use `POST /api/auth/login {"email","password"}`.

### Accounts

| Key | Role | Branch / tenant |
|---|---|---|
| admin | admin (seed) | — |
| mtp | manager (seed manager.taipei) | TP |
| mtc | manager (seed manager.taichung) | TC |
| mgr2tp | manager | TP |
| vmtp, vmtc | vice_manager | TP, TC |
| fdtp, fdtc | staff (front desk) | TP, TC |
| hrtp, hrtc | hr | TP, TC |
| mkttc | marketing | TC |
| coachtp | coach | TP |
| victimtp | staff | TP |
| admin2 | admin | TP |
| t2admin | admin | second tenant QA-SEC-T2 |

- All `QA-SEC` accounts use the email `qa-sec-<key>@example.test` and the password `QaSec12345`.
- Most were created by admin through `POST /api/employees` then `POST /api/users {email,password,role,employeeId}`.
- t2admin was inserted by SQL into `users`, copying fdtp's argon2 hash, because no API creates a user in another tenant.
- hrtp and hrtc have the FRONT title, plus `customPermissions {hr:{read,create,update},employees:{read}}` set by admin.
- victimtp has the `QA-SEC-empty` title, whose `permissions_config` is `{}`.

### IDs

| Name | Value |
|---|---|
| TP branch | `4fabf054-d0e6-4125-b61e-0f54a315acb5` |
| TC branch | `71fe4577-a171-4d40-a35d-d0367bb91fe4` |
| T2 branch | `581000c2-c694-4aae-91a9-c783f4731f24` |
| FRONT title | `1236194a-ddac-4f2d-abd0-cb1478e6fc01` |
| GM title | `9fe83239-eb87-433d-975e-b7e2af634dca` |

---

## 1. Verdicts: F1–F15 (from r3-security.md)

| # | r3 issue | R4 verdict | Evidence (command → response) |
|---|---|---|---|
| F1 | Tenant admin takes over the platform super_admin | **FIXED** (REPRODUCED) | Details below the table. Residual role-hierarchy gaps are **G3** and **G8**, plus Q1. |
| F2 | HR approves own salary or review | **FIXED** (REPRODUCED) | Details below the table. Residual four-eyes gaps are Q2 and Q3. |
| F3 | Refunds have no cap or status check | **FIXED** (REPRODUCED) | Details below the table. |
| F4 | Notification injection across branches or tenants | **FIXED** (REPRODUCED) | Details below the table. |
| F5 | Manager escalates permissions or edits job titles | **FIXED** for the reported hole. **New fail-open** (G5). | `mtp/vmtp/fdtp/hrtp/mkttc POST/PATCH/DELETE /api/job-titles` → 403. `mtp PATCH /api/employees/:id {"jobTitleId":…}` or `{"customPermissions":…}` → 403. Job-title writes are admin only (`routes/job-titles.ts`). |
| F6 | Payroll periods not range-limited | **FIXED** | `admin POST /api/payroll/generate {"period":"2099-12"}`, `"1900-01"`, `"2026-09"` and `"2027-01"` → 400. The window is the current Taipei month and the two before (`routes/hr-payroll.ts:23-31`). |
| F7 | Managers and front desk get 403 on classes and bookings | **FIXED** | Matrix: bookings GET/POST/cancel → manager, VM and front desk allowed. attend → manager and VM allowed, front desk 403. classes GET allowed. classes write → manager 403 (Q4). |
| F8 | Attendance (IP/GPS) visible to everyone | **FIXED** | fdtp, vmtp and mkttc `GET /api/attendances` return only their own rows. mtp and hrtp see their own branch, including IP and GPS. mtc gets 404 on TP rows. |
| F9 | Attendance corrections unbounded or self | **FIXED** | `work_hours` 25, -5, 1e9, 12.345 and "abc" → 400 with no SQL text; 24 → 200. mtp self-correct and self-delete → 403. hrtp correct → 403. Cross-branch → 404. A peer manager can still set 24 h on another manager's 1-second shift (Q9). |
| F10 | `/api/files` unscoped | **FIXED** | Details below the table. Residual: the PATCH body is unvalidated (G10). |
| F11 | Coach accounts log into admin-web | **FIXED** | Details below the table. |
| F12 | Relayed branch QR lets a member enter alone | **FIXED** | Details below the table. |
| F13 | Phone `886…` without `+` not normalised | **PARTIAL** (REPRODUCED) | Details below the table. |
| F14 | Contract and invoice PDFs → 500 | **FIXED** | fdtp and mtp `GET /api/pdf/contracts/:id/pdf` and the invoice PDF → 200 `application/pdf`. mtc on a TP contract → 404. The member's own PDF via the member API has the same sha256 as the archived file (`0918a51b…`). |
| F15 | Zero and sub-cent payments | **NOT FIXED** (REPRODUCED) | `fdtp POST /api/payments {"contractId":C,"memberId":M,"branchId":TP,"amount":0,"paymentMethod":"CASH","type":"INCOME"}` → 201, and the same with `0.004` → 201. Both create 0.00 rows. The schema is still `amount: z.coerce.number().min(0)` (`api-contracts/admin-writes.ts`). The REFUND path does reject 0 and sub-cent amounts (400). |

### F1: platform account protection

- The platform user has `tenant_id NULL` (migrations 0014–0016 add a CHECK constraint). Admin cannot see it: `GET /api/users?role=super_admin`, the search and the role counts all leave it out.
- Admin gets 404 on all of these for the platform id:
  - `GET /api/users/:id`
  - `POST /api/users/:id/reset-password`
  - `PATCH /api/users/:id` with any of `{"email"}`, `{"role"}`, `{"isActive":false}` or `{"tenantId"}`
  - `DELETE /api/users/:id`
- `admin POST /api/users {"role":"super_admin",…}` → 400.
- mtp, vmtp, fdtp, hrtp and mkttc get 403 on `GET` and `POST /api/users`.
- An admin can still reset, re-email, demote and delete **another admin** (admin2, admin3) → 200 (Q1).
- The platform login gets 403 on tenant data routes.

### F2: payroll and performance self-approval

- **Payroll, hrtp:**
  - `PATCH /api/payroll/salary-records/<own>` → 403
  - `POST …/<own>/approve` → 403
  - `POST /api/payroll/salary-records/batch-approve {"ids":[own,victim]}` → 200 with `approved_count:1`; the own slip stays PENDING
  - `POST …/pay` → 403
- **Payroll, mtp:**
  - `POST /api/payroll/generate {"period":"2026-12","overtime_rate":…}` when the set includes the manager themselves → 403
  - approve and pay → 403
- **Performance:**
  - Self-create → 403, including with an uppercase UUID.
  - Approving one's own review → 403.
  - mtp reassigning `reviewer_id` to the reviewee → 404.
- **Decision 31:**
  - mtp approves their own leave → 200, and the record shows approver = mtp.
  - mtp rejecting their own leave → 403. mtp approving their own makeup request → 403.
  - hrtp, vmtp and fdtp approving their own leave → 403.

### F3: refunds

- `refundAmountError` (`services/contract-payment.ts:31-45`) caps a refund at completed income minus earlier refunds. Status, amount and race probes:

  | Probe | Result |
  |---|---|
  | Over the cap: 1000.01 or 5000 when net is 1000 | 400 |
  | Zero or sub-cent: 0, 0.001, 0.004, 0.005 | 400 |
  | Invalid: -1, "abc" | 400 |
  | Refund on DRAFT, PAUSED, EXPIRED, TRANSFERRED or CANCELLED contract | 400 |
  | 10 parallel refunds of 600 on net 1000 (`f3b.py`) | exactly one 201, in two runs |
  | 5 refunds of 400 plus 3 cancel-with-refund, in parallel, on net 400 (`f3c.py`) | exactly one success, twice |

- Sequences:
  - Refund → payment → refund: the cap is re-computed each time.
  - Cancel-with-refund (`routes/contracts.ts:806-879`) works on PAUSED and is capped. Cancel on EXPIRED, TRANSFERRED or CANCELLED → 400.
- Other routes and roles:
  - Cross-branch → 403 or 404.
  - No PATCH, PUT or DELETE payment routes exist.
  - Front desk and VM may refund. Marketing → 403.

### F4: notifications

- Only admin and manager can send. vmtc, fdtc, hrtc and mkttc `POST /api/notifications` → 403.
- mtc sending to a TP member, TP employee or the TP branch → 400 or 404.
- t2admin sending to tenant-1 ids → 400 or 404.
- A `tenantId` in the body is ignored.
- Reading is scoped: a TP notification read by mtc, vmtc, fdtc, hrtc or mkttc → 404.
- `<script>` is stored raw, but no frontend renders it with `v-html` (CODE-READ ONLY).

### F10: files

- mtc on TP files: list, GET, download, PATCH and DELETE → 404.
- fdtp, vmtp, hrtp and mkttc → 403.
- A legacy row with NULL branch (`b486c211…`, inserted by SQL) is visible to admin only.
- t2admin → 404. Unauthenticated → 401.
- Deleting a signed contract file → 409, even after its folder is moved.
- Member A fetching member B's contract PDF via `GET /api/member/contracts/<CB>/pdf` with `X-Member-Token` A → 404, uppercase id too.
- Contract content stored in Postgres (migration 0019 `files.local_content`): signing and activating work without R2, and the stored PDF equals the download.

### F11: coach logins

- coachtp (role coach) and coach.chen (staff with the COACH title) → 403 `COACH_APP_REQUIRED`.
- An existing fdtp-style session whose employee title is changed to COACH → the next request gets 401 and the session is deleted. `/api/auth/refresh` → 401.
- A coach-app JWT sent as Bearer, as the `gym_session` cookie, or to refresh → 401.
- No staff password-reset or OAuth route exists (CODE-READ ONLY).
- Minor: a wrong password returns 401 but the right one returns 403, which confirms the password (G11).

### F12: entry QR

- Desk-issued codes are gone: `GET /api/check-ins/branch-qr`, `desk-code`, `entry-code` and the legacy `POST /api/member/check-in/qr` → 404.
- Member personal QR:
  - A tampered token → 400.
  - Another tenant → `QR_WRONG_TENANT`.
  - A replay at the same or another desk → 409 `QR_REPLAY`.
  - A token older than 31 s → `QR_EXPIRED`.
  - A suspended member → 403 `MEMBER_INACTIVE` (but the member app still issues the token, Q10).
  - Entry deducts nothing: the count is unchanged.
- Forging with the dev fallback secret is still possible **on this stack** (`CHECKIN_QR_SECRET` unset, `NODE_ENV` not production). Production refuses to start in that state (`services/checkin-qr.ts`).
- Front desk and VM can still enter other-branch members **manually**: see G4.

### F13: phone normalisation

**Now deduplicated (409):**
- `886…` and `+886…`
- spaces, dashes, parentheses and a tab
- the same number in another branch

**Rejected (400):** full-width digits, `　` and NBSP.

**Still bypasses the duplicate check (201, a second member):**
- `+8860911777822` (trunk zero after the country code)
- `00886911777822` (international prefix)
- `+8869117778220` (11 digits)

`utils/phone.ts` maps only `^\+?886(9\d{8})$`.

**Decision 35 (phone optional):**
- Members created with no phone, `null` or `''` are fine; the phone is stored as `''`.
- Lead conversion still requires a phone: G9.

## 2. Verdicts: A-items

| # | r3 verdict | R4 verdict | Evidence |
|---|---|---|---|
| A1 branch/tenant isolation | PARTIAL | **PARTIAL** | The r3 gaps are fixed: marketing is branch-scoped (decision 34), notifications F4, job titles F5, files F10, bookings F7. New gap G4: front desk and VM can manually enter other-branch members. Cross-tenant ids stayed 404 on every probe. |
| A2 salary visibility / decision 12–13 | PARTIAL | **FIXED** | mtp `GET /api/employees/<mgr2tp>` → `basicSalary "33333.00"`. vmtp → `null`. fdtp → no salary. mtc → 404. Coach login is refused (F11). Q8: mtp also sees the GM/admin employee salary (90000) in the same branch. |
| A3 overpayment race | FIXED | **FIXED (no regression)** | 10 parallel INCOME 600 on a 1000 balance → `[201, 400×9]`, twice. +0.01 → 400 "收款金額不得超過合約未付金額". Exact remainder → 201 (`out/a7.txt`). |
| A4 payment on bad status / refunds | PARTIAL | **FIXED** | INCOME and REFUND on DRAFT, PAUSED, EXPIRED, TRANSFERRED or CANCELLED → 400. Refunds are capped (F3). |
| A6 member QR | PARTIAL | **FIXED** | See F12. The dev-secret forgery is a deployment condition only. |
| A7 deduct once | FIXED | **FIXED** | COUNT_BASED contract with 10 credits: manual entry → 201, still 10. Booking on own future session → attend → 200 `remainingCounts 9`. Attend again → 400. Entry again → 200 "會員今日已入場". One CLASS_USED log (`out/a7b.txt`). |
| A8 refund on cancel | FIXED | **FIXED** | Coach `POST /api/coach/classes/<S>/cancel` after attendance → 200, then 400 `ALREADY_CANCELLED`. Credits 9→10. Logs `CLASS_USED, CLASS_REFUND`. Booking CANCELLED. Staff cancel of an attended booking → 400 "此預約無法取消". |
| A9 CSRF Origin | FIXED | **FIXED** | Evil, `null`, suffix-host, other port, no Origin, text/plain → 403. Exact Origin → 200. Bearer without a cookie works. |
| A10 push allow-list | FIXED | **FIXED** | Member and coach subscribe accept only real push hosts on :443. |
| A11 ECPay CheckMacValue | FIXED | **FIXED** (own instance) | See "A11 details" below. |
| A12 payroll edges | PARTIAL | **FIXED** | Periods (F6), self-approval (F2), edits after APPROVED/PAID → 400. Fuzz of `overtime_rate 999999.99` was accepted (see the incident in §7). |
| A13 attendance | PARTIAL | **FIXED** | See F8 and F9. |
| A14 performance | PARTIAL | **FIXED** | See F2. Q3: HR can approve a review HR authored for someone else. |
| A15 phone dedupe | PARTIAL | **PARTIAL** | See F13. Staff create no longer requires a phone (decision 35). Lead conversion does (G9). |
| A17 no tokens or PII in logs | FIXED | **FIXED** | See "A17 details" below. |

### A11 details (own instance)

- An independent MAC implementation matches ECPay's published example (`6C51C9E6…`).
- Unsigned or tampered `TradeAmt` → `0|ErrorMessage=Invalid CheckMacValue`.
- These are validly signed but must not pay: TradeAmt 2999 ≠ 3000, `SimulatePaid=1`, `RtnCode=0`. Each replies `1|OK`, and the payment **stays PENDING** (verified in the DB).
- A valid callback → COMPLETED. A replay, or a new TradeNo → `1|OK`, no second credit, `paid_amount` unchanged (`own/a11.py`, `own/a11b.py`).

### A17 details (log grep)

Grep of `qa-stack/backend.log` (3053 lines) found:
- no Taiwanese mobile numbers (`09xxxxxxxx`, `886…`)
- no `@` emails
- no 6-digit OTP codes
- no `eyJhbGci`, `access_token`, `refresh_token` or `Bearer`
- no push endpoint URLs

Request logs contain paths only. One SQL error stack logs branch UUIDs as params (G6). The own-instance log has no CheckMacValue values.

## 3. Login lock (decision 36) and system settings: own instance only

### Lock behaviour

**Default settings, staff `manager.taipei@gym.com`:**
- Wrong passwords 1–4 → 401. The 5th → 403 `ACCOUNT_LOCKED` "帳號已鎖定 5 分鐘". DB: `failed_attempts 5`, `locked_until` = now + 4:59.
- During the lock, both the correct and a wrong password → 403 "帳號暫時鎖定". Same body, so **no validity leak**.
- A non-existent account → 401 (no lock simulated, so locked vs. non-existent is distinguishable: minor enumeration, G2).

**Per account, not per IP:**
- A correct admin login from the same IP right after → 200.
- The locked account from a fresh `X-Forwarded-For` → 403.
- The uppercase e-mail → 403.

**Settings are honoured:**
- With `maxLoginAttempts 3` and `lockoutMinutes 1`, staff, coach (`/api/coach/auth/login`) and member (`/api/member/auth/login`) all lock on the 3rd attempt for 1 minute.
- The member path also returns `attemptsRemaining` and `lockedUntil`. The member lock also applies to the phone identifier.

**Expiry:**
- After 62 s, one wrong attempt → 401 and the counter restarts at 1.
- Coach and member correct logins → 200.

**Unlock path:**
- Only expiry or a successful login clears the lock.
- Admin `POST /api/users/:id/reset-password` → 200, but the login is still 403 `ACCOUNT_LOCKED`.
- Deactivating and reactivating → still 403.
- There is no admin unlock (G2).

**Indefinite lockout:** after expiry the attacker relocks with N wrong attempts, and the victim's correct password → 403. See G2.

### System settings

| Probe | Result |
|---|---|
| mtc `PATCH /api/tenant/settings` | 403. The matrix shows VM, front desk, HR and marketing 403 too. |
| `passwordMinLength` 1, 7, 33, "8", 8.5, null | 400 |
| `lockoutMinutes` 0, 61 | 400 |
| `maxLoginAttempts` 2, 1000 | 400 |
| `sessionTimeout` 0, 29 | 400 |
| Unknown key, `__proto__` | 400 |
| Unknown group, `system:null`, `system:[1]` | 400 |
| Notification offsets duplicate, 0, or 4 values | 400 |
| `cancelBeforeHours 73` | 400 |
| `allowCrossBranchEntry "false"` (string) | 400 |
| Arbitrary top-level key `{"qaSecArbitrary":{"x":"y"}}` | **200, stored** (G10) |
| Invalid JSON body | **500** (G10) |

Settings are per tenant (`tenants.settings`, `tenantId` from the session). This was not separately probed with a second tenant on the own instance.

---

## 4. Route × role inventory (shared stack, `out/matrix.txt`)

How the cells were obtained:
- The **guard** is the route's `requireRole` (if any) followed by `staffPermissions`:
  - role allowlist for coach, staff, hr, marketing and vice_manager
  - job-title `permissions_config` for module checks
  - manager has no allowlist; admin bypasses all checks
- **Branch scope** comes from `staff-scope.ts` (`branchRoles` = manager, vice_manager, hr, staff, coach, marketing; admin is tenant-wide).
- Each cell is the observed result. `ok` means the guard passed: 200, or 400/404 from a dummy id or body.
- **DENY** = 403.
- `fd` = front desk (staff + FRONT title).
- `hr*` = HR with admin-granted customPermissions. **Plain HR with only the FRONT title is DENY on everything HR-specific.**
- `empty` = staff whose title has `permissions_config {}`.
- All non-admin roles are scoped to their own branch.

| Route | admin | mgr | vm | fd | hr* | mkt | empty |
|---|---|---|---|---|---|---|---|
| members GET / POST / PATCH | ok | ok | ok | ok | DENY | GET only | ok |
| members DELETE | ok | DENY | DENY | DENY | DENY | DENY | DENY |
| members export | ok | ok | ok | ok | DENY | ok (PII blanked) | ok |
| contracts GET / POST / signature / activate | ok | ok | ok | ok | DENY | DENY | ok |
| contracts PATCH / extend / pause | ok | ok | ok | DENY | DENY | DENY | **ok** |
| contracts cancel | ok | ok | DENY | DENY | DENY | DENY | **ok** |
| contracts transfer | ok | ok | DENY | DENY | DENY | DENY | DENY |
| contract-logs GET / POST | ok | ok | ok | ok | DENY | DENY | ok |
| payments GET / POST (incl. REFUND) / summary | ok | ok | ok | ok | DENY | DENY | ok |
| pdf contract / invoice | ok | ok | DENY | ok | DENY | DENY | ok |
| check-ins GET / POST | ok | ok | ok | ok | DENY | DENY | ok |
| classes GET | ok | ok | ok | ok | DENY | DENY | ok |
| classes POST / PATCH, schedules POST | ok | **DENY** | DENY | DENY | DENY | DENY | DENY |
| bookings GET / POST / cancel | ok | ok | ok | ok | DENY | DENY | ok |
| bookings attend | ok | ok | ok | DENY | DENY | DENY | DENY |
| leads GET / POST / PATCH | ok | ok | ok | ok | DENY | ok | ok |
| leads DELETE | ok | ok | DENY | **ok** | DENY | ok | ok |
| campaigns GET | ok | ok | DENY | DENY | DENY | ok | DENY |
| campaigns POST | ok | ok | DENY | DENY | DENY | **DENY** | DENY |
| campaigns DELETE | ok | DENY | DENY | DENY | DENY | DENY | DENY |
| coupons GET | ok | ok | DENY | ok | DENY | ok | ok |
| coupons POST | ok | ok | DENY | DENY | DENY | **DENY** | DENY |
| coupons use | ok | ok | DENY | DENY | DENY | ok | DENY |
| issue-reports PATCH | ok | ok | DENY | DENY | DENY | DENY | DENY |
| notifications GET | ok | ok | ok | ok | ok | ok | ok |
| notifications POST | ok | ok | DENY | DENY | DENY | DENY | DENY |
| dashboard overview / war-room / analytics | ok | ok | DENY | DENY | DENY | **DENY** | DENY |
| reports revenue | ok | ok | ok | **DENY** | DENY | **DENY** | DENY |
| files GET / PATCH | ok | ok | DENY | DENY | DENY | DENY | DENY |
| users GET / POST | ok | **DENY** | DENY | DENY | DENY | DENY | DENY |
| tenant GET / quota | ok | ok | DENY | ok | DENY | DENY | ok |
| tenant settings PATCH | ok | **DENY** | DENY | DENY | DENY | DENY | DENY |
| branches GET | ok | ok | ok | ok | DENY | ok | ok |
| branches POST | ok | DENY | DENY | DENY | DENY | DENY | DENY |
| branches PATCH (own) | ok | ok | DENY | DENY | DENY | DENY | DENY |
| employees GET | ok | ok | ok | ok | ok | DENY | ok |
| employees POST | ok | ok → **500 (G1)** | DENY | DENY | DENY | DENY | DENY |
| employees PATCH | ok | ok (**any same-branch employee incl. admins, G3**) | DENY | DENY | DENY | DENY | DENY |
| employees DELETE | ok | DENY | DENY | DENY | DENY | DENY | DENY |
| job-titles GET | ok | ok | DENY | ok | ok | DENY | ok |
| job-titles POST / PATCH / DELETE | ok | **DENY** | DENY | DENY | DENY | DENY | DENY |
| membership-plans GET | ok | ok | ok | ok | DENY | DENY | ok |
| membership-plans POST / PATCH | ok | **DENY** | DENY | DENY | DENY | DENY | DENY |
| payroll list / generate / PATCH / export | ok | ok (own branch, not self) | DENY | DENY | ok | DENY | DENY |
| payroll approve | ok | DENY | DENY | DENY | ok (not self) | DENY | DENY |
| payroll pay | ok | DENY | DENY | DENY | DENY | DENY | DENY |
| performance GET | ok | ok | ok | DENY | ok | DENY | DENY |
| performance POST | ok | ok | DENY | DENY | ok | DENY | DENY |
| performance approve | ok | DENY | DENY | DENY | ok (not self) | DENY | DENY |
| attendances GET / PATCH | ok | branch | own rows | own rows | branch | own rows | own rows |
| attendances DELETE | ok | ok (not self) | DENY | DENY | DENY | DENY | DENY |
| shift_schedules / employee_shifts GET | ok | ok | ok | ok | ok | ok | ok |
| shift_schedules / employee_shifts POST | ok | ok | DENY | DENY | DENY | DENY | DENY |
| leave_requests GET, own create | ok | ok | ok | ok | ok | ok | ok |
| leave approve own | n/a | **ok** (decision 31) | DENY | DENY | DENY | DENY | DENY |
| hr attendance-summary | ok | ok | DENY | DENY | ok | DENY | DENY |
| admin/tenants | DENY (super_admin only) | DENY | DENY | DENY | DENY | DENY | DENY |

Probes with case changes, `%2F` encoding, `/./`, `..` and `;` suffixes produced no bypass.

### Front-desk acceptance against the brief

- **CAN:**
  - members: read, create, edit, status; no delete
  - contracts: create, sign, activate
  - payments, check-in, bookings
- **CANNOT:**
  - employees write, users, settings, payroll: all 403
  - employees **read**: allowed, but without salaries

### Over-permission against PRD §2 and decisions 12, 13, 34, 40

1. **Front desk can export members** (`GET /api/members/export` → 200). The PRD matrix has 會員匯出 ❌ for 櫃檯.
2. **Front desk can delete leads** (`DELETE /api/leads/:id`). VM cannot.
3. **Front desk can refund** through `POST /api/payments type REFUND`. VM can too. It is capped, so it is a policy question, not a money hole (Q5).
4. **Front desk can set a member BANNED or SUSPENDED** (`PATCH /api/members/:id {"status":"BANNED"}` → 200). Q5.
5. **Manager can edit any same-branch employee, including the GM/admin and peer managers** (G3).
6. **Manager sees the GM/admin's salary** if the GM is attached to the branch (Q8).
7. **Empty job-title config = all modules** (G5).
8. **Front desk and VM can manually enter other-branch members** (G4).

### Under-permission against PRD §2 and decision 41 ("manager is the top authority")

1. Manager cannot:
   - create or edit classes, schedules or membership plans
   - create users
   - edit tenant settings or job titles
   - delete employees or campaigns
   - pay payroll or approve performance reviews

   Q4: is this intended under decision 41?
2. Manager employee create is broken (G1). So in practice a manager cannot onboard staff.
3. Marketing cannot create campaigns or coupons, or read reports or analytics. PRD marks these ✅ for 行銷.
4. Front desk cannot see reports at all. PRD: 個人業績 ✅.
5. VM cannot read contract PDFs or files.
6. Plain HR (no custom permissions) can do nothing HR-specific. This matches decision 33 ("HR unused"), but the PRD matrix still lists HR rights.

### Decision 40 vs CLAIMS-R4 "payroll writes restricted"

The code implements decision 40. mtp can, for TP employees:
- list, generate and export payroll
- PATCH a slip (e.g. hrtp's bonus 500000 → 200)

mtp cannot:
- approve or pay
- read anything with `branch_id=TC`: 403, or 404 for TC ids, including a mixed TP+TC batch rejected as a whole

The claim that payroll writes are restricted for managers is **false**. Decision 40 is satisfied.

---

## 5. New findings

### G1 — S2 — A manager cannot create an employee: every attempt → 500 (REPRODUCED, mtc and mtp, twice)

`routes/employees.ts:267`:

```ts
const employeeCode = `E${String(employeeCount + 1).padStart(5, '0')}`;
```

`employeeCount` is counted inside the caller's branch scope, but `employee_code` has a tenant-wide unique index. A branch-scoped caller therefore produces a code that already exists in another branch, and the insert fails.

```
mtc POST /api/employees '{"fullName":"QA-SEC-mgrcreate","branchId":"71fe4577-a171-4d40-a35d-d0367bb91fe4","jobTitleId":"1236194a-ddac-4f2d-abd0-cb1478e6fc01","employmentType":"FULL_TIME"}'
→ 500 {"success":false,"error":"伺服器錯誤"}
```

Admin succeeds, because its count is tenant-wide.

CODE-READ ONLY: once this works, a manager can pass any `jobTitleId` on **create**, including GM. Only PATCH restricts `jobTitleId` to admin. That is a latent escalation path to close together with the fix.

### G2 — S2 — Account lockout can be held indefinitely by anyone who knows an e-mail, and admin has no way to clear it (REPRODUCED, own instance)

- The counter is per account only (`services/login-policy.ts:16-24`, `routes/auth.ts:88-94`).
- An unauthenticated attacker sending 5 wrong passwords every 5 minutes keeps any staff (including `admin@gym.com`), coach or member account locked. That is about 1 request per minute, far below both the 30/min IP limiter and the 15/min account limiter.
- Admin reset-password and deactivate/reactivate do not clear `locked_until`. Only `routes/auth.ts:108`, `coach-auth.ts:268` and `member-auth.ts:324` (successful login) reset it.

```
for i in 1 2 3 4 5; do curl -s -H 'content-type: application/json' -d '{"email":"manager.taichung@gym.com","password":"wrong"}' http://localhost:8410/api/auth/login; done
→ 401 ×4, then 403 {"error":"帳號已鎖定 5 分鐘","code":"ACCOUNT_LOCKED"}
admin POST /api/users/<id>/reset-password '{"newPassword":"NewPass12345"}' → 200
curl … '{"email":"manager.taichung@gym.com","password":"NewPass12345"}' /api/auth/login → 403 ACCOUNT_LOCKED
(after expiry) 3 more wrong → locked again; victim's correct password → 403
```

Also, a locked account (403) is distinguishable from a non-existent one (401), which allows account enumeration.

Suggested direction (not prescriptive): clear the lock on admin reset and add an admin unlock. Consider an IP + account key, or a CAPTCHA, instead of a hard account lock.

### G3 — S2 — A manager can deactivate admins and peer managers through `PATCH /api/employees/:id` (REPRODUCED)

The role hierarchy is not checked on the employee record.

```
mtp PATCH /api/employees/167b766e-a9c3-41e2-9d03-bb8c25458036 '{"status":"RESIGNED"}'   # admin2's employee
→ 200
mtp PATCH /api/employees/c0becd11-a452-42a2-adb5-0e65dc07a35e '{"status":"RESIGNED"}'   # peer manager mgr2tp
→ 200; mgr2tp then gets 403 on every route until admin restores ACTIVE
```

mtp can also rename the admin's employee record. Both were restored afterwards. `jobTitleId` and `customPermissions` remain admin only (403).

### G4 — S3 — Front desk and VM can enter another branch's member by `memberId` without a QR, and the response includes that member's PII (REPRODUCED twice)

`routes/check-ins.ts:288` sets `restrictToBranch` only for `user.role === 'manager'`. Staff and vice_manager therefore search members tenant-wide.

```
fdtp POST /api/check-ins '{"memberId":"<TC member>","branchId":"4fabf054-d0e6-4125-b61e-0f54a315acb5"}' → 201 入場成功
vmtp POST /api/check-ins '{"memberId":"<another TC member>","branchId":"4fabf054-…"}' → 201
mtp  same → 404 會員不存在
```

The `data` returned includes the member's phone and email. This bypasses the personal-QR requirement for cross-branch entry, and it also ignores `allowCrossBranchEntry=false`.

### G5 — S3 — A job title with an empty `permissions_config` is fail-open (REPRODUCED twice)

`middleware/staff-permissions.ts` treats `{}` or `null` as "no policy", which means everything allowed. victimtp (staff, `QA-SEC-empty` title) did contract extend 365 days → 200 and cancel + refund 1500 → 200. The same calls as fdtp (FRONT title) → 403.

```
victimtp POST /api/contracts/<C>/extend '{"days":365,"reason":"QA-SEC"}' → 200
victimtp POST /api/contracts/<C>/cancel '{"reason":"QA-SEC","refund":{"amount":1500,"paymentMethod":"CASH"}}' → 200
```

This needs admin to create such a title, but the UI makes an empty title the natural default. Related: admin can create a second job title with code `COACH` (QA-SEC-dupcoach). Codes are not unique.

### G6 — S3 — SQL text and bound parameters leak in 500 responses to any staff role (REPRODUCED as fdtp and mkttc)

```
fdtp GET '/api/shift_schedules?branch_id=bad'
→ 500 {"error":"Failed query: select count(*) from \"shift_schedules\" where (\"shift_schedules\".\"branch_id\" in ($1, $2, …) … params: 4fabf054-…,71fe4577-…,…,published,draft,bad"}
fdtp GET '/api/employee_shifts?employee_id=bad&start_date=x' → 500 "Failed query: select \"employee_shifts\".\"id\", …"
```

The first leaks the full tenant branch-id list. Also:

```
GET '/api/check-ins?startDate=2026-99-99' → 500 {"details":"RangeError: Invalid time value"}
```

### G7 — S3 — Coach-app login looks up employees across all tenants; another tenant's admin can break a coach's login (REPRODUCED)

`routes/coach-auth.ts:155-170`: `select … from employees where email = ? or employee_code = ? limit 1` has no tenant filter and no ordering. Employee email is not unique across tenants. Employee codes (`E00001…`) are reused in every tenant, so logging in by `employee_code` is ambiguous by design.

```
admin PATCH /api/employees/<coachtp> '{"email":"qa-sec-coachtp@example.test"}'
coach login {"email":"qa-sec-coachtp@example.test","password":"QaSec12345"} → 200
t2admin POST /api/employees '{"fullName":"QA-SEC-t2-dup","branchId":"581000c2-…","jobTitleId":"<T2 title>","employmentType":"FULL_TIME","email":"qa-sec-coachtp@example.test"}' → 201
coach login (same) → 400 {"code":"NO_USER_ACCOUNT"}   (when the T2 row sorts first; physical order dependent)
```

So a tenant admin can lock another tenant's coach out of the coach app. If the T2 row had a user, the T2 password would be checked against the tenant-1 identity lookup. Its login would land in T2, so this is not cross-tenant access, but it is a confusing collision. I restored it: the T2 row's email is now NULL.

### G8 — S3 — `POST /api/users` and `PATCH /api/users/:id` reveal e-mails from other tenants and of the platform account (REPRODUCED)

`routes/users.ts:261,337` checks e-mail existence globally:

```
admin POST /api/users '{"email":"platform@gym.com","password":"…","role":"staff","employeeId":"<id>"}'
→ 400 {"error":"此電子郵件已被使用"}
```

The same happens for t2admin's e-mail. A tenant admin can enumerate other tenants' staff and the platform login.

### G9 — S3 — Decision 35 is broken for lead conversion (REPRODUCED)

`routes/leads.ts:431`:

```
fdtp POST /api/leads/<lead without phone>/convert '{}' → 400 {"error":"需要有效的電話號碼才能轉換為會員"}
```

Direct member create without a phone works.

### G10 — S4 — Unvalidated bodies and 500s on malformed input (REPRODUCED)

- `PATCH /api/tenant/settings` stores arbitrary top-level keys (`{"qaSecArbitrary":{"x":"y"}}` → 200 and persisted). Invalid JSON → 500.
- `PATCH /api/files/:id` accepts an array or number for `folder`. Invalid JSON → 500.
- 500s without SQL text (`out/fuzz.txt`):
  - `attendances?employee_id=notuuid`, and with bad limit or date
  - `payments?page=-5&limit=1e9`
  - `reports/member-growth?months=1e9`
  - `leave_balances` with a huge year
  - `POST contracts startDate 2026-02-30` or `"abc"`
  - `POST members birthday "abc"` or huge strings
  - `POST performance` with an over-long `review_period`
  - `POST notifications` with a garbage `expiresAt`
- Contracts GET accepts non-canonical UUIDs (uppercase, braces, no hyphens). This is harmless.

### G11 — S4 — Staff login confirms a coach account's password

Wrong password → 401; right password → 403 `COACH_APP_REQUIRED`. This is a password oracle without a session; it is rate limited and covered by the lock. A low-value fix: return 403 only after the lock and attempt accounting, or use the same 401.

---

## 6. Questions (owner intent)

- **Q1.** An admin can reset, re-email, demote and delete **another admin** (admin2, admin3 → 200). Is admin-on-admin intended, or should the tenant owner be protected?
- **Q2.** Four-eyes on payroll:
  - HR alone can raise another employee's bonus to 400000 and approve it; admin then pays.
  - A manager can raise HR's own slip bonus to 500000 (PATCH 200) and HR's peer then approves.

  Is a second approver needed for bonus changes above a threshold?
- **Q3.** HR may approve a performance review that HR itself authored for someone else. Intended?
- **Q4.** Decision 41 makes the manager the top authority, yet a manager cannot manage job titles, users, settings, classes or schedules, plans, or branch creation, and cannot delete employees. Can a store be run without an HQ admin?
- **Q5.** Front desk may refund (capped), export members, delete leads and ban members. Which of these does the owner want?
- **Q6.** Marketing cannot create campaigns or coupons or see reports or analytics (PRD ✅). Is this a deliberate reduction?
- **Q7.** After a full refund the contract stays ACTIVE and `payment_status PAID` with net 0 (paid_amount 1500, refunds 1500). Should a refund move it to UNPAID or PARTIAL, or force cancel?
- **Q8.** A manager sees the salary of the GM/admin employee attached to their branch. Should HQ staff be excluded from decision 12?
- **Q9.** Two peer managers in one branch can correct each other's attendance (24 h on a 1-second shift). Is this acceptable?
- **Q10.** A suspended member's app still gets a QR token (the desk then rejects it with 403). Should issuance be refused?
- **Q11.** Is the dev fallback QR secret acceptable on the QA stack? `CHECKIN_QR_SECRET` is unset, so tokens are forgeable there. Production refuses to start in that state.

## 7. Incidents, clean-up and what I left behind

### Incident 1: payroll fuzz on the shared DB (S-level for the run, now restored)

- My fuzz ran `admin POST /api/payroll/generate {"period":"2026-12","overtime_rate":999999.99}` on `gym_nexus_qa`.
- It inserted 8 salary rows and recalculated 20 PENDING 2026-12 slips, some belonging to other agents.
- Restoration:
  - Deleted the 8 rows created at 06:49:41.38.
  - Set `overtime_rate = NULL` on the 19 zero-hour rows.
  - Set QA-OPS-R4-員工甲 (`b4516544…`) to rate 200, overtime pay 400, net 47900.
- **The rate 200 is my best reconstruction, not a verified original value.** QA-OPS should re-check that slip.

### Incident 2: push subscription on a seed account

- I registered a push subscription for seed coach.chen (endpoint `https://fcm.googleapis.com/x`) and removed it again. The count is now 0.

### Incident 3: file metadata

- File `bd0261b2…` had its folder edited during the tests. It is restored to `contract-signatures`, with title null as before.

### Left on the shared DB (`gym_nexus_qa`, all tagged QA-SEC)

- Employees and users: fdtp, fdtc, vmtp, vmtc, hrtp, hrtc, mkttc, coachtp, mgr2tp, victimtp, victimtc (archived), admin2. All are active with the password above.
  - admin3 was deleted.
  - coachtp's employee now has e-mail `qa-sec-coachtp@example.test`.
- Tenant **QA-SEC-T2** (created via the platform API) with:
  - a branch inserted by SQL
  - user t2admin (SQL)
  - job title QA-SEC-T2-front
  - employee QA-SEC-t2-dup (e-mail NULLed)
  - member t2member
- Job titles in tenant 1: `QA-SEC-empty` (config `{}`, gives full access, G5) and `QA-SEC-dupcoach` (code COACH). **Delete or deactivate these if other agents' role tests could pick them up.**
- Members, contracts, payments and refunds named `QA-SEC-*`. This includes:
  - ref*, refc*, refst, a3-*, a7, xb-tc*, empty1, empty2, mA, mB, tcmember, ph0–ph15, phedit, nophone*, fz*
  - leads `QA-SEC-lead*`
  - check-ins, bookings, contract logs
  - QA-SEC notifications (TP)
- Class session `b8a31d81-8b30-4059-be11-abc9dd38dad0` (room `QA-SEC`, today 15:09 Taipei), now cancelled by the coach.
- Legacy file row `b486c211…` (NULL branch, inserted by SQL).
- Seed accounts and seed job titles were not modified. The seed manager's employee status change was on mgr2tp (mine), not a seed manager. admin2 was restored.

### Own instance

- The backend on :8410 (PID 94217 and child 94222) is **stopped**; health check fails.
- DB `gym_nexus_r4_sec` is **left in place** for re-checks. Its settings are `maxLoginAttempts 3`, `lockoutMinutes 1` and an extra `qaSecArbitrary` key. Its seed passwords were changed: `manager.taichung` is `NewPass12345`. Drop it with `DROP DATABASE gym_nexus_r4_sec` when it is no longer needed.

## 8. Not tested

- The real ECPay or LINE Pay sandbox (only local signature checks).
- An R2 bucket (Postgres file storage only).
- Production `NODE_ENV` startup.
- OAuth providers (no staff OAuth exists; member OAuth was not re-tested this round).
- Settings tenant isolation with a second tenant on the own instance.
- The lock under `TRUST_PROXY=1` with spoofed IPs on this round (r3 A5 covered the limiter).
- The frontend rendering of stored `<script>` (code-read only).
- The coach-app API role matrix beyond login and cancel.
- vice_manager on performance write beyond create.
- Marketing in TP. The coach staff role is refused at login, so it is not in the matrix.
- Concurrency of payroll generate and approve.
- The member self-service phone edit (only staff create and edit and search were fuzzed).
