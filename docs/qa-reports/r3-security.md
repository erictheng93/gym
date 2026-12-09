# R3 security and money-flow acceptance audit (A1–A17)

Code: snapshot `snapshot/gym` (paths below are relative to the repo root, using snapshot line numbers). Live tests: shared QA stack API :8256 / admin-web :3201, DB `gym_nexus_qa`. Rate-limit, SSRF, ECPay and OAuth tests ran on a separate instance (:8310, DB `gym_nexus_r3_sec`, no `RELAX_RATE_LIMITS`, fake IdP and listener on :8311/:8312).
Evidence: `scratchpad/r3-security/` (scripts `api.sh`, `q.sh`, `cli.py`, `readmatrix.sh` + `rm_<role>.txt`, `writematrix.py`, `w2.py`, `pay.py`, `salscan.sh`, `entry/`, `own/a5-*.txt`, `own/a10-subscribe.txt`, `own/a11-*.txt`, `own/a16-run*.txt`, `shots/a2-coach-role-adminweb.png`).
Labels: REPRODUCED = run twice with the same result; SEEN ONCE; CODE-READ ONLY.

## Accounts used (all created for this audit, tag QA-SEC-)
| key | role | branch | job title | notes |
|---|---|---|---|---|
| admin / mtp / mtc / chen / plat | seed accounts | | | each logged in once; seed accounts were not modified |
| fdtc / fdtp | staff | Taichung / Taipei | FRONT | front desk |
| vmtc | vice_manager | Taichung | AMGR | |
| hrtc | hr | Taichung | FRONT + customPermissions hr/employees | |
| mkttc | marketing | Taichung | FRONT | |
| coachtp | coach | Taipei | COACH | |
| mgr2tc | manager | Taichung | MGR | second manager in Taichung |
| mgrinact | manager | Taichung | employee RESIGNED, user still active | |
| mgrnoemp | manager | none | no employee record | |
| t2admin | admin of a second tenant `qa-sec-entry-t2` | | | |
All QA-SEC staff users were deactivated at the end. The temporary super_admin used for F1 was deleted.

## 1. Role model actually implemented
`STAFF_ROLES = admin, manager, vice_manager, coach, staff, marketing, hr` + `super_admin` (`backend/src/db/schema.ts:48`). So decision 10's 7 roles exist (staff = RECEPTION). Enforcement has three layers:
1. CSRF Origin check (`backend/src/app.ts:182-190`).
2. `staffPermissions` on `/api/*` (`backend/src/middleware/staff-permissions.ts`). It skips `auth, coach, member, public, users`, the payment webhook, and roles `admin`/`super_admin`. A per-role resource allow-list applies to coach, staff, hr, marketing and vice_manager; `manager` has none. After that comes the job-title `permissions_config` (or employee `custom_permissions`). **An empty `{}` config counts as "no policy" and allows everything.**
3. The branch scope from `staff-scope.ts`. `branchRoles = manager, vice_manager, hr, staff, coach` get the branch of their own employee record. **`marketing` is not in the list, so marketing is tenant-wide on every route.** A manager with a missing or inactive employee gets `[]`, which returns empty lists, not errors.

