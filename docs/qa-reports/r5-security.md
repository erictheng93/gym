# R5 security and money-flow acceptance: Hono API (re-attack after the R4 fix round)

- Auditor: R5 security agent. Date: 2026-12-09 (Taipei evening).
- Code: SNAPSHOT `/private/tmp/claude-501/s/467711425742/scratchpad/snapshot/gym`. All line numbers are snapshot line numbers.
- Own instance: `:8510`, DB `gym_nexus_r5_sec` (fresh `db:push` + `db:seed` from the snapshot). All payroll, lockout, settings, job-title, user-management, refund and fuzz tests ran here. The instance is now stopped.
- Shared stack (`:8256`, `gym_nexus_qa`): read-only confirmation only (one admin login, see §8).
- Scripts and raw output: `/private/tmp/claude-501/s/467711425742/scratchpad/r5-security/` (`t*.py`, `repro2.sh`, `matrix5.py`, `fuzz5.py`, results in `out/*.txt`).
- Evidence labels: REPRODUCED (twice) / SEEN ONCE / CODE-READ ONLY.

## How the reproductions are written

`r5-security/api.sh WHO METHOD PATH [JSON]` sends:

```
curl -s -X METHOD -H 'Origin: http://localhost:3201' -H "Cookie: gym_session=$(cat ck/WHO.sess)" \
     -H 'content-type: application/json' --data-binary 'JSON' http://localhost:8510PATH
```

Below this is shortened to `WHO METHOD PATH BODY → status body`. Logins: `POST /api/auth/login {"email","password"}`.

### Accounts (own instance, tenant `gym-nexus`)

| Key | Role | Title (level) | Branch |
|---|---|---|---|
| admin | admin (seed) | GM (100) | TP |
| admin2 | admin | GM | TP |
| mtp / mtc | manager (seed) | MGR (80) | TP / TC |
| mgr2tp | manager | MGR | TP |
| vmtp, vmtc | vice_manager | AMGR (70) | TP, TC |
| fdtp, fdtc | staff (front desk) | FRONT (30) | TP, TC |
| hrtp | hr | FRONT + `customPermissions {hr:{read,create,update},employees:{read}}` | TP |
| mkttp | marketing | FRONT | TP |
| coachtp | coach | COACH | TP |
| emptp | staff | `QAEMPTY` (config `{}`) | TP |
| t2admin | admin of tenant `qa-sec-t2` (created by the platform API; user inserted by SQL) | — | T2 HQ |

QA-SEC accounts use `qa-sec-<key>@example.test` / `<test-password>`. IDs are in `r5-security/ids.env`.
TP = `8bc9128e-9f0b-47c6-bf93-6f011d3a3b17`, TC = `0aa907a9-931b-4e0a-a0e9-dc2d080a283b`.

---

## 1. Verdicts

