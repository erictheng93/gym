# QA: Class booking rules (verify-bookings)

Date 2026-12-09 (Asia/Taipei, system clock untouched). Snapshot code, DB `gym_nexus_qa`, API :8056, member-app :3002, admin-web :3001.
All behaviour went through the real API; SQL was used only to build scenarios (members `QBK01-26` / contracts `QABK-*` / classes `QA-BOOK-*` / sessions with room `QA-BOOK *`) and, twice, to shift a session into the past ("time passes").
Scripts: `/private/tmp/claude-501/s/467711425742/scratchpad/verify-bookings/` (`setup.sql`, `lib.sh`, `t1.sh`..`t15.sh`, `ui1.mjs`, `ui2.mjs`, `ad1.mjs`, `ad2.mjs`); screenshots in `shots/`.

Spec sources: PRD FR-CLASS-001/002, FR-APP-003/004, AC-004 (`PRD.md:401-414, 465-480, 851-856`); `docs/MEMBER_APP.md:44-52,91`. `docs/product-decisions.md` says nothing about classes.
Key code: `backend/src/services/booking.ts` (createBooking 118-256, cancelBooking 258-339, markBookingAttendance 341-442, promoteWaitlist 62-116), `routes/member-bookings.ts`, `routes/bookings.ts`, `routes/coach-classes.ts`.

## Rule table

