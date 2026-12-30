# Gym Nexus 安全架構文檔

**更新日期：** 2026-12-10
**版本：** 2.0.0

本文檔描述目前程式碼中實際存在的安全機制（backend：Hono.js + Drizzle + PostgreSQL；frontend：Nuxt 4）。弱點與修補歷史見 [`SECURITY_AUDIT_REPORT.md`](SECURITY_AUDIT_REPORT.md)（針對 commit `e043d17` 的稽核快照，部分項目之後已修復，未隨程式碼更新）。

## 前端安全措施

### 1. 安全標頭與 CSP

admin-web、member-app、coach-app 皆在 `nuxt.config.ts` 的 `routeRules`（及 `nitro.routeRules`）設定：

| 標頭 | 值 |
|------|-----|
| X-Frame-Options | DENY |
| X-Content-Type-Options | nosniff |
| X-XSS-Protection | 1; mode=block |
| Referrer-Policy | strict-origin-when-cross-origin |
| Permissions-Policy | camera=(), microphone=(), geolocation=()（admin-web 為 `geolocation=(self)`） |
| Content-Security-Policy | `default-src 'self'`、`object-src 'none'`、`base-uri 'self'`、`form-action 'self'`；`script-src` 含 `'unsafe-inline' 'unsafe-eval'` 與 `https://*.sentry.io`（admin-web 另允許 Google 腳本）；`connect-src` 為 `'self'`、localhost、Sentry 與 `API_BASE_URL`（admin-web 另含 Google APIs） |

`script-src` 仍含 `unsafe-inline` / `unsafe-eval`，屬已知的放寬項目。

### 2. 前端憑證儲存

- **admin-web（Staff）：** 後端設定 `gym_session` cookie，前端以 `credentials: 'include'` 呼叫；另將使用者資料備份於 localStorage（`gn_sess_ctx`，24 小時 TTL，僅 base64 編碼、非加密，不含 session 密鑰）以便重新整理後還原畫面。
- **member-app / coach-app：** JWT 存於 cookie（member：`member_access_token` 24 小時、`member_refresh_token` 7 天，`SameSite=Lax`，正式環境 `Secure`），以 `X-Member-Token` / `X-Coach-Token` 標頭送出；401 時自動 refresh，失敗即清除狀態並導向登入。

### 3. Sentry 錯誤追蹤

三個應用皆使用 `@sentry/vue`；admin-web 會略過預期的認證錯誤（`INVALID_TOKEN`、`TOKEN_EXPIRED`、`INVALID_CREDENTIALS`），並遮蔽 Session Replay 文字與媒體。

送出前一律經 `packages/shared/utils/sentryScrub.ts` 移除網址參數（會員搜尋字詞、重設密碼與 OAuth 權杖）：錯誤用 `beforeSend`、效能資料用 `beforeSendSpan`、錄影用 `beforeAddRecordingEvent`。SDK 11 預設逐筆傳送 span，`beforeSendTransaction` 不會執行，請勿改回。

**清除舊資料：** 2026-12-23（#270）之前的版本會把上述內容送到 Sentry。若部署過設有 `NUXT_PUBLIC_SENTRY_DSN` 的舊版：

1. 先部署新版，並讓使用者重新載入頁面；仍開著的舊頁面會繼續送出。
2. 在 Sentry 的 Traces 查 `query.search`、`url.query`、`url.full`，在 Issues 與 Replays 查含 `search=`、`token=` 的網址。
3. 少量：刪除相關的 issue 與 replay。單一事件無法刪除，只能刪整個 issue。
4. 大量或在 span 中：建立新的 Sentry 專案、換上新 DSN 並重新建置三個 app，再刪除舊專案。
5. 不刪除時，依方案保留 30–90 天後到期；Business／Enterprise 的 span 抽樣資料保留 13 個月。