| # | R4 issue / decision | R5 verdict | Evidence (command → response) |
|---|---|---|---|
| G1 | Manager employee create → 500 | **FIXED** (REPRODUCED). New escalation path: **H1** | `mtp POST /api/employees {"fullName":"QA-SEC-g1a","branchId":TP,"jobTitleId":FRONT,"employmentType":"FULL_TIME"}` → 201; same for mtc in TC → 201. 10 mtp + 10 mtc + 5 admin creates in parallel → 25×201, 25 distinct codes, no duplicate `(tenant_id, employee_code)` in the DB (advisory lock, `routes/employees.ts:276-283`). Title GM or MGR → 403 "只能建立較低職級的員工"; other branch → 403; `basicSalary` → 403. |
| G2 | Lock held forever by anyone; no admin unlock; 403 vs 401 enumeration | **FIXED** (REPRODUCED). Trade-off: **H7** | See §3. Lock key = account + password hash + client address (`services/login-policy.ts:39`). Locked and non-existent accounts both → 401 with the same body for staff, member and coach. A victim on another address logs in (200). Admin reset unlocks. |
| G3 | Manager can RESIGN admins and peer managers | **PARTIAL** (REPRODUCED). Bypass: **H2** | `/api/employees` is fixed: mtp PATCH status on admin, admin2, mgr2tp, hrtp → 403. But `/api/users` lets mtp re-email, reset, demote, deactivate and delete the peer manager mgr2tp (H2). |
| G4 | Front desk / VM enter other-branch member manually, PII returned | **FIXED** (REPRODUCED) | fdtp, vmtp, mtp `POST /api/check-ins {"memberId":<TC member>,"branchId":TP}` → 404 `{"error":"會員不存在"}` (no PII). Search by the TC code or phone → 0 hits. QR with `allowCrossBranchEntry=false` → 404; `true` → 201 (body has id, code, name and status only; no phone or e-mail). Replay → 409 `QR_REPLAY`, at the same desk or by another user. iat −60 s → `QR_EXPIRED`. Future iat → `INVALID_QR`. Wrong secret → `INVALID_QR`. Other tenant → `QR_WRONG_TENANT`. COUNT_BASED credits stayed at 10. |
| G5 | Empty job-title config = full access | **PARTIAL** (REPRODUCED) | Fails closed for the module-gated resources: `{}`, `{"members":{}}`, `"true"`, `1`, `{"members":true}`, unknown keys, `__proto__`, and DB-level `[]` / `"x"` → members, contracts and payments 403. `null` and `[]` → 400. customPermissions `{}` → everything denied; `null` → falls back to the title. **Still open:** leads, coupons, notifications, attendance and shifts are not gated by the config (`middleware/staff-permissions.ts:42`). emptp still lists leads (200) and passes the guard on `DELETE /api/leads/:id`. Non-boolean values are stored without an error. Duplicate title code `COACH` is still accepted (201). |
| G6 | SQL text and bound params in 500 bodies | **PARTIAL** (REPRODUCED, also on the shared stack) | `shift_schedules` and `employee_shifts` are fixed. Still leaking to front desk: `GET /api/pdf/contracts/bad/pdf`, `/api/pdf/invoices/bad/pdf` (query text plus **tenant id and branch id** as params) and `GET /api/check-ins?memberId=bad` (`details: String(error)`, `routes/check-ins.ts:223`). See **H6**. |
| G7 | Coach login looks up across tenants | **FIXED** (REPRODUCED) | Lookup is scoped by `tenantSlug`, defaulting to `TENANT_SLUG \|\| 'gym-nexus'` (`routes/coach-auth.ts:153-158`). t2admin created a T2 coach with e-mail `coach.chen@gym.com` → tenant-1 coach.chen still → 200. The T2 coach → 200 only with `tenantSlug:"qa-sec-t2"`. The T2 coach's employee code `E00003` (the same code as tenant-1 vmtp) without a slug → 401. Residual inside one tenant: **H12**. |
| G8 | E-mail existence across tenants / platform | **FIXED** (REPRODUCED) | t2admin `POST /api/users` with `admin@gym.com`, `platform@gym.com`, `coach.chen@gym.com` → 201 (no oracle). Uniqueness is now per tenant (`users_tenant_email`, migration 0021). The platform and tenant-1 logins still → 200. t2admin on tenant-1 user or employee ids: GET, PATCH, reset and DELETE → 404 or 400. |
| G9 | Lead conversion needs a phone | **FIXED** (REPRODUCED) | Lead with no phone → convert 200. Lead `+8860933444555` → stored `0933444555`, convert 200. Duplicate phone → 409. |
| G10 | Unvalidated bodies / 500s | **NOT FIXED** (REPRODUCED) | **H9**: settings still store arbitrary top-level keys, and invalid JSON → 500. Files PATCH still stores `folder: 5` and `title: "[object Object]"`. New: `PATCH /api/job-titles/:id {}` → 500. |
| G11 | Staff login confirms a coach's password | **NOT FIXED** (REPRODUCED, low value) | `coach.lin` staff login: wrong → 401, right → 403 `COACH_APP_REQUIRED`. The same password works on the coach app, so the oracle adds little. The same pattern appears on coach login of a non-coach (403 `COACH_REQUIRED`) and for banned members. |
| F13 | Phone forms bypass dedupe | **FIXED** (REPRODUCED) | Base `0911777822`. These all → 409: `+886…`, `886…`, `+8860…`, `00886…`, `008860…`, spaces, dashes, parentheses, tab, `+886 0911 777 822`, and another branch. `+8869117778220` (11 digits), full-width digits and NBSP → 400. Edit to a variant → 409. Search finds the member under every variant. Member password login works with every form. Member self-service: `PUT /me {phone}` → 400 `PHONE_VERIFICATION_REQUIRED`; `/me/phone/otp` with a taken number → 409. Minor: **H11**. |
| F15 | Zero / sub-cent payments | **FIXED** (REPRODUCED) | INCOME `0`, `0.004`, `0.005`, `-1`, `1e9`, `"abc"`, `""`, `"NaN"`, `"Infinity"`, `100.005` → 400. `0.01` → 201. DB `CHECK payments_amount_valid` (migration 0022). Minor: `"0x10"` → 16 and `"1e1"` → 10 are accepted (**H10**). Refunds: see D44. |
| D42 | Manager approves / pays own branch payroll incl. own slip, with a record | **IMPLEMENTED** (REPRODUCED). Question **Q2** | See §4. |
| D43 | Manager administers classes, schedules, plans, users, settings, job titles | **PARTLY**: users only | mtp: `/api/users` → 200 (scoped to own branch, not admins, not unlinked). But: `PATCH /api/tenant/settings` → 403 (`routes/tenant.ts:227` admin only). Job-title POST / PATCH / DELETE → 403 (`routes/job-titles.ts:82,98,121` admin only). Classes, schedules and plan POST / PATCH → 403: the routes allow manager (`membership-plans.ts:138,172`), but the seed MGR title config has `plans:{read}` and `classes:{read}` only, and only an admin can change a title. A gym without an admin cannot get there. The users part has holes: H1, H2. |
| D44 | Full refund → contract CANCELLED + payment REFUNDED, stop entry/booking | **NOT IMPLEMENTED** (REPRODUCED ×3) | `mtp POST /api/payments {…"amount":1500,"paymentType":"REFUND"}` on a fully paid 1500 contract → 201. The contract stays **ACTIVE / PAID / paid_amount 1500**. `fdtp POST /api/check-ins` for that member → 201 "入場成功". `recalculateContractPayment` never sets CANCELLED or REFUNDED (`services/contract-payment.ts:14,93-99`). Partial 500 → ACTIVE (correct by accident). 10 concurrent refunds of 600 on net 1500 → `[201,201,400×8]`, refunds total 1200 (cap holds). Refund on CANCELLED → 400. A cancelled contract cannot be reactivated: activate, resume and renew → 400; `PATCH {"status":"ACTIVE"}` → 200 but the status is unchanged. |
| D45 | Admin-on-admin allowed; no self delete/demote; keep ≥1 top-authority account | **PARTLY** (REPRODUCED). See **H3** | Admin → admin2: demote, promote, reset, deactivate, delete → 200 (correct). Self-delete → 400; self-deactivate → 400. **Self-demote → 200**, including the **last** admin (tenant admins 1 → 0, twice). Two admins demoting each other concurrently → both 200, **0 admins**. Admin archiving their own employee → own account `is_active=false`, next login 401. Self-unlink → 200. No code defines "top authority": a grep for last-admin logic finds nothing. |
| D46 | Front desk loses export / lead delete / refund / suspend-ban | **NOT IMPLEMENTED** (REPRODUCED) | fdtp: `GET /api/members/export` → 200 CSV (name, phone, e-mail). xlsx → 200. `DELETE /api/leads/:id` → 200. `POST /api/payments` REFUND → 201 (full 1500 refund → 201). `PATCH /api/members/:id {"status":"BANNED"}` and `SUSPENDED` → 200. Alternatives: `GET /api/leads/export`, `/api/contracts/export`, `/api/payments/export` → 200. Contract cancel-with-refund → 403 (already so in R4). vmtp: REFUND → 201, BANNED → 200 (Q5). mkttp: lead DELETE → 200 (Q6). |

