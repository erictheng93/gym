# r14-final audit: wip/int b9621a4 (vs audited 29411c3). Scripts in r14-final/py, r14-final/s. Old ref run side by side (port 8432) for comparison.

Verdict: MERGE-OK (no regression found; the money findings below are pre-existing in 29411c3, reproduced there with identical numbers). Lead decides whether P1/P2 are accepted.

## 1 Payroll (8fc235f) - live API, rate 2.5, start 2026-10-01, today 2026-12-13
1a r13 totals invariant, same history, 3 orderings (r14-final/py/inv.py): S1 95.00 / S2 50.00 / S3 30.00 in A, B and C. Exact, no cent difference.
1b rate changes (new | old 29411c3), net = commission - last carry:
 up 2.5->10 then full refund 4000: 0.00 OK (old -300) | partial 1000: 75.00 OK (old 0) | down 10->2.5 full: 0.00, partial 300.00 OK (old +300, 375)
 refund 3000 over Oct 2000@2.5 and Nov 2000@10: 25.00 OK; reverse (10 then 2.5): 100.00 OK
 receipt in ungenerated month, rate changed before generation: 300.00 OK; Dec generated before Nov: 300.00 OK; same-month refund, rate 10 then 7: 210.00 OK
 void after approval: up 0.00, down 0.00 OK; void of Nov receipt paid at 10, rate 4 now: 100.00 OK; void in ungenerated month: 0.00 OK
 P1 S2 REPRODUCED (pre-existing, same in old): rate 0 when Oct was generated (slip percent null), rate 2.5 now, refund 4000 of that Oct receipt: Nov slip carry 100.00 although nothing was paid (net -100.00; partial 1000: -25.00; void: -100.00). Cause: coalesce(original.commission_percent, applied.commission_percent, current rate) hr-payroll.ts:451-455 falls through to the current rate when the slip was generated at rate 0. Staff is clawed money never paid.
 P2 S2 REPRODUCED (pre-existing, same in old): rate set to 0 after payment, then the refund month is generated at rate 0 (slip percent null, commission 0, carry 0). Rate back to 2.5: the claw is never applied (net stays +100.00 on a fully refunded 4000, void likewise). If the refund month was NOT generated while rate 0: claw applies correctly (0.00).
 Rounding: claw per part is rounded separately, so refunds can claw more than was paid. 1001 refunded 333+333+335: paid 25.03, clawed 25.04 (carry 0.01 on the last slip). 2 refunded 1+1: paid 0.05, clawed 0.06. 1000 refunded 5x(99+101): paid 25.00, clawed 25.05 (5 cents). 33.33 refunded 3x11.11: 0.83 vs 0.84. Growth about n/2 cents for n odd-sized refunds at 2.5 percent. S4. One refund spanning three receipts: exact.
1c resigned seller (resign_date set by SQL, base 30000): Oct 100 approved, Nov refund 2000: Nov slip base 0, commission 0, carry 50.00 (net 0.00); generate x2: second = recalculated 1, no double; approve 200; generate after approve: skipped. Dec with no activity: no slip (debt stays in the Nov slip, not repeated; not growing). Dec-only refund (Nov 100 approved, Dec refund 2000 or 4000): Dec slip carry 50/100, approvable. Extra Dec refund 1000: carry 75 (not 50+75). Rehire in Dec with a 1000 sale: carry 50 offsets to 25. Resigned non-seller no activity: no slip. Resigned seller, refund of a pre-start receipt: no slip. Rate 0 at Dec: no slip (see P2). Jan 2027 refused by window, not tested.
1d extended invariant (3 sellers, rates 2.5/10/4 changed between generation steps, one seller change, one resigned seller, voids, late entries). Expected = sum over receipts of slip percent x (amount - consumed), exact and per-part rounded agree.
| mode | S1 net/exp | S2 | S3 (resigned) |
| A interleaved, enter-generate-approve, regen x2 | 50.00/50.00 | 435.50/435.50 | 37.50/37.50 |
| B all entered, gen Dec,Nov,Oct,Dec,Nov, approve Nov,Dec,Oct (Dec 409 stale then recalc) | 80.00/80.00 | 500.00/500.00 | 60.00/60.00 |
| C Dec generated+approved first (rate 10), Nov (4), Oct (2.5) | -25.00/50.00 (-75) | 327.50/357.50 (-30) | -90.00/37.50 (-127.50) |
 P3 S2 REPRODUCED (pre-existing; old gives the same numbers for S1 and S2, and +72.50 for S3): when a later month is generated and APPROVED before an earlier month AND the rate changes in between, the approved later slip replays the earlier months at its own rate (receipts and claws), the earlier months are then paid at another rate, so the sum no longer reconciles (S3 clawed 127.50 too much). Same ordering at constant rate reconciles (r13). Needs out-of-order approval plus rate change.
 Old code on mode A/B (rate changes): S3 +162.50 and +170.00 off (resigned debt lost), S1 -75 / -60: so 8fc235f clearly improves A and B.