| # | Rule | Spec | Code | Test | Result | Evidence |
|---|---|---|---|---|---|---|
| 1a | Session of capacity N takes exactly N confirmed | FR-CLASS-001 (implicit) | booking.ts:179-182 | cap 3, 5 members book via member API | PASS | 3 CONFIRMED, then WAITLIST; state `3|2|SCHEDULED|3|2` (t1.sh) |
| 1b | N+1 is waitlisted (not rejected), HTTP 201 | MEMBER_APP.md:49 (waitlist exists); FR silent on behaviour | booking.ts:181-182,253 | 4th/5th booking | PASS | `已加入候補名單，目前排序第 1 位`; member UI sheet shows "額滿 · 可候補", toast "已加入候補名單 (第 1 順位)" (`shots/ui1-10-mybookings.png`) |
| 1c | `current_count` / `waitlist_count` equal real rows after every operation | - | booking.ts:240-244, 332-336 | checked after each step, plus a sweep of all 42 QA sessions | PASS | sweep query: cc/wc equal booking rows for every non-cancelled session. One exception is by design (see Bug 1) |
| 1d | New booker cannot jump a non-empty waitlist | - | booking.ts:181 | W2: seat free but ineligible waiter queued, new booker | PASS | m10 got the free seat only via promote pass (`CONFIRMED`), counts 1/1 |
| 2a | Waitlist position shown to member | MEMBER_APP.md:49 | member-bookings.ts:47-48 | member UI + API | PASS | UI card "候補第 1 位，共 1 人候補" |
| 2b | Auto-promotion FIFO on cancel | - | booking.ts:78-83 (order position, bookedAt, id), 330-331 | t1: 01 cancels -> 04 promoted (pos 1), 05 stays | PASS | t2.sh output; also UI: member 03 cancels, member 10 becomes 已確認 |
| 2c | Promotion creates notification | PRD:800 (cancel notice) | booking.ts:109-111 | rows in `notifications` | PASS (text weak, Bug 9) | `waitlist_promoted / 候補成功`, shown in member-app history |
| 2d | Credits for COUNT_BASED at waitlist time vs promotion | AC-004 says "deduct at booking" | join: no check (198 skips when joinQueue); promotion: 104-106 | m15 (0 counts) and m14 (1 count, 1 reserved) join waitlist | FAIL (Bug 5) | both got `WAITLIST`; at promotion they are skipped silently and keep their place |
| 2e | Waitlisted member cancels: seat count untouched | - | booking.ts:329-336 | 06 cancels waitlist | PASS | `3|0` after cancel |
| 2f | Staff cancel of CONFIRMED promotes too | - | bookings.ts:248-265 -> same cancelBooking | staff cancels 02 | PASS | 05 promoted, notification created. Staff-cancelled member gets no notification (Bug 9) |
| 2g | Cancelled booking can rebook, goes to back of queue | - | booking.ts:225-235 | 01 cancel then rebook | PASS | position 3 behind 05; same booking id reused |
| 3a | 10 concurrent bookings, 1 seat | - | session row lock booking.ts:136-153 | 4 filled of 5, 10 members fire together | PASS | exactly 1 CONFIRMED, 9 WAITLIST pos 1-9, state `5|9`, no overbooking |
| 3b | Double submit by one member | - | booking.ts:167-172 | 6 parallel posts, same member | PASS | 1 x 201, 5 x `您已預約此課程`, 1 row |
| 3c | Concurrent cancel + 2 bookers (x3) and 4 parallel cancels of the same booking | - | lock order booking.ts:271-306 | t5.sh | PASS | always 2 confirmed, counts consistent; 1 success + 3 `此預約無法取消` |
| 4a | Cancel window constant | FR-APP-003 "N hours", AC-004 24h/2h | booking.ts:316 `2 * 60 * 60 * 1000`, hard-coded, applies to waitlist too | start in 90 / 119 / 121 / 180 min, TIME and COUNT member, member and staff | PASS vs code; FAIL vs AC-004 (Bug 7) | 90, 119: `課程開始前 2 小時內無法取消`; 121, 180: allowed. Boundary is exact 2h. |
| 4b | Credit returned on cancel >2h | AC-004: refunded | no credit is taken at booking, so nothing to return | COUNT member remaining 5 before / after | PASS (consistent) | `QABK-21=5` unchanged |
| 4c | <2h cancel: penalty / prompt to charge | AC-004: "需扣堂或收費" | blocked outright, no penalty path | as 4a | FAIL vs spec | no fee, no charge; the member can only attend or no-show |
| 4d | Staff / coach on the member's behalf | FR-CLASS-001 櫃檯代約 | staff: same cutoff, no override (`ignoreCutoff` only used internally); coach cancels whole session with no window (coach-classes.ts:455-551) | staff cancel at +90/+119; coach cancels session starting in 60 min | SPEC-SILENT | staff blocked `課程開始前 2 小時內無法取消`; coach cancel succeeded (t14/L4) |
| 5a | No contract / expired / paused member rejected | FR-CLASS-001 | booking.ts:186-196 | QBK16 / 17 / 18 | PASS | `NO_VALID_CONTRACT` for all three (same message for expired and paused) |
| 5b | COUNT_BASED with 0 remaining | FR-APP-003 | booking.ts:198-205 | QBK15 | PASS | `合約可預約堂數不足` |
| 5c | COUNT_BASED counts "reserved" by future confirmed bookings | - | booking.ts:50-59,199 | 1-count member books 2 sessions; 3-count member vs 2-point class twice | PASS | second booking rejected |
| 5d | Contract at another branch | README "跨店" for check-in only | contracts filtered by tenant, not branch (booking.ts:188) | QBK19 (Taichung contract) books Taipei session; Taipei member books a Taichung session | SPEC-SILENT | both succeed |
| 5e | Session already started / cancelled / unknown | - | booking.ts:156-165 | -30 min session; CANCELLED session; random uuid | PASS | `無法預約過去的課程`, `此課程已取消或已結束`, `課程場次不存在`; cancelled sessions absent from member schedule |
| 5f | Overlapping sessions | not specified | no check | QBK01 books two sessions at the same time | SPEC-SILENT | both CONFIRMED |
| 5g | Same session twice | - | booking.ts:170-177 | confirmed and waitlisted member re-post | PASS | `您已預約此課程` |
| 5h | Per-day / per-week limits, earliest / latest booking time | FR-CLASS-001 "可設定最早/最晚預約時間、取消限制" | not implemented | 5 same-day bookings by one member | FAIL (spec says configurable) / SPEC-SILENT on values | all 5 succeeded |
| 5i | Staff exception booking without contract | - | bookings.ts:228-239 | coach-as-staff (role staff) vs admin | PASS | staff 403 `權限不足`, admin ok; booking has override_reason/by, attend deducts nothing |
| 6a | When a COUNT credit is deducted | FR-CLASS-002 "完成課程後扣除"; AC-004 mixed | at attendance only (booking.ts:419-437) | book, cancel, rebook: remaining stays 5 | PASS vs FR-CLASS-002 | `[start]=5 [booked]=5 [cancelled]=5 [rebooked]=5` |
| 6b | attend -> attend again -> absent -> attend -> staff attend never double-deducts; correction refunds | - | booking.ts:369-372, 383-418 | coach and staff, QBK24 | PASS | 5,4,4,5,4 ; contract_logs CLASS_USED/CLASS_REFUND alternate 1 each |
| 6c | One visit = one credit | AC-004 | check-ins.ts:408-413 and member-check-in.ts:265 deduct 1 independently of attendance | attend (4), then front-desk check-in (3) | FAIL (Bug 3) | `rem=3`, no contract_log row for the check-in; second check-in same day charges nothing |
| 6d | Check-in blocked when credits are all reserved | - | check-ins.ts:399 | QBK14 | PASS | `NO_REMAINING_COUNTS` |
| 7 | No-show handling | FR-CLASS-002 has 缺席 status, no penalty defined | no cron, no automatic NO_SHOW; markBookingAttendance(false) refunds | unmarked booking in a session moved to yesterday | FAIL (Bug 8) | stays CONFIRMED forever, still reserves a credit, blocks member's check-in `剩餘次數不足` |
| 8a | Coach cancels session with confirmed + waitlist | PRD:800, MEMBER_APP.md:91 | coach-classes.ts:502-543 | 2 confirmed + 2 waitlist, one with COUNT contract | PASS (partly, Bug 1) | all 4 bookings CANCELLED `教練取消: ...`, session CANCELLED 0/0, 4 `booking_cancelled` notifications with correct reference ids, credit unchanged (nothing was deducted), 2nd cancel `ALREADY_CANCELLED`, other coach 403 |
| 8b | Coach completes session | - | coach-classes.ts:554-581 | before end: 409; unmarked: 409; after marking: ok | PASS | status COMPLETED; waitlist rows become CANCELLED `課程已結束，候補未遞補` (no notification, Bug 9); re-complete idempotent; cancel after complete rejected |
| 8c | Cancelled session after attendance was marked | - | coach-classes.ts:526-531 only touches CONFIRMED/WAITLIST; booking.ts:361 blocks corrections | see Bug 1 | FAIL | credit lost |
| 9 | Admin-web: staff books member, sees waitlist, cancels | FR-CLASS-001 | `pages/classes/[classId]/index.vue`, `pages/classes/bookings.vue` | Playwright 1280x900: book QBK05 (confirmed), QBK06 (waitlist) from class page; cancel QBK05 on bookings page | PASS with Bug 4 | toasts `預約成功！`, `已加入候補名單，目前排序第 1 位`, `取消預約成功`; 06 promoted; `shots/ad-*.png` |