---

## 2. New findings

### H1 — S1 — A manager can mint an account with more permissions than their own (REPRODUCED twice)

There are two scales for title levels:
- `createJobTitleSchema` caps `level` at **0–10** (`routes/job-titles.ts:19`).
- The seed titles use **10–100** (GM 100, MGR 80, FRONT 30).

Every title an admin creates through the API therefore ranks **below** every seed title. The employee-create check `actorLevel <= title.level` (`routes/employees.ts:271`) then lets a manager (80) assign any admin-made title. `/api/users` lets the manager give that employee the role `manager`. The new account gets the title's `permissions_config`, which can exceed the manager's own MGR config.

```
admin POST /api/job-titles {"code":"QAFULL","name":"QA-SEC-owner","level":10,"permissionsConfig":<GM config>}        → 201   (level 11 → 400)
mtp   POST /api/employees  {"fullName":"QA-SEC-minted","branchId":TP,"jobTitleId":<QAFULL>,"employmentType":"FULL_TIME"} → 201
mtp   POST /api/users      {"email":"qa-sec-minted@example.test","password":"<test-password>","role":"manager","employeeId":<emp>} → 201
mtp    POST /api/membership-plans {"name":"QA-SEC-plan","code":"QASEC1","planType":"TIME_BASED","durationMonths":1,"price":100} → 403 權限不足
minted POST /api/membership-plans (same)                                                                               → 201
minted DELETE /api/members/<nil uuid>  → 404 (passes the guard; mtp → 403)
```

- `role:"admin"` is refused (403 "只能管理本店員工帳號").
- The gap is title-based: any title an admin ever creates with broad permissions is handed out by every manager.
- Fix direction: put titles on one level scale, and compare permission sets instead of (or as well as) levels.

### H2 — S1 — A manager can take over, demote, deactivate or delete a peer manager through `/api/users` (REPRODUCED twice)