## 2. Route-guard inventory (staff routes)
"scope" means the handler filters by `getStaffBranchIds` / `managerBranchFilter` / `lockContract`. Results in the last column come from the read/write matrices (§4).
| file (mount) | role guard in route | branch scope | notes |
|---|---|---|---|
| members.ts `/api/members` | requireNonCoachStaff; DELETE admin/manager | all handlers incl. `/export`, `/:id/contracts` | OK. Marketing gets the tenant-wide list read-only, PII blanked (per PRD) |
| contracts.ts | requireNonCoachStaff; transfer manager+ | every handler (lockContract) | OK, incl. pause/resume/extend/renew/cancel/transfer/signature/activate/export |
| contract-logs.ts | requireNonCoachStaff | yes | OK |
| payments.ts | requireNonCoachStaff | yes (list/summary/export/detail/create) | no PATCH/DELETE. **REFUND uncapped (F3)** |
| pdf.ts | requireNonCoachStaff | yes | **500 for every caller: `puppeteer` is not a dependency (F14)** |
| check-ins.ts | branch-qr: role list + non-coach | yes | cross-branch entry allowed (Q3) |
| classes.ts / bookings.ts | none in route | yes | **managers and front desk get 403 for everything through staffPermissions (F7)** |
| leads.ts | none | yes | marketing = all branches, incl. PATCH/DELETE (Q1) |
| campaigns.ts / coupons.ts | non-coach; write admin/manager; delete admin | yes, shared rows included | OK |
| notifications.ts | none | list/detail/read/delete scoped | **POST does not validate targetMemberId/targetEmployeeId (F4)** |
| issue-reports.ts | PATCH admin/manager | yes | no GET route (404) |
| employees.ts | write admin/hr/manager/vm | yes | jobTitleId not checked against the tenant (CODE-READ) |
| job-titles.ts | write admin/manager; permissionsConfig admin-only | **tenant-wide, no branch dimension** | **F5** |
| membership-plans.ts | write admin/manager | yes, shared rows read-only for managers | OK |
| branches.ts | POST/DELETE admin; PATCH manager (own) | yes | OK |
| dashboard.ts / reports.ts / war-room.ts | non-coach / requireWarRoomRole; revenue-targets PUT admin | branchId param → 403 or intersect | OK (aggregates, exports, heatmap) |
| files.ts | **none** | **none (tenant only)** | **manager can list, download, PATCH and DELETE every tenant file (F10, CODE-READ: no files on the stack)** |
| users.ts | requireAdmin (admin, super_admin) | tenant | **can reset or edit super_admin users in the same tenant (F1)** |
| tenant.ts | PATCH settings admin | tenant | OK |
| admin-tenants.ts | super_admin | n/a | OK |
| hr-payroll.ts | read: admin/hr/manager; records: admin/hr; pay: admin | yes | **HR self-approval (F2)**; future/ancient periods (F6) |
| hr-performance.ts | read: admin/hr/manager; approve: admin/hr | reviewScope/editScope | **HR self-review and self-approve (F2)** |
| attendances.ts | DELETE manager+ | by branch | **any role reads colleagues' rows incl. IP/GPS; marketing reads all branches (F8)**; manager self-correction (F9) |
| shift-schedules.ts | write manager+ | yes | marketing reads all branches |
| hr-requests.ts (`/api`) | none | SQL canReview/visible | OK. Applicant must be self |