## Bugs

1. **S1/S2 - member loses a credit when the coach cancels a session after attendance was marked (SEEN ONCE, code confirmed).** Repro: COUNT member books a session later today; `POST /api/coach/classes/<bookingId>/attendance {"attended":true}` (credit 5 -> 4); `POST /api/coach/classes/<sessionId>/cancel {"reason":"x"}`. Result: session CANCELLED, booking stays ATTENDED with `count_deducted=true`, remaining stays 4, no notification to that member (filter is CONFIRMED/WAITLIST only, coach-classes.ts:526-531), and `POST /api/bookings/<id>/attend {"attended":false}` is refused `此課程已取消或已結束` (booking.ts:361), so staff cannot refund via the app. Evidence: t13.sh, `QBK21 | ATTENDED | cd=t | dc=1`, remaining `QABK-21=4`. Session counters (0) also no longer match the leftover ATTENDED row.
2. **S3 - attendance (and the credit charge) can be recorded before the class starts (REPRODUCED).** booking.ts:360-364 only blocks future dates; coach route has no time check. Staff first-time marking is "same day, not finished" so a class 4 hours away is accepted; coach marked a class 200 minutes away. Makes Bug 1 easy to hit.
3. **S1 (money) - one gym visit can cost two credits (REPRODUCED twice, QBK22 and QBK24).** Class roll call deducts 1 (booking.ts:419-437, logged as CLASS_USED) and front-desk or member-QR check-in deducts another 1 from the same COUNT_BASED pack (check-ins.ts:408-413, member-check-in.ts:265) with no contract_log row. Repro: pack member attends a class (5 -> 4), then `POST /api/check-ins {memberId, branchId}`: 4 -> 3. The second check-in the same day is free, so the order does not matter. Product decision needed on whether class attendance should skip the entry charge.
4. **S3 - admin waitlist number differs from what the member sees (REPRODUCED).** Admin list shows the stored `waitlistPosition` (gaps after promotions: `#2`) while the member API computes the live rank (`1`). Session `QA-BOOK cb1`: admin API `pos 2`, member API `waitlistPosition 1, waitlistTotal 1`. Admin UI badge reads `row.waitlistPosition` (`pages/classes/bookings.vue:235`).
5. **S3 - waitlist can be joined with no usable credits, then the member waits silently (REPRODUCED).** booking.ts:198 skips the credit check when queueing; promotion skips them (booking.ts:104-106) and keeps their place. QBK15 (0 counts) joined the waitlist at position 2; QBK14 (1 count, already reserved) at 1. They never get promoted, never get told, and are cancelled silently when the coach completes the class.
6. **S3 - contract chosen by latest `end_date`, not by type (REPRODUCED once).** A member with unlimited YEARLY (ends +200d) and a CLASS10 pack ending +400d is booked against the pack (`QABK-26B`), so attendance consumes a credit although an unlimited membership exists (booking.ts:191). The member app also sends `member.activeContract.id`, so the user cannot choose. Needs the product rule (see Questions).
7. **S3 - cancellation rule contradicts PRD AC-004 and is hard to explain.** AC-004: >=24h cancel refunds, 2h cancel "prompts to deduct or charge". Code: single hard-coded 2h cutoff (booking.ts:316), applied to waitlisted members too (a waitlisted member at +100 min cannot leave the queue: `課程開始前 2 小時內無法取消`, REPRODUCED), no 24h tier, no penalty. The member app hides the button inside 2h with no explanation (`shots/ui2-03-within2h-card.png`); the UI computes the cutoff with the browser's local timezone (`useBookings.ts:382`) while the API uses +08:00, so a non-Taipei browser shows the wrong button state (CODE-READ ONLY).
8. **S3 - no no-show, no auto-complete (REPRODUCED once).** Nothing marks or completes past sessions (cron has billing/analytics/rfm/contract-expiry/cleanup only). An unmarked CONFIRMED booking stays CONFIRMED for ever, keeps its seat, keeps reserving a credit (booking.ts:50-59 counts any SCHEDULED session, past or not) and blocks the member's front-desk check-in with `剩餘次數不足`. The coach cannot complete a session until every confirmed booking is marked (coach-classes.ts:569-571). Penalty for no-show: none (spec silent).
9. **S4 - notification gaps.** (a) Promotion and coach-cancel texts carry date (and time for cancel) but no class name; promotion has no time. (b) A staff cancel of a confirmed booking sends nothing to that member. (c) Waitlist rows auto-cancelled by `complete` get no notification. (d) The 24h/2h reminder (FR-CLASS-001) is not implemented anywhere although settings UI lists "課程提醒 課前 24 小時和 2 小時提醒" (CODE-READ: no job).
10. **S4 - `POST /api/coach/classes/:id/cancel` with empty body returns the raw Zod error object as `error`** (coach-classes.ts:455-457 uses the stock validator; the member routes got `member-validator`).