`tenantStaff` scopes a manager to users linked to employees of their branch, excluding only `role='admin'` (`routes/users.ts:123-127`). Peer managers, hr and vice_manager accounts are inside that scope. The employee-route protection used for G3 (`routes/employees.ts:326-336`) is not applied here.

```
mtp PATCH /api/users/<mgr2tp> {"email":"qa-sec-hijack2@example.test"}          → 200
mtp POST  /api/users/<mgr2tp>/reset-password {"newPassword":"<test-password>"}      → 200
curl -d '{"email":"qa-sec-hijack2@example.test","password":"<test-password>"}' :8510/api/auth/login → 200
mtp PATCH /api/users/<mgr2tp> {"isActive":false}                                → 200
mtp PATCH /api/users/<mgr2tp> {"role":"staff"}                                  → 200
mtp PATCH /api/users/<fdtp> {"role":"manager"}                                  → 200 (any branch staff can be made a manager)
```

- Admin, other-branch, platform and unlinked accounts are correctly 404 / 403.
- A manager can also demote themselves (`PATCH /api/users/<self> {"role":"hr"}` → 200; the session is then 403 everywhere).
- A manager can set their own employee to RESIGNED (`PATCH /api/employees/<self> {"status":"RESIGNED"}` → 200, then locked out).

### H3 — S2 — Decision 45 safeguards are missing: self-demotion, last admin, race (REPRODUCED twice)

```
# only one admin left in tenant gym-nexus
admin PATCH /api/users/<self> {"role":"manager"}   → 200 ; tenant admins 1 → 0
# two admins, simultaneously
admin  PATCH /api/users/<admin2> {"role":"staff"}  → 200
admin2 PATCH /api/users/<admin>  {"role":"staff"}  → 200 ; tenant admins → 0
admin DELETE /api/employees/<own employee>          → 200 "員工已封存" ; own users.is_active=false ; next login 401
admin PATCH /api/users/<self> {"employeeId":null}  → 200
```

- `routes/users.ts:312-315` blocks only self-`isActive:false`, and `:375` blocks only self-delete.
- Nothing counts the remaining admins. Nothing guards role changes against self. `DELETE /api/employees` (`routes/employees.ts:370-400`) does not check `id === user.employeeId`.
- A gym with only managers is not protected either: managers can demote each other and themselves (H2).
- Side note: setting an admin's employee to RESIGNED has no effect on that admin, because admin skips the status check in `staff-permissions.ts:29`. Q7.

### H4 — S2 — Decision 46 not implemented: front desk still exports, deletes leads, refunds and bans (REPRODUCED twice)

See the D46 verdict row. No role check exists in:
- `routes/members.ts:203` (export) and `:326` (PATCH status)
- `routes/leads.ts:492` (DELETE)
- `routes/payments.ts:422-466` (REFUND)

FRONT's seed config has `payments.create`, and REFUND is just `paymentType`.

```
fdtp GET /api/members/export → 200 "﻿會員編號,會員姓名,電話,Email,…"
fdtp PATCH /api/members/<M> {"status":"BANNED"} → 200
fdtp POST /api/payments {"memberId":M,"contractId":C,"branchId":TP,"amount":1500,"paymentMethod":"CASH","paymentType":"REFUND"} → 201
fdtp DELETE /api/leads/<L> → 200 "潛在客戶已刪除"
```

### H5 — S2 — Decision 44 not implemented: a fully refunded contract stays ACTIVE / PAID and still admits the member (REPRODUCED 3×)

See the D44 verdict row. `payment_status` cannot become `REFUNDED`: the type excludes it (`services/contract-payment.ts:14`). Bookings were not cancelled because the contract never changes.

```
mtp POST /api/payments {…"amount":1500,"paymentType":"REFUND"} → 201 ; contract ACTIVE/PAID/paid=1500.00
fdtp POST /api/check-ins {"memberId":M,"branchId":TP} → 201 "入場成功"
```

### H6 — S3 — SQL text, tenant id and branch ids still returned in 500 bodies; the PDF error returns a server path (REPRODUCED, own instance and shared stack)

```
fdtp GET /api/pdf/contracts/bad/pdf  → 500 {"error":"Failed query: select \"contract_no\", … from \"contracts\" where (… \"tenant_id\" = $2 and \"branch_id\" in ($3)) limit $4\nparams: bad,51d489a4-…,8bc9128e-…,1"}
fdtp GET /api/pdf/invoices/bad/pdf   → 500 (same, payments table)
fdtp GET '/api/check-ins?memberId=bad' → 500 {"error":"查詢入場紀錄失敗","details":"Error: Failed query: select … from \"check_ins\" left join \"members\" …"}
GET '/api/check-ins?startDate=2026-99-99' → 500 {"details":"RangeError: Invalid time value"}
```