## 3. Verdicts
| # | Verdict | Sub-items |
|---|---|---|
| A1 | **PARTIAL** | Core CRM, contracts, payments, PDF, check-ins, payroll, performance, reports and war-room are isolated for every way of naming a branch (URL id, `X-Branch-Id`, `branchId`/`branch_id` query, body, child ids, export, aggregate), REPRODUCED. Cross-tenant ids all return 404. Gaps: marketing is tenant-wide, incl. HR data and lead deletion (F8, Q1); notification injection across branches and tenants (F4); tenant-wide job-title edits by store managers (F5); files unscoped (F10). Regression: managers and front desk are locked out of classes and bookings (F7) |
| A2 | **PARTIAL / decision 13 NOT FIXED** | `basicSalary` is null for everyone except admin, the employee themselves and HR (own branch) across employees, payroll, export, promotions, attendance, dashboard and users (salscan, REPRODUCED). Decision 12 is not implemented: managers see no salaries at all (stricter than spec, Q2). Decision 13: a coach account logs into admin-web; the server issues the session and the UI shows the full menu (F11). Payments: front desk can record unlimited refunds (F3). Escalation through an empty-config job title (F5) |
| A3 | **FIXED** | +0.01, `"1000.01"`, 1e12 → 400; exact remaining → 201; 10 concurrent 600s on a 1000 balance → exactly one 201, twice; negative / `abc` → 400. Minor: 0 and 0.004 create 0.00 rows (F15) |
| A4 | **PARTIAL** | INCOME on CANCELLED/TRANSFERRED/EXPIRED/PAUSED/DRAFT → 400, REPRODUCED. REFUND is accepted on every status and for any amount (F3). UI offer not checked |
| A5 | **FIXED** | Exhausting member refresh leaves staff, member and coach logins working. The staff-login account dimension holds across 7 spoofed IPs (TRUST_PROXY=1) and case variants. Without TRUST_PROXY, X-Forwarded-For is ignored. The member account dimension holds across phone formats. Note Q4 (account lockout) |
| A6 | **PARTIAL** | Legacy `POST /api/member/check-in/qr` (and siblings) → 404. Signed member QR: tampering with mid, tid, exp, iat, jti or v, a flipped or missing signature, and 3-part tokens → 400; replay at the same desk and at another branch → 409 QR_REPLAY; 31 s → QR_EXPIRED. Gap: the branch-QR self-entry endpoint lets a member enter with a relayed desk code (F12). Tokens can be forged with the dev fallback secret when NODE_ENV ≠ production (startup refuses it in production: `backend/src/services/checkin-qr.ts:18-35`) |
| A7 | **FIXED** | The only decrement site is `backend/src/services/booking.ts:450`, and it always writes a CLASS_USED log. Entry returns `countDeducted:false`. Entry + attendance on the same day = 1 credit + 1 log. A second roll call on the same booking is idempotent |
| A8 | **FIXED** | Coach cancel after attendance: credit 9→10, CLASS_REFUND log, `booking_cancelled` notifications; second cancel → 400 ALREADY_CANCELLED. Roll call limited to 30 min before class until 2 h after (both coach and staff routes). Q5 |
| A9 | **FIXED** | With a staff cookie: no Origin, evil, `null`, `localhost:3201.evil.example`, trailing slash, uppercase host, another localhost port, Referer only, text/plain, form body and X-HTTP-Method-Override → 403 (PATCH, DELETE, logout incl.). Allowed origins → 200. Bearer without cookie, member, coach and webhook routes work without Origin. Q6 (login CSRF, wildcard origins) |
| A10 | **FIXED** | 33 URL variants (own/a10-subscribe.txt): only real push hosts on :443 accepted; parser quirks such as `%2e`, a tab, `\` or `https:host` normalise to the real host. Six bad rows inserted by SQL (http, :8312, userinfo, nip.io, localhost) → test push sends 0 and the listener received only the control request. web-push does not follow redirects (CODE-READ) |
| A11 | **FIXED** | An independent CheckMacValue implementation matches ECPay's published example and the server for spaces, `~'!*()-_.`, Chinese, mixed-case names, empty values and newline/emoji. Unsigned or tampered callbacks are rejected. A validly signed amount mismatch, SimulatePaid and RtnCode=0 do not change the payment. A valid callback → COMPLETED and contract ACTIVE. Replays are idempotent. Run twice |
| A12 | **PARTIAL** | Edits after APPROVED or PAID → 400 on PATCH, approve and batch. Negative net → 400. 2026-13, 2026-00, 2026-1 → 400. A double generate is skipped (unique index). **2099-12 and 1900-01 are accepted, approved and PAID (F6). HR edits and approves their own salary (F2). Managers and vice managers cannot approve (403)** |
| A13 | **PARTIAL** | Punching is self-only with server time; another employee, another branch and a client `check_in` are ignored or 403. Corrections: a manager can set work_hours on their own record, negative values are accepted, and huge values → 500 with the SQL text (F9) |
| A14 | **PARTIAL** | DRAFT-only edits; another branch's manager and a second manager in the same branch → 404; manager approve → 403. **HR creates, submits and approves their own review (F2). A manager can review themselves or reassign the reviewer to the reviewee** |
| A15 | **PARTIAL** | Unique index `(tenant_id, normalized_phone)` exists; `+886…`, spaces, dashes and parentheses normalise; 10 parallel formats → 1 row plus 1 bypass; a second tenant may reuse the number. **`886912345678` without `+` is not normalised → duplicate (F13), REPRODUCED.** Full-width digits → 400. Staff create requires a phone (null or omitted → 400, Q7) |
| A16 | **FIXED** | Apple and Google tokens with a wrong signature, iss or aud, expired, nonce mismatch or missing nonce, alg none, or HS256 confusion → rejected. Nonce replay into a new state, state reuse, a wrong or missing browser binding, and a cross-provider state → rejected. Google uses PKCE S256. **The "provider limitation" is that Apple's request carries no PKCE `code_challenge`.** That is legitimate: Apple's endpoint does not document PKCE, and the nonce in the signed ID token plus the state binding cover the same risk |
| A17 | **FIXED** | `member_social_accounts.access_token`/`refresh_token` are NULL after social logins on both DBs; the OAuth response carries only our own member JWT. Neither `qa-stack/backend.log` nor the own-instance logs contain phone numbers, push endpoints, OTP codes, session or provider tokens (the only hits were ECPay TradeNo values and paths) |

