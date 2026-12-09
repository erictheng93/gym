# R3 audit: PWA / offline / push (member-app, coach-app)

Auditor run 2026-12-09. Task folder (scripts, logs, screenshots): `/private/tmp/claude-501/s/467711425742/scratchpad/r3-pwa/` (`shots/`, `b*.mjs`, `c*.mjs`, `wk*.mjs`, `lh/member-login.json`).
Labels: REPRODUCED (>=2 runs or 2 browsers) / SEEN ONCE / CODE-READ.
Playwright WebKit on macOS only approximates iOS Safari (no real ITP, no real PushManager, Notification API absent as in a non-installed iOS tab, different compositor); every WebKit result is "approximation".

## 1. Setup used
- Builds from COPIES `frontend/apps/member-app-qa`, `coach-app-qa` (snapshot), `API_BASE_URL=http://localhost:8340 bun run build` (no fake Sentry DSN this time), served with `wrangler pages dev dist` on 3302 (member) / 3303 (coach).
- Own backend 8340 (`bunx tsx src/app.ts`), `DATABASE_URL=...gym_nexus_qa`, `ENABLE_CRON=false RELAX_RATE_LIMITS=true`, CORS 3302/3303, throwaway VAPID keys (`vapid.json`), later restarted WITHOUT keys for the no-VAPID check.
- Chromium and WebKit (iPhone 15 profile; Desktop Safari UA for bug 17). Login once per app/browser (`auth/{cr,wk}-{member,coach}.json`), persistent contexts for restart tests. member1@example.com, coach.chen@gym.com (the coach session was logged out by the logout tests and re-logged in once).
- Update test: v1 build, then v2 (label edited in the COPY only), rebuilt, served again.
- Data I created: bookings for member1 on 2026-12-10 (ids 119f4551..., e7fd4cda..., both now CANCELLED), 6 class sessions with room `QA-PWA-room` (today 12:40-13:58, 3 bookings of member2/3/4 each; attendance marked ATTENDED/NO_SHOW), 4 `workout_logs` notes `QA-PWA-R3-*` + 4 body_measurements rows (weight 70.1, two browsers x one test each... 2 rows) , push_subscriptions rows `QA-PWA-*` (deleted again). Left in place (tagged).

## 2. Verdicts