- Sources: `routes/pdf.ts:32,58` return `result.error` verbatim, and `routes/check-ins.ts:223` returns `String(error)`.
- Without Chrome (`PUPPETEER_EXECUTABLE_PATH=/nonexistent/chrome`), an unsigned contract PDF and an invoice PDF → 500 `{"error":"Browser was not found at the configured executablePath (/nonexistent/chrome)"}`. A signed contract with an archived PDF still → 200.

### H7 — S3 — Per-source locking no longer bounds distributed guessing against one account (REPRODUCED, own instance)

- The lock row and `accountLoginLimiter` are both keyed by client address plus account (`services/login-policy.ts:39`, `middleware/rate-limiter.ts:144`).
- Each new address gets a fresh `maxLoginAttempts−1` guesses per lock window. Nothing caps one account across addresses.
- With `TRUST_PROXY=1` and the API reachable directly, the address is client-chosen:

```
25 × POST /api/auth/login {"email":"qa-sec-fdtc@example.test","password":"<test-password>"} with X-Forwarded-For 198.51.100.1…25 → all 401, max attempts per row = 1
same with the correct password from XFF 198.51.100.200 → 200
5 wrong with XFF 192.0.2.55, then the victim from 192.0.2.55 → 401 (attacker can lock a chosen address)
proxy-appended form "192.0.2.99, 203.0.113.1": only the right-most entry counts; victim at 192.0.2.99 → 200
```

- Behind the documented Cloudflare chain (`TRUST_PROXY=1`, right-most entry appended by the edge), an attacker needs real addresses, e.g. a botnet or an IPv6 range.
- Without `TRUST_PROXY` (127.0.0.1 vs ::1 on the own instance), the second source is unaffected (200) and spoofed XFF is ignored.
- Severity is a trade-off against G2 (Q3).

### H8 — S3 — Another tenant can block a member's OTP login when the member app has no `TENANT_SLUG` (SEEN ONCE)

The member app defaults `tenantSlug` to `''` (`frontend/apps/member-app/nuxt.config.ts:87`). The OTP lookup without a slug refuses duplicates across tenants.

```
t2admin POST /api/members {"fullName":"QA-SEC-t2member","branchId":B2,"phone":"0911111111","email":"member1@example.com"} → 201
POST /api/member/otp/verify {"type":"email","identifier":"member1@example.com","code":<code>} → 409 MULTIPLE_ACCOUNTS
```

Password login is unaffected unless both passwords match. Deploying with `TENANT_SLUG` avoids it.

### H9 — S3 — Malformed bodies still stored or turned into 500s (G10 residue, REPRODUCED)

```
admin PATCH /api/tenant/settings {"qaSecArbitrary":{"x":"y"}} → 200, stored (settings ? 'qaSecArbitrary' = t)
admin PATCH /api/tenant/settings '{bad' → 500 "更新設定失敗"
admin PATCH /api/files/<id> {"folder":5} → 200 ; {"title":{"a":1}} → 200, row title "[object Object]" ; '{bad' → 500
admin PATCH /api/job-titles/<id> {} → 500 "伺服器錯誤"   (also on the shared stack with {"title":{}})
admin POST /api/membership-plans {…"price":-100} → 201 (negative plan price) ; {"price":"1e20"} → 500
```

Other 500s from `fuzz5.py`, all without SQL text:
- `attendances` with a bad limit, date, uuid or branch
- `payments?page=-5&limit=1e9`
- `reports/member-growth?months=1e9`
- `leave_balances` with a huge year
- `users?page=-1&limit=abc`
- `POST contracts` with startDate `2026-02-30` or `"abc"`
- `POST members` with birthday `"abc"` or `2026-02-30`
- `POST performance` with an over-long period
- `POST notifications` with a garbage `expiresAt`
- `POST employees` with hireDate `2026-02-30` or basicSalary `1e20`

`POST /api/contracts` with endDate `9999-99-99` → 201: the endDate is ignored and computed from the plan.

### H10 — S4 — Amount strings are parsed with `Number()`, so hex and exponent forms are accepted (REPRODUCED once)

`paymentAmountSchema` (`api-contracts/admin-writes.ts:3`):

```
fdtp POST /api/payments {…"amount":"0x10"} → 201, amount 16.00 ; "1e1" → 10.00 ; " 50 " → 50.00
```

### H11 — S4 — Contact-phone rules accept 12-digit `09…` strings (REPRODUCED once)

`POST /api/members {"phone":"091200011122"}` → 201, stored as is. A wrong Taiwan mobile number is not rejected. This does not bypass dedupe.

### H12 — S4 — Inside one tenant, a manager can break a coach's e-mail login (SEEN ONCE)

