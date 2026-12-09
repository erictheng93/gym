# R6 UI smoke pass (admin-web / member-app / coach-app) - PR #166 @ bddfe30

## Verdict
BLOCKERS FOUND (1): a freshly seeded store manager cannot create or edit membership plans or classes (403 from the new staff-permissions middleware), although decision 43 and `main` allow it.

## Environment finding (read first)
The shared API on :8256 is NOT running the snapshot code (process predates the final source; it ignores `includesGroupClasses` on POST/PATCH and omits it from every plans response; `PATCH /api/tenant/settings` as manager returned 403 where the snapshot code allows it). I therefore started my own backend from the snapshot on :8257 (same DB `gym_nexus_qa`, own PID, now stopped) and had Playwright reroute the frontends' :8256 calls to :8257. All results below after the plan-flag step are against the fresh code. Please restart :8256 before any later round or the plan-switch flows cannot be verified there.

## Blockers
1. S2, REPRODUCED (UI x2, API x3), on main: absent (main: `requireRole('admin','manager')` on `backend/src/routes/membership-plans.ts` POST/PATCH).
   - Repro: log in admin-web as manager.taipei@gym.com (seed), open /plans/new, fill name/code/price/months, submit.
   - UI: toast "建立方案失敗，請稍後再試" + "權限不足". Screenshot: `r6-ui/shots/f7-after-R6UI-M1-tpe.png`.
   - API: `POST /api/membership-plans` -> `403 {"success":false,"error":"權限不足"}`; `PATCH /api/membership-plans/:id` -> 403; `POST /api/classes` -> 403; `PATCH /api/classes/:id` -> 403.
   - Cause: `backend/src/middleware/staff-permissions.ts:50-67` enforces the job title policy; seed `店長` (MGR) has `plans: 'r'` and `classes: 'r'` (`backend/src/db/seed.ts`, plans line 14/16 of the diff), so create/update are denied. Decision 43 says managers manage plans, classes/schedules, accounts, settings. Existing databases keep the old job-title config, so this also hits non-seeded deployments unless a migration grants it.
   - Fix direction: give MGR plans `cru` and classes `cru` in the seed + a data migration, or exempt role `manager` for those resources.

## Verified working
- Menu: every side-menu item opens with no 403/blank/raw error for admin (27 items), manager.taipei (same 27) and a new front desk (15 items, linked to EMP007); manager sidebar lists /admin/roles, /admin/branding, /admin/analytics too and they load.
- Members: list, create without phone (admin, manager, front desk), edit (name/emergency contact/phone) OK.
- Contracts: COUNT_BASED and TIME_BASED created through the 3-step wizard with both signatures, activated, payment taken (contract -> PAID). Payment amount: 0 / -5 / 1.234 blocked client-side, 100000000 -> "金額需介於 0.01 至 99,999,999.99 之間".
- Full refund via 終止合約 (NT$1,500): contract -> CANCELLED (badge "已終止"), INCOME+REFUND payments both COMPLETED.
- Plans (as admin): TIME_BASED shows the 包含團課 switch (preview 團課免扣堂 / 團課須以計次合約扣一堂), COUNT_BASED has no switch and preview says 團課每次扣一堂; edit form loads the stored flag (fresh code); list labels correct for all 8 plans.
- Classes: session panel as manager - labels "剩 N 堂" for packs and "團課免扣堂" only for a time-based plan that includes classes; a time-based plan without classes is not offered; automatic pick = covering time-based contract; explicit contract honoured; cancel works. Member-app shows the same labels and picks CON000001 (年費) automatically, 20堂 when chosen; cancel OK.
- Check-in page: search + manual check-in as front desk (入場成功, count 1).
- System settings (admin and manager): page shows 16 settings (claim says 14), saved 最早可預約天數 7, reload shows 7, 100 and 0 blocked by native validation, API also returns 400 "設定格式或範圍錯誤（bookingSettings.advanceBookingDays）"; restored to 14 (DB confirms).
- admin/users as manager: list (own branch, 4), create (employee linked), edit role -> vice_manager OK; choosing 總部管理員 is refused (403, toast "更新使用者失敗").
- hr/payroll as manager: list (4 own-branch slips), slip detail, export, generate pages open; no batch triggered.
- Member app (390x844): login, all 16 pages load clean, measurements 7/30/90 differ (7 empty, 30 = 3 rows, 90 = more), new measurement saved, emergency phone formats (0912 345 678, 0912-345-678, +886912345678 accepted; abc123 and 12 rejected with Chinese message), change-password validation (button disabled until valid, mismatch message), /entry loads.
- Coach app: login, forgot-password guidance, 13 pages clean, unknown URL shows Chinese 找不到頁面, lesson plan blank/space title blocked (button disabled), plan created, 補打卡 request created (first attempt with equal in/out times gave a Chinese 400 message), roll-call attended then corrected to 未到.
- Cross-app: coach.chen on admin-web login -> 403 "請使用教練端登入". Logout works on admin-web, member-app, coach-app (revisit redirects to /login).

## Known / not blocking
- S4: native English tooltip ("Value must be less than or equal to 90.") on settings number inputs; manager UI offers the 總部管理員 role radio though the API refuses it.
- S4: check-in result card shows the count-pack contract (剩 5 堂) while a covering time-based contract exists; booking itself prefers the covering one.
- S4: member-app schedule still lists today's 19:00 class at 23:50; changing a password to the same password is accepted; coach change-password empty/short submit shows no visible message (possible native validation, not confirmed).
- dev-only `timeSsrStart` pageerror after logout on coach/member (Nuxt dev overlay).
- Setting count: 16 settings are displayed, not 14.

## Not checked
- Refund/signing flow re-run against the fresh backend (done on the stale one; behaviour identical in the UI).
- Member notification-settings toggles (page loads clean only), forgot-password email, push, OTP login, payroll recalculation, cron.
- Written to the shared DB: R6UI members/contracts/plans/employee/user (r6ui-fd@, r6ui-mgr-created@), 2 R6UI sessions rows (one inserted by SQL: room R6UI, 12-10 00:20), member1 emergency_phone changed to 0912345678, tenant bookingSettings now stored explicitly (all defaults).
- Stopped: my own backend (:8257). No shared process touched.