| Item | Chromium | WebKit (iPhone 15) | Evidence |
|---|---|---|---|
| B9 manifest link in served HTML | FIXED | FIXED | `curl /login` has `<link rel="manifest">`, icon + apple-touch links, 3 iOS meta tags, both apps (`b9.mjs`) |
| B9 manifest valid, icons 200 + image/png + declared size (192, 512, maskable 512, apple-touch 180) | FIXED | FIXED | all 5 URLs per app: 200, `image/png`, PNG header dimensions equal declared sizes |
| B9 installability | FIXED | n/a | CDP `Page.getInstallabilityErrors` = `[]`, `Page.getAppManifest` errors `[]` for both apps |
| B9 icons committable | FIXED | | `.gitignore:49-50` `!frontend/apps/{member,coach}-app/public/icons/*.png`; real repo `git check-ignore -v` returns the negation rule (= not ignored) and `git ls-files -o --exclude-standard` lists all 8 PNGs as untracked. They still need `git add` (they are not tracked yet). Maskable safe-zone not inspected. |
| B10 coach offline cold start | FIXED (shell) / PARTIAL (data) | same | 18/18 URLs (all `app/pages` routes incl. `/account/*`, dynamic `/classes/:id`, `/library/:id`, `/students/:id`, `/lessons/:id`, unknown id, unknown path) load from the SW after one online visit, in both browsers. Data: home/schedule/classes/class detail/account show cached data; students, lessons, library lists show misleading empty states ("尚未有指派的學員", "共 0 位指派學員"), their detail pages say "找不到學員資料/教案/教學資源" (bug 3). `/account/notifications` "無法載入通知" with retry (acceptable). Home offline: "今日課程 14堂" in WebKit run but "今天沒有排定的課程" (stale/empty mix). |
| B10 member offline cold start (no regression) | FIXED | REGRESSED on `/` and `/profile/notifications` | Chromium: all 19 routes + unknown path load offline; contracts/payments/checkins show empty state + error banner (known). WebKit: `/` and `/profile/notifications` render the app error page (bug 1), also ONLINE |
| Member home QR offline | FIXED | (error page, bug 1) | Chromium: "請連線後顯示入場碼", no stale QR |
| `/entry` page | NOT FIXED | NOT FIXED | stuck on the full-screen "載入中..." spinner forever, online and offline, logged in, with `#token` (bug 2) |
| B8 offline workout with exercise row, no calories | FIXED | FIXED | queued ("已排入待同步"), visible in list with "共 N 筆" updated, replayed 201 with `Idempotency-Key`, DB row has `exercises=[{"name":"QA-PWA-深蹲"}]`, calories NULL |
| B8 offline measurement | FIXED | FIXED | queued, shown in list + chart, replayed once, DB rows: 1 per browser |
| B8 offline booking cancel | FIXED | FIXED | toast "取消預約已排入待同步清單", card moves to 歷史 as "已取消", survives offline reload; after browser restart replayed `DELETE` once with key, 200, DB CANCELLED |
| B8 queue survives reload + browser restart; FIFO exactly once | FIXED | FIXED | persistent context closed offline, reopened online: queue 3 -> 0, 3 requests in order, one per item |
| B8 sync when app OPENED online | FIXED | FIXED | no `online`/`visibilitychange` event: flush started 0.0-0.3 s after load (previously never) |
| B8 queue/cache cleared on logout | FIXED | n/a | confirm dialog "還有 1 筆資料尚未上傳...", IDB cache 0 / pending 0, cookies + localStorage empty, nothing replayed under the next login; Cache Storage holds no `/api` URL |
| B8 cached lists + staleness after expiry | NOT FIXED | not run | cache aged by 2 h: offline `/fitness/workouts` "還沒有運動紀錄 開始記錄你的每次運動", `/bookings` "當天沒有排定課程", profile fields "-"; `isOfflineData` is still read by no page (grep) (bug 4) |
| B11 vapid key read from `data.publicKey` | FIXED | n/a | real 200 `{data:{publicKey}}`, flow proceeds to `pushManager.subscribe` |
| B11 subscription stored | FIXED (stubbed PushManager) | not testable | STUB, labelled: `Notification.permission` forced to granted and `PushManager.subscribe` returns a fake FCM-shaped subscription. UI toast "推播通知已開啟", `POST /push/subscribe` 200, row in `push_subscriptions`. Real `pushManager.subscribe` in headless Chromium: `AbortError: Registration failed - push service not available` (also "Push API not supported in incognito" in plain contexts); WebKit has no PushManager here |
| B11 endpoint allow-list | FIXED | | UI: fake Mozilla endpoint accepted; `evil.example.com` -> 400 "請提供有效的推播端點", UI shows only generic "開啟推播通知失敗". API: http://fcm..., 127.0.0.1, `fcm.googleapis.com.evil.com`, `:8443`, 169.254.169.254 all 400; `web.push.apple.com` accepted |
| B11 disable removes subscription | FIXED | | switch -> confirm -> `DELETE /push/unsubscribe?endpoint=` 200, row gone, `subscription.unsubscribe()` called |
| B11 no VAPID -> meaningful message | NOT FIXED | | API 503 `PUSH_NOT_CONFIGURED` "推播服務尚未設定", UI still "開啟推播通知失敗" (bug 5) |
| Coach offers push | NO | NO | no PushManager/VAPID/push-events code in coach-app, no backend coach push route |
| Coach offline roll call (3 members) | FIXED | FIXED | 3 attendances queued (出席 / 未到 + note / 出席), badges "點名待同步" x3, hard reload offline keeps them, on reconnect 3 POSTs in order with distinct `Idempotency-Key`, 200 each, DB ATTENDED / NO_SHOW / ATTENDED, queue empty |
| Coach logout from `/account/settings` warns | FIXED | FIXED | dialog "目前沒有網路，還有 1 筆資料尚未上傳。登出後這些資料將被刪除..." ; dismissed -> stays, queue kept; accepted -> IDB 0, cookies empty, precache has no `/api` |
| Update flow | FIXED (mechanism) | not run | v1 paint, auto-reload to v2 within ~5 s, precache still 94 entries (old purged), no `/api` in Cache Storage. Still no prompt; auto-reload can interrupt a form (not tested mid-form) |
| WebKit: `page.goto('/')` hang, Desktop Safari UA + SW | | NOT FIXED | 3/3 `Protocol error (Playwright.navigate): Cannot find web frame`; passes with `serviceWorkers:'block'`. Could be a Playwright artefact |
| WebKit: Escape clears coach student search | PASS | NOT FIXED | value stays "孫" in WebKit (REPRODUCED, also last audit) |
| Inputs below 16 px | NOT FIXED | NOT FIXED | still 15 px: member `/login`, `/profile/security`, `/fitness/measurements/new`, `/fitness/goals/new`; coach `/account/change-password`, `/account/settings` |
| New coach account pages unstyled | PARTIAL | PARTIAL | now cards/headings styled; "返回個人資料"/"返回設定" back links are default link blue `rgb(0,0,238)`; last row "設定" sits under the floating tab bar on `/account`; save/logout buttons not full width |
| Lighthouse (member `/login`, lighthouse@12, mobile defaults) | perf 88, a11y 89, best-practices 100, SEO 100 | | before: 79 / 89 / 93. LCP 3.2 s (was 4.1), FCP 2.8 s, TBT 0, CLS 0. Still failing: `meta-viewport` (user-scalable=no), `color-contrast`, bf-cache. `installable-manifest` audit no longer exists in LH 12; installability via CDP above |