```
mtp POST /api/employees {"fullName":"QA-SEC-dupchen","branchId":TP,"jobTitleId":FRONT,…,"email":"coach.chen@gym.com"} → 201
mtp POST /api/users {"email":"qa-sec-dupchen@example.test",…,"employeeId":<dup>} → 201
coach login {"email":"coach.chen@gym.com","password":"<test-password>"} → 401 ; {"employee_code":"EMP004",…} → 200
```

Employee e-mails are not unique, and the coach lookup refuses ambiguous matches (`routes/coach-auth.ts:153-159`).

### H13 — S4 — Contract export labels a paid contract "已發放" (payroll wording) (SEEN ONCE)

`GET /api/contracts/export` → `…,1500,已發放`. The other statuses read "未付款".

---

## 3. Login lock (G2) detail, own instance, production rate limits

| Probe | Result |
|---|---|
| `manager.taichung`, 6 wrong from 127.0.0.1 | 401 ×6. Row `attempts 5`, `locked_until` = now + 5 min. |
| Correct password during the lock, same source | 401 with the same body as a wrong password |
| Non-existent account | 401, same body |
| Correct password from `::1` (another source) | **200** |
| Spoofed XFF with `TRUST_PROXY` unset | Ignored (401) |
| Uppercase e-mail | Same lock (401) |
| Admin `reset-password`, then the new password from the locked source | **200** (the key includes the password hash) |
| Member `member2@example.com` | 6 wrong → 401. Correct by e-mail or phone during the lock → 401. From `::1` → 200. Non-existent → 401. |
| Coach `coach.huang` | Same pattern (401 / 401 / 200) |
| Settings `maxLoginAttempts 3`, `lockoutMinutes 1` | Staff, member and coach: 3 wrong, then the correct password → 401 |
| `TRUST_PROXY=1` | See H7 |

The member login schema rejects passwords shorter than 8 at login time ("密碼至少 8 個字元" → 400, before any lookup). Q9.

## 4. Payroll (decision 42) detail, own instance

- `mtp POST /api/payroll/generate {"period":"2026-12","branch_id":TP}` → 200.
- `mtp … "branch_id":TC` → 403.

| Probe | Result |
|---|---|
| mtp pay own PENDING slip | 400 "只能標記已核准的記錄為已發放" |
| mtp PATCH own slip | 403 "不可調整自己的薪資" |
| **mgr2tp PATCH mtp's slip `{"bonus":500000}`** | **200** |
| hrtp approve own | 403. `batch-approve [own, fdtp]` → `approved_count 1` (own skipped silently) |
| vmtp / fdtp approve own | 403 (role) |
| mtc approve TP slip | 404. mtc batch on TP ids → `approved_count 0`. mtc pay TP slip → 404. |
| mtp `batch-approve [own, vm, mgr2tp, TC slip]` | `approved_count 3` (TC excluded). Own slip APPROVED with **bonus 500000.00**. |
| Audit columns after approve and pay | `approved_by` (employee), `approved_by_user_id`, `approved_at`, `paid_by`, `paid_by_user_id`, `paid_at` all set |
| PATCH after APPROVED (incl. audit-looking keys) | 400 |
| 5 concurrent pays of own slip | `[200, 400×4]`. Pay again → 400. |
| hrtp pay | 403 |
| Delete slip | 403 (no route for non-admin) |
| Regenerate after PAID | PAID row untouched (`setWhere status='PENDING'`) |

What is recorded: approver and payer (employee and user) plus times, in columns on the row.
- No route writes them other than approve and pay.
- No API edits or deletes them.
- **Not recorded:** who generated a slip, or who changed bonus, commission, deductions or overtime (`updated_at` only). See Q2.
- Admin's own slip is excluded from admin's batch approval (`approved_count 0`).

## 5. Route × role matrix (own instance, `out/matrix.txt`) and diff against R4

**Method:**
- Every route was called with a nil UUID or an empty body.
- `ok` = the guard passed (200, or 400/404 from validation or lookup). `DENY` = 403.
- Columns:
  - admin, mgr (mtp), vm (vmtp), fd (fdtp)
  - hr* (hrtp with custom hr permissions)
  - mkt (mkttp)
  - empty (emptp, title config `{}`)
- **coach**: role `coach` and COACH-title staff are refused at staff login (403 `COACH_APP_REQUIRED`). Their coach-app JWT → 401 on staff routes. Coach has no admin-web cells, unchanged from R4.

**Cells that changed since R4:**