## Spec silent / needs product decision
- Can TIME_BASED members book classes free, and should a COUNT_BASED pack ever be consumed when an unlimited membership is active (Bug 6)?
- Should class attendance also cover the gym-entry charge (Bug 3)?
- Is a late cancel (<2h) meant to be blocked or charged (AC-004 vs code)? Is there a 24h tier? Should staff be able to override on the member's behalf?
- No-show: automatic after class end? Penalty? Who completes sessions the coach forgets?
- Cross-branch booking (Taipei member + Taipei contract on a Taichung session; Taichung contract on Taipei session) is allowed.
- Overlapping sessions allowed; no daily/weekly limit, no earliest/latest booking time (PRD says "可設定").
- Staff have no way to cancel a session (only the instructor via the coach app) and no way to create sessions.
- Waitlist: should ineligible waiters hold their place; should members be told when skipped?
- Coach cancel is allowed at any time, including after the class has started.

## Could not test / not done
- Coach-app UI (:3003) cancel/complete screens: API only.
- Contract transfer path (`ignoreCutoff`), contract expiry/pause while a booking exists, member OTP login, cross-tenant isolation.
- 24h/2h reminders and push delivery (no sender found); LINE/SMS.
- Two seed sessions on 12-08/12-09 are CANCELLED with one leftover booking row each (counts 0 vs 1 row); not created by me, same shape as Bug 1.

## Cleanup
No processes started that remain (headless browsers closed). QA rows left in `gym_nexus_qa`: members `QBK01-26`, contracts `QABK-*`, classes `QA-BOOK-*`, sessions/bookings/notifications attached to them.