## 4. Branch-isolation matrix (attacker = Taichung roles, target = Taipei)
Full output: `rm_<role>.txt` (124 reads × 11 accounts) and `writematrix.py`/`w2.py` output (below, condensed). ✔ = refused (403/404/empty), ✘ = leaked or allowed.
| resource | read detail | list / ?branchId / X-Branch-Id | export / aggregate | create in TP | update / delete / child actions |
|---|---|---|---|---|---|
| members | ✔ | ✔ (403 on param) | ✔ | ✔ 403 | ✔ PATCH 404, move MTC→TP 403 |
| contracts (+pause, resume, extend, renew, cancel, transfer, sign, activate) | ✔ | ✔ | ✔ | ✔ | ✔ all 404; transfer of a TC contract to a TP member blocked |
| payments | ✔ | ✔ | ✔ summary/export | ✔ (TP branch, TC branch with TP contract, TP member) | n/a (no routes) |
| PDF contract/invoice | ✔ 404 | | | | |
| check-ins | ✔ | ✔ | ✔ stats | ✔ 400 | |
| classes / bookings | ✔ (but own branch is also 403, F7) | | | | |
| leads | ✔ manager / vm; ✘ marketing | ✘ marketing | ✘ marketing | ✔ | ✘ marketing PATCH + DELETE a TP lead |
| campaigns / coupons | ✔ | ✔ | ✔ roi | | ✔ |
| notifications | ✔ manager / vm; ✘ marketing | ✘ marketing | | ✘ **target a TP member (any role), or a member of another tenant** | ✔ |
| employees (+salary) | ✔ | ✔ | ✔ | ✔ | ✔ PATCH, branch move |
| job titles | tenant-wide | | | ✘ manager creates | ✘ manager renames / re-codes any title |
| attendance | ✔ manager / staff; ✘ marketing (TP manager's punch + IP) | ✘ marketing | | ✔ | ✔ |
| shifts / employee shifts | ✔; ✘ marketing read | ✘ marketing | | | ✔ |
| leave / makeup / balances / logs | ✔ | ✔ | ✔ attendance-summary | ✔ self only | ✔ |
| payroll (list / export / generate / edit / approve / pay) | ✔ | ✔ | ✔ | ✔ 403 | ✔ |
| performance | ✔ | ✔ | ✔ team-dashboard 404 | | ✔ |
| dashboard / reports / war-room / analytics | | ✔ 403 or zero | ✔ | | revenue-targets PUT 403 |
| branches / settings / users / revenue targets | ✔ | ✔ | | | ✔ |
| issue reports | | | | | ✔ 404 |
| files | ✘ CODE-READ | ✘ CODE-READ | | | ✘ CODE-READ |
| cross-tenant (T2 admin → T1 ids, T1 → T2) | ✔ 21/21 | ✔ | ✔ | ✔ 400 | ✔ (except notifications F4) |
| manager with RESIGNED employee | 403 everywhere | | | | |
| manager without an employee | empty results | | | 403 | |

## 5. Findings
**F1 — S1 — A tenant admin can take over the platform super_admin (all tenants). REPRODUCED.** `backend/src/routes/users.ts:93-101,358-389`: `requireAdmin` admits `admin`, and every handler matches only `users.tenantId`. The seed `platform@gym.com` (super_admin) has the gym's tenant_id, so a gym admin lists it (`GET /api/users?role=super_admin`), resets its password, edits its email, demotes or deletes it. Repro with my own super_admin `qa-sec-super` (same tenant):
```
curl -b admin -H 'Origin: http://localhost:3201' -H 'content-type: application/json' -X POST localhost:8256/api/users/<superId>/reset-password -d '{"newPassword":"Taken0ver!!"}'   → 200 密碼已重設
POST /api/auth/login {qa-sec-super, Taken0ver!!} → role super_admin;  GET /api/admin/tenants → 200 (all tenants); PATCH /api/admin/tenants/<T>/status {"status":"suspended"} → 200
```
Fix direction: admins may not read or modify `super_admin` rows; platform admins should not share a gym tenant_id.

**F2 — S2 (money/HR) — HR approves their own salary and their own performance review. REPRODUCED for salary (generate→bonus→approve), SEEN ONCE for the review.** `backend/src/routes/hr-payroll.ts:447-557`, `backend/src/routes/hr-performance.ts:313-420,456-505`: there is no check that the actor ≠ the employee. As hrtc: `POST /api/payroll/generate {"period":"2026-11","employee_ids":[<self>]}` → `PATCH …/salary-records/<own> {"bonus":500000}` → 200 → `POST …/approve` → 200; row: APPROVED, net 533,333, `approved_by` = self. Reviews: `POST /api/performance/reviews {employee_id:<self>,score:5}` → submit → approve → APPROVED, approved_by = reviewee = reviewer. A manager can also create a self-review (reviewer = self) and reassign `reviewer_id` to the reviewee.

**F3 — S1 money — Refunds through `POST /api/payments` have no cap and no status check. REPRODUCED.** `backend/src/routes/payments.ts:463-470` checks status and balance only for INCOME. As admin, on a contract with 1,000 paid: `{"paymentType":"REFUND","amount":5000}` → 201. As Taipei front desk (fdtp): `amount 99999` → 201. REFUND on DRAFT, PAUSED, EXPIRED, TRANSFERRED and CANCELLED contracts → 201. (The cancel route does cap refunds, `backend/src/routes/contracts.ts:836-846`.) Rows I created were deleted afterwards (14 rows, NT$210,008) because they distorted the shared revenue totals.

**F4 — S2 — Notification injection across branches and across tenants. REPRODUCED (vmtc, fdtc, mtc, mkttc; t2admin cross-tenant).** `backend/src/routes/notifications.ts:208-226` checks only `branchId`; `targetMemberId`/`targetEmployeeId` are free, and `tenantId` is not set. The member inbox accepts rows with `tenant_id IS NULL` (`backend/src/routes/member-notifications.ts:59-63`). Taichung front desk: `POST /api/notifications {"branchId":<TC>,"targetMemberId":<Taipei member>,"title":"QA-SEC 帳戶驗證","message":"…https://evil.example…"}` → 201, and the message appears in that member's `GET /api/member/notifications/history`. The same request from the second tenant's admin reached a tenant-1 member.

**F5 — S2 — A store manager can escalate a front-desk employee's permissions and change tenant-wide job titles. REPRODUCED.** `backend/src/routes/job-titles.ts:85-127` (manager may POST/PATCH any title in the tenant; only `permissionsConfig` is admin-only) + `backend/src/middleware/staff-permissions.ts:44-48` (an empty config means no policy). mtc: `POST /api/job-titles {"name":"x","code":"QASECY"}` → 201 with `{}` → `PATCH /api/employees/<fdtc> {"jobTitleId":<new>}` → 200 → fdtc's `POST /api/contracts/<id>/extend` went 403 → 200 (EXTEND log written). mtc also renamed a title and set `code:"HR"` (duplicate codes allowed). CODE-READ consequences: re-coding the shared `COACH`/`SRCOACH` titles turns every coach staff account into a front-desk account (`isCoachJobTitle`, `backend/src/services/coach-jwt.ts:125`), and code `HR` grants leave approval (`backend/src/routes/hr-requests.ts:42-55`). Not run against seed titles to avoid breaking other agents.

**F6 — S2 — Payroll periods are not range-limited. REPRODUCED.** `backend/src/routes/hr-payroll.ts:329` checks only `YYYY-MM`. `{"period":"2099-12"}` and `"1900-01"` → generated; 2099-12 then approved and **PAID** (200).

**F7 — S2 (HQ/branch flow regression) — Store managers and front desk get 403 on all classes and bookings.** `staff-permissions.ts:42-54`: the module `classes` is policy-checked, but no seed job title has a `classes` key, so every titled non-admin is denied. mtc, mtp, fdtc, fdtp and vmtc: `GET /api/classes`, `/api/bookings`, `POST /api/bookings`, `POST /api/bookings/:id/attend` → 403. The PRD matrix gives STORE_MGR, VICE_MGR and RECEPTION ✅ for 約課/取消; STORE_MGR and VICE_MGR also have 執課紀錄. REPRODUCED.

**F8 — S2 privacy — Attendance rows (punch times, IP, GPS) are visible to every colleague, and to marketing across all branches.** `backend/src/routes/attendances.ts:132-245` filters only by branch, and `marketing` is not a branch role (`staff-scope.ts:11`). mkttc (Taichung): `GET /api/attendances/0349b636-…` → the Taipei store manager's punch with `location_ip 192.168.1.20`. Marketing also reads all branches' shift schedules and staff notifications (`/api/notifications/766e…` → 200), and can PATCH or DELETE Taipei leads (200). Front desk and coach accounts read every colleague's attendance in their branch. REPRODUCED.

**F9 — S3 — Attendance corrections.** `backend/src/routes/attendances.ts:313-376`: `work_hours` has no bounds, and a manager may correct their own record. mgr2tc on their own record: `{"work_hours":-5}` → 200 (stored −5.00); `{"work_hours":1000000000}` → 500 with the SQL statement in the body. A manager can set 99 h on a 0-hour record of a colleague. SEEN ONCE.

**F10 — S2 — `/api/files` has no branch scope and no role restriction beyond staffPermissions (manager allowed). CODE-READ ONLY** (the files table is empty and uploads need R2): `backend/src/routes/files.ts:53-360` filters by tenant only. Any store manager can list, download (signed URL), retitle, move and delete every file of the tenant, incl. other branches' contract signatures (deletion is blocked only for the signature still referenced by a contract).

**F11 — S2 — Decision 13 is not implemented: coach accounts log into admin-web.** `POST /api/auth/login` returns a session for `coach.chen` (staff + COACH title) and for `qa-sec-coachtp` (role coach). admin-web shows the dashboard with the full menu incl. 收款管理 and 人資管理: `shots/a2-coach-role-adminweb.png`. Data APIs mostly answer 403, but the coach can still read colleagues' attendance and shifts (F8). REPRODUCED (two accounts).

**F12 — S2 — A member can complete entry alone with a relayed branch QR.** `backend/src/routes/member-check-in.ts:70-78` + `backend/src/routes/check-ins.ts:228-242`: the desk QR is a 30 s bearer token with no single use and no member binding. Anyone who sees it (photo or message) can submit it from anywhere. Test: fdtp fetched the branch QR; member entE, who was not at the desk, posted it 5 s later → 201 入場成功, check-in row created; members A and D reused the same token (200). This contradicts decision 15 ("會員不得單方面完成入場"). SEEN ONCE (entry), REPRODUCED (reuse).

**F13 — S2 — Phone normalisation misses `886…` without `+`. REPRODUCED.** `backend/src/utils/phone.ts:3-7` maps only `^\+886`. `886-911-777-001` and `886933888001` were created as new members while `0911777001` and `0933888001` already existed. Login and search (same function) won't find them as 09… numbers.

**F14 — S2 — Contract and invoice PDFs → 500 for every role.** `backend/src/services/pdf.ts:76` dynamically imports `puppeteer`, which is not in `backend/package.json`. The response leaks `Cannot find package 'puppeteer' imported from <abs path>` (no NODE_ENV). Decision 25 depends on these PDFs. REPRODUCED.

**F15 — S4 — Zero and sub-cent payments.** `amount: 0`, `0.001`, `0.004` → 201 rows of 0.00 (`backend/src/api-contracts/admin-writes.ts:6` `min(0)`).

Other observations (not counted): signature upload still returns 503 without R2 (B3), so contracts were activated by SQL for these tests. A RESIGNED manager can still log in (gets 403 everywhere). Attendance errors return `error.message` (`backend/src/routes/attendances.ts:215`).

## 6. Questions
- Q1 Marketing scope: the PRD says "全部會員 (唯讀)". Should marketing really be tenant-wide for leads (incl. delete), attendance, shifts and notifications? The code treats marketing as HQ for everything.
- Q2 Decision 12: managers currently see no salaries (only their own) and get 403 on payroll records. Should they get own-branch salaries as decided?
- Q3 Cross-branch entry: Taipei front desk scanning a Taichung-only member creates an entry linked to the Taichung contract (allowed). Is that intended? It is listed as undecided ("預約限制").
- Q4 Five wrong passwords from anyone lock the account for 15 min (account-dimension limiter). Accept that as a DoS lever on staff accounts?
- Q5 A coach can cancel a session that already took place and refund the credits (no time limit). Intended?
- Q6 The CSRF list is an exact match, while CORS also accepts `*` patterns (`backend/src/app.ts:136-146`). A production config with a wildcard origin would be CORS-allowed but CSRF-blocked. Login has no Origin check (login CSRF).
- Q7 Staff member creation requires a phone. Should null phones be allowed (the brief says many null phones must be allowed; decision 27 is silent)?
- Q8 Payroll approval chain (who creates, approves, pays) is listed as undecided; F2 stands regardless.

## 7. Clean-up
Created rows are tagged QA-SEC- (members, contracts, payments, leads, coupons, campaigns, shift, job titles, notifications, salary records incl. a PAID 2099-12 row for QA-SEC-victimtc, reviews, second tenant `qa-sec-t2` + `qa-sec-entry-t2`). QA-SEC refund rows were deleted, the QA-SEC super_admin was deleted, and the QA-SEC staff users were deactivated. Own instance stopped (pids 17257, 17259, 11630; ports 8310–8312 free). DB `gym_nexus_r3_sec` was kept.