## 3. Bugs (numbered)

1. **S2 (iOS), REPRODUCED (WebKit iPhone profile x3 runs, Chromium with `Notification` deleted) - member home `/` and `/profile/notifications` crash to the "發生錯誤" page when `window.Notification` is undefined (iOS Safari tab, not installed to Home Screen).** Repro: WebKit iPhone 15 context, logged in, `page.goto(M+'/')` -> error page; console `ReferenceError: Can't find variable: Notification`. Chromium: `addInitScript(() => delete window.Notification)` then open `/` -> same. Cause (CODE-READ + above): `member-app/app/composables/usePushNotifications.ts` `checkSupport()` runs `permission.value = Notification.permission` unguarded in `onMounted`; `PushPermissionBanner` is mounted on `pages/index.vue:222`. Also kills offline cold start of the home page in WebKit. (Installed PWAs have `Notification`, so the impact is the browser-tab use case and any browser without it.)
2. **S2, REPRODUCED (Chromium + WebKit) - `/entry` (branch entry QR landing page) never leaves the loading spinner.** Repro: logged in, open `http://localhost:3302/entry#sometoken` -> "載入中..." forever. Cause (CODE-READ + DOM): `layouts/default.vue:23` hides the slot while `isAuthChecking` (default true), but `pages/entry.vue` only calls `checkAuth()` in its own `onMounted`, which never runs because the page is not rendered, and the page has no `middleware: 'auth'` / no `definePageMeta`. Scanning the branch QR from a cold start therefore cannot work; offline shows the same spinner (no message).
3. **S3, REPRODUCED - coach offline lists show wrong empty/"not found" states.** After visiting `/students`, `/lessons`, `/library` and one detail each online: offline `/students` "共 0 位指派學員 / 尚未有指派的學員", `/lessons` "尚未建立教案", `/library` "沒有找到教學資源", details "找不到學員資料 / 找不到教案 / 找不到教學資源". Only classes, schedule, profile are cached. Needs an offline notice or cached data instead of a false empty state.
4. **S3, REPRODUCED - no staleness indicator; expired or uncached data shown as empty states (member).** Repro: `b8d.mjs` (age every `cache` record 2 h, go offline): `/fitness/workouts` "還沒有運動紀錄", `/bookings` "當天沒有排定課程", profile fields "-"; `/contracts`, `/profile/payments`, `/profile/checkins` offline "目前沒有...記錄" + error banner. `isOfflineData`/`lastSyncAt` are set in composables and read by no page/component (grep).
5. **S3, REPRODUCED - push failure messages are generic.** No VAPID: 503 `PUSH_NOT_CONFIGURED` -> toast "開啟推播通知失敗"; endpoint rejected (400) -> same toast; permission denied shows the "已封鎖" badge only. (`profile/notifications.vue:140-148`.)
6. **S4, REPRODUCED - Escape does not clear the coach student search in WebKit** (value stays). Relies on native Chromium `type=search` behaviour.
7. **S4, REPRODUCED - input font 15 px** on the pages listed above (iOS zoom-on-focus risk; `maximum-scale=1`, `user-scalable=no` is still in the member viewport meta and fails Lighthouse `meta-viewport`). Real iOS behaviour NOT TESTED.
8. **S4, SEEN (WebKit + Chromium DOM) - coach account pages: back links default blue `rgb(0,0,238)`, last list row under the tab bar, buttons not full width** (`shots/wk4-wk-coach_account*.png`).
9. **S3?, REPRODUCED (3/3) - WebKit Desktop Safari UA + service worker: `page.goto('/')` after login fails** ("Cannot find web frame for the frame id"; previously "Navigation cancelled"). Works with SW blocked. Possibly a Playwright artefact: needs real macOS Safari.
10. **S4, SEEN - update reloads under the user without a prompt** (unchanged design; mid-form loss not tested).
11. Note (not a bug): pending workouts/measurements/cancelled bookings are now visible in lists while queued; duplicates seen in WebKit lists were my second browser's separate queued rows, not double replay.