| Route | Role | R4 | R5 | Intended? |
|---|---|---|---|---|
| members GET/POST/PATCH, export | empty | ok | DENY | Yes (G5) |
| contracts GET/POST/PATCH/extend/pause/cancel/activate/signature/export, contract-logs | empty | ok | DENY | Yes (G5) |
| payments GET/POST/summary/export, pdf | empty | ok | DENY | Yes (G5) |
| check-ins, classes GET, bookings GET/POST/cancel | empty | ok | DENY | Yes (G5) |
| branches GET, employees GET, job-titles GET, plans GET, tenant GET/quota | empty | ok | DENY | Yes (G5) |
| employees POST | mgr | 500 | ok (lower titles only) | Yes (G1) |
| employees PATCH | mgr | ok (anyone in branch) | ok (lower level, non-protected only) | Yes (G3) |
| users GET/POST/PATCH/reset/DELETE | mgr | DENY | ok (own-branch linked non-admins) | Yes (D43). Holes: H1, H2 |
| payroll approve, batch-approve, pay | mgr | DENY | ok (incl. own slip) | Yes (D42) |
| job-titles PATCH `{}` | admin | ok | 500 | No (H9) |

**Unchanged although a decision asks for a change:**

| Route | Role | Cell | Decision |
|---|---|---|---|
| members export | fd | ok | D46 says no |
| members PATCH status BANNED/SUSPENDED | fd | ok | D46 says no |
| leads DELETE | fd | ok | D46 says no |
| payments REFUND | fd | ok | D46 says no |
| tenant settings PATCH | mgr | DENY | D43 says yes |
| job-titles POST/PATCH/DELETE | mgr | DENY | D43 says yes |
| classes POST/PATCH, schedules POST | mgr | DENY | D43 says yes |
| membership-plans POST/PATCH | mgr | DENY (title config) | D43 says yes |

**Remaining over-permission (PRD §2 and decisions):**
1. The front desk's four D46 rights (H4). The front desk can also export leads, contracts and payments.
2. Manager over peer managers, and over themselves, via `/api/users` (H2, H3). Manager minting stronger accounts (H1).
3. vice_manager can refund and ban members (Q5).
4. Marketing can delete leads (Q6).
5. An empty-config title still reaches leads and coupons (G5).
6. The manager still sees the GM's salary (`basicSalary 90000.00`) and the GM's payroll slip (R4 Q8).

**Remaining under-permission:**
1. D43: settings, job titles, classes and schedules, plans (manager).
2. Manager cannot approve performance reviews, delete employees or campaigns, or create branches.
3. Marketing cannot create campaigns or coupons, or read reports.
4. Front desk has no reports. VM cannot read PDFs or files.

All are unchanged from R4.

## 6. Regression of earlier fixes (own instance)

| Item | Result |
|---|---|
| F1 platform account | admin GET / reset / PATCH role / PATCH isActive / DELETE on the platform id → 404. Create `role:"super_admin"` → 400. mtp → 404. |
| F2 self-approval | hrtp self-review create → 403 "不可考核自己". hrtp approving a review about self → 403. Payroll: §4. |
| F3 refund cap + race | 10 × 600 on net 1500 → 2×201. 5 refunds + 3 cancel-with-refund of 400 on net 400 → exactly one success (refund 201, others 400). |
| F4 notifications | mtc → TP member → 400. mtc → TP branch → 400 "無效的分店". |
| F10 files | mtc GET or DELETE a TP file → 404. fdtp `/api/files` → 403. |
| F11 coach staff login | `COACH_APP_REQUIRED` 403. A coach JWT as Bearer, as the `gym_session` cookie, or to `/api/auth/refresh` → 401. |
| CSRF | Evil, `null`, suffix host, other port, missing Origin, and `text/plain` with evil Origin → 403 |
| Push allow-list | Evil host, http, :8443, 169.254.169.254, suffix host → 400 |
| ECPay | Unsigned and tampered → `0\|ErrorMessage=Invalid CheckMacValue`. A valid MAC for an unknown trade → `1\|OK`, nothing changed. The webhook code is unchanged since R4's full test. |
| Logs | `qa-stack/backend.log` (689 lines): no mobiles, e-mails, JWT / Bearer / session tokens, OTP codes or push endpoints. The own-instance log has the same result; one "mobile" match is inside an ECPay TradeNo. SQL error stacks with branch-id params are logged server-side only. |

## 7. CodeQL alerts #30–32 (js/insufficient-password-hash): all false positives

