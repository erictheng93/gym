# Verify: external integrations (notifications, payments, social login)

Snapshot: `scratchpad/snapshot/gym` (after the user's LINE-service / payment-function deletion). Date 2026-12-09.
All raw evidence, scripts and outputs: `scratchpad/verify-integrations/` (`*-results.txt`, `requests.jsonl` = every request the fakes received, `backend.log`, `cron-expiry-run*.txt`).

## 1. Setup used

- Own DB `gym_nexus_qa_integrations` (postgis, pg_trgm, uuid-ossp; `db:push --force`, `db:seed` from the snapshot) — `reset-db.sh`.
- Own backend on :8157 from the snapshot `backend/` (`start-backend.sh`, env on the command line from `env.sh`, no `.env`; `NODE_ENV` unset ⇒ OTP dev mode OFF, production behaviour). `RELAX_RATE_LIMITS=true`, `ENABLE_CRON=false`; cron jobs were run by importing the job functions (`run-cron.sh` → `run-cron.mts`).
- `preload.mjs` loaded with `NODE_OPTIONS=--import`: rewrites `fetch()` to hard-coded provider hosts to the local fake and BLOCKS every other non-local `fetch`/`http(s).request`. `egress.log`: 0 blocked calls, i.e. nothing tried to reach a real provider.
- Fake providers `fake-providers.mjs`: HTTP :8160, HTTPS :8161 (self-signed, `NODE_TLS_REJECT_UNAUTHORIZED=0` for the backend only). SMTP sink: throwaway `axllent/mailpit` container `gymqa-mailpit` on 11025/18025.

| Provider | Base URL overridable by env? | How intercepted |
|---|---|---|
| SMTP | yes (`SMTP_HOST/PORT`) | mailpit container |
| Mitake send | yes (`MITAKE_API_URL`, also per-branch `mitake_api_url`) | env → fake |
| Mitake balance (`SmQuery`) | **no** (hard-coded `services/sms.ts:619`) | preload rewrite (never called by product) |
| Web Push | endpoint comes from the subscription | subscriptions pointed at `https://127.0.0.1:8161/push/*` |
| Stripe | n/a (webhook-only, no outbound call) | signed payloads with `whsec_qa_dummy` |
| ECPay | n/a (callback-only; `ECPAY_API_URL` read but unused) | callbacks signed with dummy HashKey/IV |
| LINE Pay confirm | yes (`LINEPAY_API_URL`) | env → fake (fake also checks the request HMAC) |
| Google / LINE / Apple OAuth | **no** (hard-coded `routes/member-oauth.ts:101-129`) | preload rewrite; fake token/userinfo endpoints; code = base64 JSON profile |

## 2. Status matrix

VP = VERIFIED-PASS, VF = VERIFIED-FAIL, CR = CODE-READ-ONLY, NV = NOT VERIFIABLE LOCALLY.

| Integration | Wired into a product flow? | Request format | Success path | Failure path | Idempotency / security |
|---|---|---|---|---|---|
| Email – login OTP | VP `member-otp.ts:298` | VP (zh-TW, UTF-8, HTML only) | VP mail received, verify → tokens | VF: SMTP hang = 30 s, then "sent" 200, code stays valid (B10) | VP no code in logs |
| Email – email-change OTP | VP `member-profile.ts:685` | VP | VP | CR (code deleted if send fails) | VP |
| Email – password reset | VP `member-auth.ts:587` | VP link `MEMBER_APP_URL/auth/reset-password?token=…` | VP reset works once, 2nd use `INVALID_TOKEN` | CR | VP single-use token; fallback base `http://localhost:3000` (B13) |
| Email – contract expiry | VP cron `contract-expiry.ts:114` | VP | VP for 7/3/1 days only (B4) | VF reminder lost when SMTP down (B5) | VP no duplicates on re-run; VF ignores opt-out (B6) |
| Email – welcome / booking confirmation / receipts | **No** (`sendWelcome`, `sendBookingConfirmation` have no caller; no receipt email exists) | – | – | – | – |
| Email – per-branch SMTP (`branch_notification_config.smtp_*`) | **No**: always the env SMTP (VP: 台中 branch with `smtp_host=smtp.branch.invalid` still sent via env) | – | – | – | – |
| SMS (Mitake) – phone OTP | VP `otp.ts:175` | VP for the code's format; UNCONFIRMED against Mitake (B8) | VP SMS logged, verify → tokens | VF: timeout hangs > 200 s (B7); status-code table wrong (B8) | VP code masked in `sms_logs`; phone in console log (B15) |
| SMS – per-branch config | VP (only by SQL; no admin endpoint/UI) | VP branch creds + URL used | VP | – | creds stored plaintext (B15) |
| SMS – other templates (reminders, expiry, cancel, payment, welcome) | **No** (`buildSmsMessage` only used for `otp`) | – | – | – | – |
| SMS usage / balance | **No** endpoint (`getUsageStats`, `checkBalance` uncalled); only `/api/dashboard/sms-coverage` (VP) | – | – | failed sends are costed (B14) | – |
| LINE Messaging (notifications) | **No** — gone; schema/docs remnants (§5) | – | – | – | – |
| Web Push | Only `POST /api/member/push/test` (`member-push.ts:254`) | VP aes128gcm, VAPID JWT `aud`=endpoint origin, TTL 2419200 | VP 201 counted | VP 410/404 deleted, 500 kept (no `error_count` update) | **VF SSRF (B1)** |
| Campaigns | **No send** (CRUD + ROI only, `routes/campaigns.ts`) | – | – | – | – |
| Booking reminders | **No sender** (templates only, `sms.ts:373-377`) | – | – | – | – |
| Session cancel / transfer / waitlist | In-app `notifications` rows only (`coach-classes.ts:534`, `contracts.ts:1111`, `booking.ts:95,109`); CR | – | – | – | – |
| Billing cron | VP SaaS invoices only, no payment, no email | – | VP | – | VP re-run safe (unique `invoice_number`); overdue subs catch up one period per run |
| Stripe | Webhook only; **no initiation** | VP `t=,v1=` HMAC, 300 s tolerance, multi-v1 | VP | VP | VP replay/concurrency/underpay; refunds unhandled (B11) |
| ECPay | Callback only; **no initiation** | **VF CheckMacValue (B2)** | VP only with the backend's own MAC | VP | VP replay/concurrency/underpay/SimulatePaid |
| LINE Pay | Confirm redirect only; **no Request API call** | VP signed confirm (fake validated HMAC), 19-digit id kept | VP | VP 1150/500 → error page; VF underpaid → "success" page (B12) | VP; 5 concurrent → 5 confirm calls (B12) |
| Google login / link | VP (needs pre-linked account) | VP token request; no PKCE/nonce (B9) | VP | VP | VP state single-use + browser-bound; email match never logs in |
| LINE login / link | VP same as Google; email never used | VP | VP | CR | VP |
| Apple login / link | VP via fake | id_token not verified (B9) | VP | CR | VF accepts forged/unsigned token with wrong aud/iss (B9) |

## 3. Baseline claims — current truth

| Claim | Now |
|---|---|
| No way to START an online payment | **Confirmed.** Nothing inserts a `PENDING` gateway payment (grep: only `payment-webhooks.ts:93` touches PENDING). Staff `POST /api/payments` writes `COMPLETED` rows (`payments.ts:479`). member-app has no payment/checkout page; admin-web only offers LINE_PAY as a manual method label. LINE Pay confirm redirects to `FRONTEND_URL/payment/success` and `/payment/error`, which do not exist in member-app (`app/pages`). For the tests I inserted the PENDING rows with SQL (`mkpay.sh`). |
| Campaigns never send | Confirmed (CR). |
| Booking reminders: templates, no sender | Confirmed (CR). |
| Expiry at 7/3/1 vs PRD 30/14/7 | Confirmed by running the job (B4). |
| SEC-04 LINE Pay webhook signature bypass | **Fixed**: `POST /api/payments/webhook/linepay` → 401 without/with wrong `X-Line-Signature`, 200 with valid HMAC — and it only logs, changes nothing (`payment-webhooks.ts:252-294`). |
| SEC-05 public payment status + underpayment | **Fixed**: `getPaymentStatus` deleted; all `/api/payments/*` GETs → 401 unauthenticated; underpaid Stripe/ECPay/LINE Pay never complete the payment. |
| Phone OTP 503 without SMS provider | Confirmed in code (`member-otp.ts:241-249`), not re-run (my instance had Mitake configured). With a provider but a failing send the API answers 200 "sent" by design (anti-enumeration). |
| Social buttons do nothing visible when unconfigured | Confirmed: shared stack :8056 `/providers` → `[]`, `/google/init` → 400 `OAUTH_NOT_CONFIGURED`; member-app `login.vue:22` always renders all 3 buttons (`useSocialAuth.ts:117-121` hard-codes them; `fetchEnabledProviders` unused) and never renders `useSocialAuth().error`. CODE-READ for the UI part. |
| LINE after deletion | See §5: LINE **login** is live; LINE **notifications** are gone but half-wired leftovers remain. |

## 4. Bugs

**B1 (S1 security) Web Push subscribe accepts any https URL → blind SSRF.** `routes/member-push.ts:41-48` only checks `z.string().url()`; `POST /test` (and any future sender) POSTs to it from the backend. Reproduced twice:
```
POST /api/member/push/subscribe  X-Member-Token: <member>
{"endpoint":"https://127.0.0.1:8161/internal-admin/v1/reboot?confirm=1","keys":{"p256dh":"<P-256 pub>","auth":"<16B>"}}
POST /api/member/push/test   → {"sent":1}
fake received: 8161 POST internal-admin /v1/reboot {'confirm': '1'} -> 404
```
Any member can make the server POST to any internal https host/port/path/query (http:// is upgraded to TLS by web-push, so plain-http targets fail). Fix: allow-list push-service origins (fcm.googleapis.com, *.push.services.mozilla.com, *.notify.windows.com, web.push.apple.com …). Related (CR): subscribing an endpoint already owned by another member silently moves it to the caller (`member-push.ts:97-117`).

**B2 (S2 money) ECPay CheckMacValue differs from ECPay's algorithm whenever a field contains a space → every real ECPay payment callback is rejected.** `services/payment.ts:117-132` uses `encodeURIComponent` (space → `%20`); ECPay's documented algorithm is .NET URL-encode (space → `+`) then lower-case and restore `-_.!*()`. Proof: `ecpay_mac.py` on ECPay's published example (HashKey `pwFHCqoQZGmho4w6`, HashIV `EkRm7iFT261dpevs`, MerchantTradeDate `2023/03/12 15:30:23` …) gives `6C51C9E6…B840` with the documented algorithm (the value in ECPay's docs as I remember it — confirm against the doc) and `EA8B9EF2…7753` with the backend's. Real callbacks always carry `PaymentDate`/`TradeDate` with a space. Reproduced twice (`ecpay-results.txt`, E0): documented-algorithm MAC + spaces → `0|ErrorMessage=Invalid CheckMacValue`, payment stays PENDING; same without spaces → `1|OK`, contract PAID/ACTIVE. The unit tests compute the MAC with the same code, so they cannot catch it (`tests/payment-service.test.ts:281-286`, `tests/payments-real-db.test.ts:186`). Also: ECPay asks for a case-insensitive compare; lower-case MAC is rejected (E3c). Severity S2 today only because nothing starts ECPay payments.

**B3 (S2) No online-payment initiation anywhere (Stripe Checkout, ECPay AioCheckOut, LINE Pay Request).** All three webhook paths only act on PENDING rows that nothing creates; `ECPAY_API_URL` and `STRIPE_PUBLISHABLE_KEY` are read but unused; LINE Pay success/error pages do not exist in member-app. Startup log calls ECPay and LINE Pay "LIVE" whenever the URL is not the sandbox one (`payment.ts:104-111`), which is misleading while they cannot take payments.

**B4 (S3) Contract-expiry reminders at 7/3/1 days, PRD says 30/14/7 (`PRD.md:393`).** `cron/contract-expiry.ts:57`. Ran the job (twice) on contracts ending in 30/14/7/3/1/0/−1 days: emails for 7, 3 (×2, incl. a seed contract), 1; none for 30, 14 or 0 (expiry day); −1 → contract EXPIRED + `contract_logs`. Re-run: no duplicates (`notifications` dedupe per contract+offset). The reminder rows are staff-facing (`branch_id` set, `target_member_id` and `tenant_id` NULL), so the member notification centre never shows them; no push/SMS/LINE either.

**B5 (S3) A failed expiry email is never retried and the job logs "Notified".** The `notifications` row is written before sending and the email result is ignored (`contract-expiry.ts:104-121`). Reproduced: mailpit stopped, `QAEXP-7b` (7 days) → `[Email] Send failed: ECONNREFUSED`, `[ContractExpiry] Notified 吳姿穎…`; mailpit restarted, re-run → nothing sent, member106 got 0 mails.

**B6 (S3) Member opt-out is ignored.** member104 saved `PUT /api/member/notifications/preferences {"channels":{"email":false,…},"types":{"contract_expiry":false}}` (200) and still received `會籍即將到期提醒 - 還剩 3 天`. No sender reads `members.tags.notificationPreferences` or the `push_subscriptions.notify_*` flags; quiet hours/`smsFallback` are stored only.

**B7 (S3) No timeout on Mitake (and LINE Pay / OAuth) fetches.** Fake Mitake not answering → `POST /api/member/otp/send` still open after 200 s (curl gave up), with a live OTP in `otp_tokens` for 0988102102. `sms.ts:297`, `payment.ts:160`, `member-oauth.ts:197,245` use `fetch` without `AbortSignal.timeout`.

**B8 (S3, UNCONFIRMED vs real Mitake) Mitake request/response handling likely wrong.** Request seen by the fake: `POST /api/mtk/SmSend?username=…&password=<redacted>&dstaddr=886911111111&smbody=【Gym Nexus】您的驗證碼是 744007…&encoding=UTF8` with empty body. From my knowledge of Mitake's HTTP API (please check against their current spec): the `api/mtk/SmSend` endpoint takes `CharsetURL=UTF-8` (not `encoding=UTF8`, a parameter of the old `SmSendGet.asp`), else Chinese is read as Big5; `dstaddr` is documented as `09xxxxxxxx`; the account password should go in the POST body rather than in the URL. The status table (`sms.ts:534-552`) disagrees with Mitake's: there `2`/`4` mean delivered (treated here as "帳號或密碼錯誤"/"傳送內容不正確"), `e` means wrong username/password (shown as "黑名單拒絕" — seen in the log for the bad-credentials reply), `*` system error. HTTP 500 from Mitake is logged with `statuscode:null, error:null`. No `clientid` (Mitake's duplicate guard on retries).

**B9 (S3 security hardening) OAuth: no PKCE / nonce; Apple and LINE id_tokens not verified.** `getUserInfo` decodes the Apple id_token payload without checking signature, `aud`, `iss` or `exp` (`member-oauth.ts:229-238`). Reproduced (O9b): link with a forged unsigned token `aud=evil.client, iss=https://evil.example` → `已成功連結 apple 帳號`. The token only comes from the server-to-server token call, so it is low risk while TLS holds, but nothing binds it to this client. The authorize URL has no `code_challenge`/`nonce` (O0). Positives (VP): state single-use and bound to a browser verifier + provider + purpose; a link state cannot log in; redirect must equal `MEMBER_APP_URL/auth/callback/<p>` (foreign → `REDIRECT_MISMATCH`); a provider email matching a member — verified or not, any case — never logs in (409 `LOGIN_TO_LINK`), so no account takeover; unknown users get `needsRegistration` (no self-signup, matches the callback page).

**B10 (S3) OTP login email failure is invisible.** SMTP hanging → 30.1 s, then 200 "驗證碼已發送"; `otp_send_logs.success=f`, the code is kept (the email-change path deletes it; the login path does not, `member-otp.ts:298-348`).

**B11 (S3) Gateway refunds are not handled.** Stripe `charge.refunded` → 200, logged as unhandled; payment stays COMPLETED, contract PAID/ACTIVE (S9). LINE Pay `refund` event only logs. Refunds must be recorded by staff by hand (and staff REFUND rows do not lower `paid_amount`: `contract-payment.ts:51` counts INCOME only).

**B12 (S4) LINE Pay confirm edge cases.** (a) LINE Pay reports less than the amount → payment stays PENDING but the browser goes to `/payment/success` (L6). (b) 5 concurrent loads of the confirm URL → 5 confirm calls to LINE Pay (L9); the real API would fail 4 → those users see the error page although paid. (c) Underpaid Stripe/ECPay events are acknowledged (200 / `1|OK`) and only a console warning remains — no row records the money received.

**B13 (S4) Password-reset link falls back to `http://localhost:3000`** when `MEMBER_APP_URL` is unset (`member-auth.ts:585`; member-app runs on 3002, OAuth uses 3002 as fallback). With it set, links are correct (VP).

**B14 (S4) SMS cost is charged for failed sends.** `sms_logs` rows for the bad-auth and HTTP 500 replies have `delivery_status=failed, total_cost=0.50` (`sms.ts:286,590`).

**B15 (S4) Secrets / PII at rest and in logs.** Clean: no password, OTP, reset token, webhook secret or provider token in `backend.log` (grep in §6). Findings: phone numbers in console (`[SMSService] SMS sent to 886911111111`); full push endpoint URLs (capability URLs) in `[Push] Send failed` dumps; provider access + refresh tokens stored plaintext in `member_social_accounts` (`RT-secret-g-100`) and returned to the browser as `tempToken` for unlinked users (O5/O8) although nothing uses them; Mitake/SMTP passwords, LINE tokens and VAPID private keys plaintext in `branch_notification_config`.

**B16 (S3) Phone OTP cannot reach members whose phone is stored as +886.** Staff can save `+886 988 104 104` (`PATCH /api/members/:id` → 200). OTP login only accepts `09…` (`member-otp.ts:128`) and matches `translate(phone,'- ','')` exactly (`:175`), so `0988103103` for a member stored `+886988103103` → `otp_send_logs: 會員不存在或已停權`, no SMS.

## 5. LINE after the deletion

- Live: LINE **Login** (`member-oauth.ts`, env `LINE_CHANNEL_ID/SECRET`) — VP via fake. Scope requests `openid email` but the id_token/email are ignored.
- Gone: every LINE Messaging send (`services/line.ts` deleted; grep finds no reader of `line_enabled`, `line_channel_access_token`, `line_channel_secret`, `line_message_logs`).
- Half-wired leftovers: schema columns + `line_message_logs` table (`db/schema.ts:1486-1551`); `GET /api/member/notifications/channels` reports LINE as a "connected" notification channel when a LINE login is linked, and preferences accept `channels.line`; docs still tell ops to set `LINE_CHANNEL_ACCESS_TOKEN` / `LINE_MESSAGING_CHANNEL_SECRET` (`backend/.env.example:54-57`, `docs/environment-variables.md:103-104`, `docs/deployment-runbook.md:90-91`, `README.md:224`). Question for the owner: drop these, or is LINE messaging planned?

## 6. Commands and evidence (abridged)

- Email: `mailpit /api/v1/messages` — `您的登入驗證碼` → member1, `密碼重設請求` → member2 (link `http://member.qa.test/auth/reset-password?token=…`), `您的 Email 驗證碼` → m1.new; no `${`, `{{`, `undefined` or `null` in bodies.
- SMS happy path: `curl -d '{"type":"phone","identifier":"0911-111-111"}' :8157/api/member/otp/send` → fake request above; `sms_logs`: `886911111111|otp|…驗證碼是 ******…|43|1|<msgid>|1|submitted|0.50`; verify → tokens. Per-branch: 台中 row in `branch_notification_config` → `/branch-taichung/SmSend taichung-user 886988112112`, cost 0.80.
- Failure modes: `sms-fail.sh` (bad-auth / 500 → 200 to the client, `sms_logs.failed`, `otp_send_logs: SMS 發送失敗`, OTP deleted; timeout → hang).
- Payments: `test_stripe.py`, `test_ecpay.py`, `test_linepay.py` (outputs in `*-results.txt`). Highlights: valid → payment COMPLETED with `receipt_no`=gateway id, contract PAID, DRAFT→ACTIVE (product decision 5a); replay, different-transaction duplicate, 5 concurrent duplicates → counted once; wrong/missing/stale/tampered signature → 401/400 (Stripe), `0|…Invalid CheckMacValue` (ECPay); underpaid / no amount / `payment_status=unpaid` / `SimulatePaid=1` / failed RtnCode → not completed; partial 1000/3000 → PARTIAL, stays DRAFT; expired-then-completed → completed; unknown id → safe 200; malformed Stripe `payment_id:"abc"` → 500 (Stripe would retry for days; S4).
- Push: `aes128gcm`, `Authorization: vapid t=<JWT {"aud":"https://127.0.0.1:8161","exp":…,"sub":"mailto:qa@qa.test"}>, k=<pub>`; after `/test` the 410 subscription is deleted, the 500 one kept.
- Cron: `cron-expiry-run1.txt`, `cron-expiry-run2.txt`; billing run 4× on a subscription two periods overdue → 3 invoices (Oct/Nov/Dec), 4th run none.
- Secrets grep over `backend.log` (0 hits each): Mitake/SMTP/LINE Pay/Google passwords and secrets, `whsec_`, `sk_test`, all OTP codes issued, `token=eyJ`, `RT-secret`, `AT.eyJ`, member JWTs.

## 7. Needs real sandbox credentials

- **SMTP**: real relay (SPF/DKIM/DMARC alignment of `SMTP_FROM`, spam placement of HTML-only mails, TLS on 465/587).
- **Mitake**: test account → confirm `CharsetURL` vs `encoding`, `dstaddr` format (`09…` vs `886…`), status-code meanings (B8), `SmQuery` balance format, real delivery of Chinese text and segment billing.
- **Web Push**: real FCM / Mozilla / Apple (web.push.apple.com) endpoints and a real browser subscription (payload decrypts, notification shows, 410 on unsubscribe, iOS PWA).
- **Stripe**: test-mode account — but first a Checkout Session creator must exist; then `stripe listen`/CLI-signed events, TWD minor-unit handling of `amount_total`, refunds/disputes.
- **ECPay**: stage merchant (`2000132` / `payment-stage.ecpay.com.tw`) — confirm B2 against a real `ReturnURL` callback; needs an AioCheckOut form generator first.
- **LINE Pay**: sandbox channel — Request API is not implemented; confirm-API behaviour on duplicate confirm, real `info.orderId`, refund API.
- **Google / LINE / Apple**: real client ids, registered redirect URIs, Apple client-secret JWT (ES256, ≤ 6 months), Apple `form_post` through the member-app Nitro route `server/routes/auth/callback/apple.post.ts`, LINE email permission.

## 8. Not done / limits

- No browser run of member-app/admin-web (UI conclusions are code reads).
- Phone-OTP 503 with no SMS anywhere and SMS coverage for branch-only credentials were not re-run (would need a restart without `MITAKE_*`).
- Coach session-cancel / transfer / waitlist in-app notifications were not exercised (not external integrations; code-read).
- The Mitake and ECPay format claims rest on my knowledge of their public docs (ECPay corroborated by the matching documented test vector); no live provider was contacted.
- Cleanup: backend (PID 82779 + child 82788), fake server, and the `gymqa-mailpit` container were stopped/removed. Database `gym_nexus_qa_integrations` was left in place (contains QAINT-/QAEXP- rows). Folder `verify-integrations/old-run/` holds an interrupted earlier attempt that had been started from the real repo on ports 18900/18901; it was discarded and everything above was redone from the snapshot.