參考：[移除資料](https://docs.sentry.io/security-legal-pii/scrubbing/server-side-scrubbing/)、[保留期限](https://docs.sentry.io/security-legal-pii/security/data-retention-periods/)。

## 後端安全措施

中介層位於 `backend/src/middleware/`，掛載順序見 `backend/src/app.ts`：CORS → `secureHeaders()` → compress → logger → apiLogger →（公開品牌路由）→ `authMiddleware` → `tenantMiddleware` → 各路由。

### 1. 三種認證

| 類型 | 機制 | 標頭 / Cookie | 位置 |
|------|------|---------------|------|
| Staff | 自有 session 模組（不透明隨機 token，資料庫 `sessions` 只存其 SHA-256，效期依租戶 sessionTimeout 設定，cookie `gym_session`，`SameSite=Lax`、正式環境 `Secure`） | Cookie，或 `Authorization: Bearer <token>` | `auth/staff-session.ts`、`middleware/auth.ts` |
| Member | 自簽 HS256 JWT（access 1 小時、refresh 7 天，含 `sid` 裝置 session 與 `tokenVersion`） | `X-Member-Token` | `services/member-jwt.ts`、`middleware/member-auth.ts` |
| Coach | 同 Member 機制（`COACH_JWT_SECRET`），且須為有效教練職稱的在職員工 | `X-Coach-Token` | `services/coach-jwt.ts`、`middleware/coach-auth.ts` |

- **Staff：** 密碼以 argon2 雜湊；登入失敗統一回覆「電子郵件或密碼錯誤」。`POST /api/auth/refresh` 在同一 transaction 內刪除舊 session 並建立新的（舊的已不存在則 401，併發 refresh 只有一個成功）；`POST /api/auth/change-password` 遞增 `users.tokenVersion`、作廢該使用者所有 session 並呼叫 `invalidateAuthChecks()`。`requireAuth` 拒絕停用帳號（403 `ACCOUNT_DISABLED`）；`requireRole(...roles)` 檢查 `user.role`。
- **Member / Coach：** 中介層驗證 JWT 簽章後，再檢查 (a) 裝置 session 未被撤銷（`isDeviceActive`）、(b) 資料庫中的 `tokenVersion` 相符且帳號有效（會員未 `BANNED`；教練帳號啟用、在職、職稱為教練）。`requireMember` / `requireCoach` 在無有效身分時回 401。
- **正式環境密鑰檢查：** `MEMBER_JWT_SECRET`、`COACH_JWT_SECRET`、`CHECKIN_QR_SECRET` 在 production 必須設定、長度至少 32 且不得為已知預設值；`CHECKIN_QR_SECRET` 另不得與其他 JWT / session 密鑰相同，否則啟動即失敗。
- **敏感資料加密**。API 以 AES-256-GCM 加密會員證號（`members.id_number`）、教練筆記內容（`coach_notes.content`）、上課紀錄的會員狀況與教練備註（`class_records.member_condition`、`class_records.coach_notes`）、歷史合約正文與筆跡（`legacy_contract_documents.content`、`legacy_contract_documents.signature`）、無 R2 時存在資料庫的簽名與合約 PDF（`files.local_content`），以及分店三竹簡訊密碼（`branch_notification_config.mitake_password`）；每次產生新的 12 位元組 IV，驗證資料（AAD）綁定表、欄位與列 ID（三竹密碼綁定分店 ID）。資料庫 CHECK 拒絕明碼。會員證號、歷史合約標題、正文、筆跡與資料庫檔案內容不寫入稽核紀錄；教練筆記與上課紀錄以密文寫入稽核紀錄，管理員可還原但操作紀錄頁僅顯示「已加密」。會員證號不供搜尋或查重，管理員與店長可在明細、新增及修改回應讀取全碼，清單一律遮罩。登入驗證碼（`otp_tokens.code`）改存 HMAC-SHA256 雜湊值，社群登入不保存原始個人資料（`raw_profile`）。
- **資料加密金鑰**。用 `openssl rand -hex 32` 產生獨立的 `PERSONAL_DATA_KEY`，保存在密碼管理器，與備份分開。正式環境會檢查格式與共用密鑰，並對證號、教練筆記、上課紀錄、歷史合約正文與筆跡及資料庫簽名 PNG 各抽樣最多五筆試解，任一來源取樣全部失敗就停止啟動。異地備份另以獨立的 `BACKUP_ENCRYPTION_KEY` 經 `rclone crypt` 加密後上傳。這項保護無法抵禦持有金鑰與資料或可讀明碼帳號的人。

#### 員工 session（`auth/staff-session.ts`）

- **Token：** 登入時以 `crypto.randomBytes(32)` 產生 base64url 不透明 token，交給 cookie 及登入 / refresh 回應的 `token`。資料庫 `sessions.id` 只存 token 的 SHA-256（hex），不存 token 本身；以雜湊值當 token 送出會被拒絕。
- **效期：** 依租戶 `sessionTimeout`。每次驗證時，已過期（現在 ≥ `expires_at`）即刪除該列並回 401；剩餘效期不足一半時延長為完整效期並重發 cookie（滑動續期，沿用 Lucia v3 規則）；租戶縮短逾時後，超出新上限的既有 session 會被壓回上限。
- **Cookie：** `gym_session=<token>; HttpOnly; Max-Age=34560000; Path=/; SameSite=Lax`，正式環境另加 `Secure`；登出或無效時回 `Max-Age=0` 的空值 cookie。Cookie 本身 400 天，實際效期由資料庫 `expires_at` 控制。
- **建立：** 寫入 session 前在同一 transaction 以 `FOR SHARE` 鎖住使用者列，帳號須啟用且 `tokenVersion` 與呼叫端驗證時相同，否則回 401；與此同時進行的停用或重設密碼不會留下可用的 session。
- **改密碼：** 員工、教練、會員只在密碼雜湊仍是剛驗證過的那一個時寫入，不會覆蓋同時完成的重設。
- **撤銷：** 登出刪除該筆；改密碼、管理員停用或重設密碼刪除該使用者全部 session；轉任教練的帳號在下次請求時刪除該筆。
- 2026-12 由 Lucia v3 換成自有模組時一次切換，舊格式 session 由 migration `0025_hashed_staff_sessions.sql` 清除，員工須重新登入。

### 2. 裝置 session 與 refresh rotation（`services/device-sessions.ts`）

- 每次會員 / 教練登入產生一個裝置 session id（`sid`），access 與 refresh token 共用。
- Refresh token 一次性：`updateDeviceSession(app, sid, spentJti)` 在 PostgreSQL transaction 內以 advisory lock 序列化同一裝置的 refresh / logout，將 `jti` 寫入 `app_spent_refresh_tokens`；若該 `jti` 已使用（重放或同時雙重 refresh），整個裝置 session 被寫入 `member_revoked_sessions`（偵測到重用即撤銷整個 token 家族，含贏家剛簽發的新 token），要求重新登入（`INVALID_REFRESH_TOKEN`）。
- 登出同樣撤銷該裝置 session。過期的撤銷 / 已使用紀錄會順帶清理。
- `isDeviceActive` 每次都讀資料庫、不經快取，因此任一副本上的登出會立即拒絕下一個請求。

### 3. 帳號有效性快取與失效通知（`services/auth-cache.ts`）

- 只快取「成功」的讀取授權（GET / HEAD），TTL 3 秒、最多 2048 筆；寫入與 token refresh 一律查資料庫。
- 帳號變更（改密碼、教練改密碼、員工狀態 / 職稱異動、職稱代碼變更等）呼叫 `invalidateAuthChecks()`：清除本地快取並送出 PostgreSQL `pg_notify('gym_auth_changed')`，其他副本收到後同步清除；通知失敗時其他副本最多 3 秒後自行過期。無法建立 LISTEN 時退回每次查詢資料庫。

### 4. 會員入場 QR（`services/checkin-qr.ts`）

- 會員 App 呼叫 `GET /api/member/check-in/qr-token` 取得 token：`base64url(payload).base64url(HMAC-SHA256)`，payload 含會員 id、租戶 id、`iat`、`exp = iat + 30 秒`、隨機 `jti`；簽章比對使用 `timingSafeEqual`。
- 櫃台掃描後送 `POST /api/check-ins`（`qrToken`），由後端驗證簽章與效期（`INVALID_QR` / `QR_EXPIRED`），會員身分取自 token 而非請求內容。
- 會員碼一次性使用：`jti` 保存在記憶體（每個 API 實例各自一份），多實例時重放另由同日重複入場檢查擋下（程式碼內已標註為已知限制）。

### 5. OTP（`services/otp.ts`、`routes/member-otp.ts`）

- 6 碼驗證碼以 `crypto.randomInt` 產生，效期 5 分鐘，比對使用 `timingSafeEqual`；內容不寫入日誌。
- `consumeOtp` 先以原子 `UPDATE` 累計嘗試次數（預設最多 3 次）再比對，並以條件更新確保驗證碼只能被消耗一次（防併發繞過）。
- 變更手機 / Email 的驗證碼綁定會員 id（`member:<id>:...`），與登入驗證碼分開。
- 簡訊未設定時 production 會失敗（`SMS_UNAVAILABLE`）；僅 development / test 會在回應中回傳驗證碼。
- `/api/member/otp/verify` 在建立識別碼計數前先套用每 IP 每 15 分鐘 100 次的上限（內網或未知位址略過，與 `/send` 相同）。
- 密碼重設連結只能使用一次；會員設定或變更密碼、Email 異動時一併作廢。
- 社群登入（Google / LINE / Apple）只綁定既有會員，不自助註冊（`docs/product-decisions.md` #8）。

### 6. 冪等性（`services/idempotency.ts`）

`runIdempotent` 讀取 `Idempotency-Key` 標頭（最長 255 字元）：以 `sha256(actor, key)` 為識別、`sha256(method, path, payload)` 為指紋，在 transaction 內以 advisory lock 序列化；相同 key + 相同請求回放已儲存的成功回應（保留 7 天），相同 key 但內容不同回 409。回應與業務寫入同一 transaction 提交。member-app 離線佇列的重送依賴此機制。

### 7. 速率限制（`middleware/rate-limiter.ts`、`middleware/client-ip.ts`）

- **記憶體內** fixed-window 計數（非 Redis），單一行程有效；key 數量上限預設 100,000（`RATE_LIMIT_MAX_KEYS`），滿載時對新 key 拒絕（429），不驅逐既有計數。回應含 `X-RateLimit-*` 與 `Retry-After`。
- 各限流器有獨立計數。員工、教練與會員密碼登入分別計算 IP 與正規化帳號的上限。`authRateLimiter`（Staff 登入）為每 IP 每分鐘 30 次。員工、教練與會員變更密碼依帳號 id 限制每 15 分鐘 10 次。會員 / 教練登入、OTP 發送（每分鐘 1 次、每小時 5 次，另有 IP 層級限制）、驗證、重設密碼、OAuth、入場、推播、評價、問題回報等路由各有自己的限制（`limitMax()` 在 test / `RELAX_RATE_LIMITS` 非 production 時放寬為 100）。
- **客戶端 IP：** `getClientIp` 預設使用 TCP 對端位址，忽略 `X-Forwarded-For`；只有設定 `TRUST_PROXY=<跳數>`（`true` 視為 1）時，才取 `X-Forwarded-For` 由右數第 n 個值（正式環境：Cloudflare edge → cloudflared → API，`TRUST_PROXY=1`）。`isPublicAddress` 用來偵測設定與代理鏈不符。
- 多個 API 實例時計數不共享（程式碼內已標註）。

### 8. CSRF

Staff 的工作階段使用 `SameSite=Lax` cookie，正式環境也設定 `Secure`。帶有員工工作階段 cookie 的寫入請求必須提供與 CORS_ORIGIN 清單完全相符的 Origin，缺少或不符時回傳 403。CORS 允許清單控制瀏覽器讀取跨來源回應。Member 與 Coach API 驗證的是 `X-Member-Token` / `X-Coach-Token`，這些標頭由前端程式送出。

### 9. 後端安全標頭與 CORS

`app.ts` 使用 Hono `secureHeaders()` 預設標頭與 CORS 允許清單（包含 `X-Member-Token`、`X-Coach-Token`、`Idempotency-Key` 等自訂標頭）。

### 10. 多租戶隔離（`middleware/tenant-context.ts`）

`tenantMiddleware` 從 session 使用者設定 `tenantId`（無則為 null），店長可存取的分店由員工資料決定；`requireTenant` 在沒有租戶時回 400。租戶隔離由各路由在查詢與寫入時加上 `tenantId` 條件實現（應用層過濾，**並未**使用資料庫 RLS）；Member / Coach 的租戶來自 JWT 內容。跨租戶 IDOR 是稽核報告中曾出現的類別，新增端點時須逐一確認。

### 11. 權限（RBAC）

- 後端以 `requireRole(...)` 依 `users.role` 控管端點。會員、合約、收款及報表的店長分店範圍取自其員工資料。後台以教練角色或教練職稱限制營收存取。
- 細粒度權限：`job_titles.permissions_config`（可被員工的自訂權限覆蓋）由 `GET /api/auth/me/permissions` 回傳有效權限，後端 `staffPermissions` 在受控模組依角色、職稱及個別員工設定檢查操作，路由另行限制薪資、分店範圍及核准權限。
- 職稱 / 員工狀態異動會呼叫 `invalidateAuthChecks()`，使教練等依賴職稱的授權即時失效。

### 12. 審計日誌

PostgreSQL 觸發器將受稽核資料表的變更寫入 `audit_logs`，以操作編號串起同一次請求，並遮蔽各表設定的敏感欄位。登入、密碼變更與匯出由應用程式記錄。資料庫觸發器會拒絕修改、刪除或清空紀錄。

管理員與店長可在 `/admin/audit-logs` 查詢。清單 API 為 `GET /api/audit-logs`，明細為 `GET /api/audit-logs/operations/:operationId`。管理員限本租戶。店長限管轄分店及指定租戶共用資料，薪資、考核與升遷紀錄僅管理員可見。

操作可以還原，除了密碼變更、合約簽名、線上金流收款、系統自動到期、教練手動結課、登入登出與匯出。後端依當初的請求路徑找到對應流程（`backend/src/services/revert/`），呼叫既有業務服務執行反向操作；沒有連帶影響的資料表則直接寫回舊值。

- **預覽**：明細 API 在交易中實際執行一次還原再回滾，回傳會發生的事（`effects`）或拒絕原因（`reason`、`conflicts`），不留下任何變更。
- **送出**：`POST /api/audit-logs/operations/:operationId/revert`，必填原因。鎖定資料後重新檢查，任一步驟失敗整筆回滾；同一操作只能還原一次，還原本身不可再還原。
- **權限**：店長限管轄分店，且需具備執行原操作的模組權限；帳號與職稱沿用階級、自我保護與最後管理者的限制。

規則見[還原流程設計](superpowers/specs/2026-12-22-audit-revert-flows-design.md)與決策 97 至 100。

### 13. 合約與收據 PDF

兩份 HTML 模板都用 `escapeHtml` 處理自由文字與簽名圖片屬性。金額經數值格式化，日期經轉換或跳脫。簽名端點限制 PNG 格式與 512 KiB 大小。渲染頁停用 JavaScript，請求只允許內嵌 base64 PNG 與 `about:blank`。

Chromium 預設啟用 sandbox。隨附的後端 Dockerfile 設定 `PDF_DISABLE_SANDBOX=true` 以支援一般容器環境；容器內的圖片解碼仍依賴 Chromium 與容器的隔離。部署環境支援 Chromium sandbox 時，可覆寫為 `false`，並用已簽合約及收據實測。

## 依賴稽核

Dependency audit 在 PR、推送到 main 與每日排程逐一檢查兩份 Bun 鎖檔（`backend/`、`frontend/`）。已知公告記在 `.github/bun-audit-known.txt`，依目錄與 GHSA 編號比對。修正套件時，在同一個 PR 移除對應例外，以便日後重新引入時能被偵測。各目錄執行 `bun audit` 可查看完整報告。

## 安全最佳實踐

### 開發階段

1. **不要硬編碼敏感信息**：使用環境變數（見 `docs/environment-variables.md`），`.env` 已加入 `.gitignore`。
2. **輸入驗證**：後端以 Zod（`zValidator`）驗證請求；前端表單以 Zod / 自有驗證 composable 驗證，兩邊都要驗證。
3. **錯誤處理**：不在正式環境暴露詳細錯誤，使用 Sentry 追蹤。
4. **輸出處理**：寄出的 HTML（如 OTP 郵件）以 `escapeHtml` 跳脫插值；匯出 CSV 須防公式注入。

### 部署階段

1. **HTTPS**：正式環境必須使用 HTTPS（Cloudflare），cookie 的 `Secure` 屬性依 `NODE_ENV=production` 啟用。
2. **環境變數**：正式環境使用強密鑰（JWT / QR 密鑰 ≥ 32 字元且互不相同），並設定 `TRUST_PROXY` 與 `CORS_ORIGIN`；定期輪換簽章密鑰。證號金鑰須依[災難復原程序](disaster-recovery.md)處理。
3. **資料庫**：強密碼、限制網路存取、定期備份（見 `docs/disaster-recovery.md`）。

## 配置檢查清單

### 前端
- [x] CSP 與安全標頭（三個應用）
- [x] Sentry 錯誤追蹤
- [x] TypeScript 嚴格模式
- [ ] 移除 `script-src` 的 `unsafe-inline` / `unsafe-eval`

### 後端
- [x] Staff session（token 僅存雜湊）、Member / Coach JWT（含裝置 session 撤銷與 refresh rotation）
- [x] 簽章入場 QR（30 秒、一次性）
- [x] OTP 原子嘗試次數、一次性消耗
- [x] 冪等性金鑰
- [x] 速率限制（單行程記憶體）
- [x] 租戶隔離（應用層）
- [x] 正式環境密鑰檢查
- [x] Staff 寫入請求的 CSRF 驗證
- [x] 審計日誌查詢與還原 API
- [ ] 後端依 `permissions_config` 強制細粒度權限

## 安全事件響應

如發現安全漏洞，請：

1. 不要公開披露
2. 聯繫系統管理員
3. 提供詳細的重現步驟

---

**維護者：** Gym Nexus 開發團隊