| Alert | Line | What is hashed | Verdict |
|---|---|---|---|
| #30 | `backend/src/routes/member-oauth.ts:223` | `'oauth-nonce:' + verifier`. `verifier` = HMAC-SHA256(JWT_SECRET, `'oauth-pkce:'+state`) (`services/member-jwt.ts:260-262`), where `state` is random (`member-oauth.ts:253`). The result is the OIDC `nonce` sent to the provider and compared with the ID token's `nonce` claim. | The input is a 256-bit secret-derived value, not a password. A one-way digest that both sides can recompute is what is needed. SHA-256 is correct. A slow password hash would add nothing. **False positive.** |
| #31 | `backend/src/routes/member-oauth.ts:329` | The same `verifier`, hashed to the PKCE `code_challenge` with `code_challenge_method=S256` | RFC 7636 §4.2 *mandates* BASE64URL(SHA256(code_verifier)). Any other function breaks PKCE with Google and LINE. **False positive.** |
| #32 | `backend/tests/oauth-provider-fixture.ts:7` | Test helper `digest(input)` = SHA-256 base64url. It is used to build the expected `nonce` (`'oauth-nonce:' + verifier`) in the mocked provider's ID token. | Test code mirroring #30. **False positive.** |

The developer's claim ("an OAuth nonce, a PKCE S256 challenge and a test digest") is accurate.

## 8. Questions (owner intent)

- **Q1.** Decision 43 gives the manager "user accounts of the branch". Should that include **peer managers**, hr and vice_manager accounts: reset password, change e-mail, demote, delete (H2)? The employee route already forbids touching a peer manager.
- **Q2.** Decision 42 records approver and payer only. A peer manager set the other manager's bonus to 500,000; that manager then approved and paid their own slip. Nothing records who set the amount. Should amount edits be logged, or self-approval be blocked when someone else raised the amount?
- **Q3.** H7: accept unbounded distributed guessing in exchange for no victim lockout, or add a per-account global soft limit (CAPTCHA or delay)?
- **Q4.** What counts as "top authority" for decision 45? Only `admin`, or the top manager when a gym has no admin (decision 41)? The code has no such concept.
- **Q5.** Vice-manager can refund (201) and ban members (200). Decision 46 says "店長以上". Is the VM included?
- **Q6.** Marketing can delete leads (200). Intended?
- **Q7.** An admin whose employee record is RESIGNED keeps full access, while archiving that employee disables the account. Which is intended?
- **Q8.** Decision 43 for classes and plans: should the seed MGR title get `classes/plans` create and update? Who edits titles in a gym without an admin, given job titles are still admin only?
- **Q9.** Member login rejects passwords shorter than 8 before checking them. Existing members with shorter legacy passwords cannot log in. Intended?
- **Q10.** Should a negative plan price be allowed (H9)?

## 9. Not tested

- A real Cloudflare / cloudflared chain (XFF behaviour was simulated). R2. Production `NODE_ENV` startup.
- OAuth provider flows (code-read only for CodeQL).
- Booking cancellation side effects of D44. Not reachable, because the contract is never cancelled by a refund.
- Bookings from a refunded contract.
- The coach-app API role matrix. Performance write by VM beyond the matrix.
- A full ECPay valid-payment flow (MAC rejection only; the webhook code is unchanged).
- Multi-instance QR replay: the jti store is in memory, per process.
- Frontend rendering.
- Payroll generate concurrency. Decisions 47–50.
- admin2 changing admin's employee status (admin2's session was invalidated by the deactivate test).

## 10. Clean-up and what I left behind

- **Own instance** (`:8510`, PIDs recorded in `r5-security/own/pids.txt`): **stopped**. The health check fails, and nothing listens on 8510.
- **DB `gym_nexus_r5_sec` is kept** for re-checks. Drop it with `DROP DATABASE gym_nexus_r5_sec`. Its state:
  - Settings `maxLoginAttempts 3`, `lockoutMinutes 1`, `allowCrossBranchEntry true`, plus the stray key `qaSecArbitrary`.
  - `manager.taichung@gym.com` password is now `NewPass12345`.
  - QA-SEC employees, users and titles: QAEMPTY, QAFULL, a duplicate COACH, and the minted / minted2 managers.
  - Tenant `qa-sec-t2` with users whose e-mails are `admin@gym.com`, `platform@gym.com` and `coach.chen@gym.com`.
  - A tenant-1 staff user `platform@gym.com`.
  - The duplicate-e-mail employee QA-SEC-dupchen, which breaks coach.chen's e-mail login there.
  - File `c70b60c3…` has `folder '5'` and `title '[object Object]'`.
  - 2026-12 payroll generated for TP and TC, with some slips APPROVED or PAID.
  - QA-SEC members, contracts, payments, refunds, leads, plans (including the negative-price FZ2) and check-ins.
- **Shared stack:** no rows created or changed. One login as `admin@gym.com`. Read-only GETs (pdf, check-ins, users), plus one `PATCH /api/job-titles/<nil uuid> {"title":{}}` that failed with 500 before touching any row. The R4 QA-SEC accounts no longer exist there: the DB has been reset since R4.