## 4. Questions
- Member/coach theme colours in the manifests (`#10b981` green, `#3b82f6` blue) differ from the design system's `#007AFF`; intended?
- Should offline pages show last-sync time ("資料更新於 ...") per product-decisions? Not implemented.
- Should `/entry` work for a not-yet-logged-in member (login then return with the token)? Currently no message at all.

## 5. Needs a real device (checklist)
- [ ] Add to Home Screen on iOS 17/18: icon (180 px apple-touch + maskable safe zone), name, splash (no `apple-touch-startup-image`), `black-translucent` status bar overlap with header, safe-area top/bottom, home-indicator vs bottom nav.
- [ ] Bug 1: open member app in a normal iOS Safari tab (not installed): home must render; then installed mode.
- [ ] Standalone cold start offline (airplane mode) for member AND coach; coach account pages; eviction of SW/caches/IndexedDB by iOS (7-day ITP for non-installed).
- [ ] Web Push on iOS 16.4+ installed app with real VAPID keys: permission prompt, real `pushManager.subscribe`, real FCM/APNs delivery of a `test` push, notification click. (Real delivery was NOT tested here, subscribe was stubbed.) Also Chrome Android / Firefox real endpoints.
- [ ] Focus zoom on 15 px inputs with `maximum-scale=1` (bug 7); Escape in search (bug 6) with a hardware keyboard.
- [ ] Real macOS Safari: bug 9 (SW + hard navigation to `/`).
- [ ] Camera QR scanning permission persistence (member `/entry` flow after bug 2 is fixed; coach scanner), `100vh`/dynamic toolbar and keyboard overlay on forms with sticky action bars.
- [ ] Background/foreground: iOS suspends tabs; the new sync-on-open path and `visibilitychange` on resume; queue survival after the app is killed.
- [ ] Safari private mode / Lockdown mode IndexedDB availability.
- [ ] Android Chrome install prompt (`beforeinstallprompt`) with the maskable icon.

## 6. Not done / limits
- Real push delivery and real `pushManager.subscribe` (headless Chromium: "push service not available"); WebKit not tested for push, B8 staleness, or update flow.
- Coach update flow and coach cache expiry not separately tested (same plugin).
- Lighthouse only on member `/login`, desktop budget `lighthouserc.cjs` not used.
- Mid-session update behaviour, offline create-then-edit of a pending workout through the UI.

## 7. Cleanup
- Deleted `frontend/apps/member-app-qa` and `frontend/apps/coach-app-qa` from the snapshot (verified `ls frontend/apps` = admin-web, coach-app, member-app).
- Stopped by PID (recorded in `r3-pwa/final-pids.txt`, `backend-pids-*.txt`): both wrangler servers with workerd children (3302, 3303) and my backend 8340 (two instances over time). Ports 3302/3303/8340 no longer answer. The shared QA stack (8256, 3201-3203) and the user's servers were untouched and answered 200.