## 2 Schedules (719044e, 62ae649)
REPRODUCED: Mon->Wed move with day off on first Wed: skipped = {sessionDate 12-16, startTime 07:00:00, sessionId = the untouched session, fromDate 12-14, fromStartTime 07:00:00}; DB confirms the session still on 12-14, rest moved to Wed. Entry stays in later edits (id stable).
validUntil edit: response.cancelled = 3 entries; ids/dates equal the 3 rows cancelled with reason 每週排程已修改. Room-only edit: cancelled []. Deactivation (1 booked, 1 hand-cancelled): cancelled = the 3 unbooked sessions (ids/dates match DB), kept = the booked one, hand-cancelled one not listed; second deactivation: cancelled [].
Reserved reasons, staff PATCH /classes/:id/sessions/:sid: both reserved texts, spaces around, U+3000 around, tab/newline, NBSP: 400 and session stays SCHEDULED (zod trim). Zero-width inside, trailing 。 or ．, extra kana, and a longer text containing the phrase: 200 and, after generation, NOT reopened. Coach POST /coach/classes/:id/cancel: exact texts 400; but whitespace-wrapped variants (spaces, U+3000, tab, NBSP) return 200 and are stored with the whitespace (reason is not trimmed there, coach-classes.ts:153). They are NOT reopened by generation (exact compare), so no effect on sessions: S4 REPRODUCED. Old row cancelled by a real window edit (reserved reason): clearing the window + generate reopened 6 rows in place, as designed.
CODE-READ admin-web index.vue/useClasses.ts: live region div role=status aria-live=polite is always in the DOM, v-if only on the inner alert (button inside the live region); wording "已取消 N 堂沒有預約的場次：12/28（一）07:00、…", "N 堂因衝突維持原狀", "12/14（一）07:00 的場次未能移到 12/16（三）07:00：教練已排休"; bareReason strips a leading "YYYY-MM-DD( HH:MM) " so the date is not repeated; POST /schedules returns no skipped so absent fields cannot throw. No finding. Not rendered in a browser.

## 3 Audit-log list (591eebc), 363,528 rows (2 tenants sharing branch ids, 5 branches, 20 users, 300 resource ids, 40,000 null operation_id rows, ties on created_at, 6,000 mixed ops with null-branch tenant-level first row + in-scope + out-of-scope branch rows where a later row matches), old text vs new text on two live backends, same DB
Result pages identical (full JSON, order, cursors, to the end or 60-400 pages): admin and manager, filters none, userId, resourceType, action, resourceId, date range, user+type, combined, type+resourceId, actorType, branchId, salary_records (manager sees 0), export/coupons/job_titles/delete (mixed ops). 22 + 13 + 18 combinations, all identical, no 500.
No cross-tenant op (0 of 2,493 admin / 1,718 manager returned ids have a row in the other tenant); manager: every returned op has a visible row (0 without), per-type counts equal the visible-row counts (150 ops checked, 0 mismatches), restricted types and other branches not counted.
Timing per 50-row page (new vs old): 340k rows admin: unselective filters (action, branch, actor, type) 0.15-0.33 s vs 0.01-0.1 s; resourceId 0.10 vs 0.25. At 3.4M rows (same data x10, 2.4M in tenant): unselective admin filters 1.1-3.4 s per page (92-day window 3.3 s) vs 0.01-0.09 s old; manager 0.6 s vs 0.1 s; resourceId 0.14 vs 0.8 s (new better); userId 1.1-1.9 vs 0.01-0.08.
 P4 S3 REPRODUCED (performance): the new path computes every matching operation before the limit, so cost grows with the number of matching ops, not the page size; an unselective filter on a 3.4M row table takes 2-3.4 s per page against the 5 s statement_timeout (500 beyond about 1.5x that). Selective filters (resourceId) are much faster than before. Question 3.

## 4 Suite
Fresh gym_r14_final_t (db:push): vitest 115 files, 1966 tests passed, 0 failed, 176 s (run concurrently with item 3 load). typecheck exit 0, lint exit 0.

## Questions
1. Rate 0 means "commission off"; should refunds of receipts paid in rate>0 periods still be clawed while it is 0 or after it returns (P2), and should rate-0 receipts be clawed at all (P1)?
2. Is out-of-order generation/approval with rate changes in between supported (P3)?
3. Is the audit list expected to stay under 5 s for unselective filters at millions of rows (P4)?
4. Coach cancel: trim reason like the staff route?

## Not checked
Browser rendering; Jan 2027 window; webhook/cancel/transfer-fee routes end to end; 28-day month; member/coach apps; payroll findings only via SQL-inserted payments (trigger attribution), not via the payment API; old-vs-new difference for rounding not run on old.

## Cleanup
Servers 8431 and 8432 (pids 43488/43495 and 43490/43496) killed and verified gone; vitest finished. Databases gym_r14_final, gym_r14_final_big, gym_r14_final_t dropped (verified none left). Nothing written in the repo.
