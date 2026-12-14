# R13 payroll audit: wip/int 29411c3 (payroll commits f13a0f3, 6105ec8), vs r12 (2786f5a)

Verdict: MERGE-OK. No path found that pays or claws a wrong amount through the application. Remaining items are S3/S4 or SQL-only.
Setup: live API on seeded DB, rate 2.5%, start 2026-10-01, today 2026-12-13, payments through SQL (trigger attributes them). Scripts in r13-payroll/s*.py.

## r12 findings (same numbers)
- N1 FIXED: Oct PENDING 100.00, +2000 entered, approve = 409; recalc -> 150.00; approve 200; Nov/Dec 0. Late payment after approval: Nov 50.00.
- N2 FIXED: A sold 3000 (Nov 75.00 approved), contract moved to B, refund 1500 on 12-11: A Dec commission 0.00 carry 37.50, B 0.00.
- N3 FIXED: pre-start 5000 + Nov income on other contract 3000, refund 2000 on the pre-start contract: Nov 75.00. Same contract (3000 Nov receipt is newest): 25.00 (correct by design).
- N5 FIXED: Oct 4000 voided after approval: Oct 100.00 stays, Nov and Dec carry 100.00 (not doubled over repeated generate).
- N4 FIXED: two PENDING->COMPLETED in two sessions, no deadlock. N6 FIXED: 2099-01-01 and garbage 400; later than next month refused. Start 10-01 -> 09-01 -> 11-01: slip with a record keeps 100.00; new first slip at 11-01 gets 0.00.
- F8 FIXED: manual 75 == calc 75, +1000 payment, regenerate: 75 kept (manual_fields). Old slip with no flag/snapshot, commission 80: kept. Zero rates keep manual 100/200 (also after rates back).

## Harder refund variants (all as designed unless marked)
(a) refund 3500 over A 3000 (Oct) + B 2000 (Nov): B -2000 first, A -1500; A Dec carry 37.50, B carry 50.00. OK
(b) 1000(A)+1000(B), refunds 600,600,600,500: parts B600 | B400+A200 | A600 | A200 (300 unconsumed). Each seller ends 25.00 - 25.00. OK
(c) refund 9000 on a pre-start-only contract: 0.00, no carry. OK. Null-seller receipt consumed first: no claw. OK
(d) back-dated refund (10-20) with a later receipt (11-05, other seller): only receipts dated <= refund date are consumed (A). Question 1.
(f) refund entered, then a NEW receipt dated before it: refund stays on the old receipt (A -12.50), new seller B untouched. Question 1.
(g) same instant: newest created receipt consumed first. OK
(h) seller's Nov and Dec both approved: refund part lands 2027-01 once; generate x3 skipped, approved slips untouched; no row/part found in an already approved period (SQL check, 0).
(k) refund PENDING no claw; ->COMPLETED carry 50; ->FAILED carry 0; ->COMPLETED again 50; ->VOIDED 0. OK
Voiding a receipt after a refund consumed part of it, and un-voiding: see F1, F2.

## Totals invariant (12 receipts+refunds/voids, 4 months incl. pre-start Sep, 3 sellers, 2 seller changes, late entry, void, pre-start-only contract)
Net per seller = sum(commission of slips) - last carry; expected = 2.5% x (attributable receipts >= start - consumed parts), exact to the cent:
| mode | S1 | S2 | S3 |
| A: interleaved, months in order, approve each, regenerate x2 | 95.00 (exp 95.00) | 50.00 (50.00) | 30.00 (30.00) |
| B: all entered first, generate Dec,Nov,Oct,Dec,Nov, approve Nov,Dec,Oct | 95.00 | 50.00 | 30.00 |
| C: Dec generated+approved first, then Nov, Oct | 95.00 | 50.00 | 30.00 |
Per-month split differs (S2 Oct 50.00 vs 37.50) only because the late receipt exists before Oct generation in B/C. Extra: Oct +100, Nov refund -100, Dec +50, Dec first: Oct 100 / Nov carry 100 / Dec carry 50: correct.

## Decision 84 and locking
- Manual commission 80 + deductions 10 + notes: approve 200 (net 45070). Net-zero change (+1000, -1000): 200. Void while PENDING: 409, recalc 0.00, approve 200.
- Batch of 4 (one +1000, one -500 refund): approved_count 2, skipped list of 2 (id, period, name, reason); after recalc the other 2 approve. 
- Payment txn open 4 s, approve called: approve waited 3.2 s then 409. Approval lock open 4 s, payment insert: waited 3.3 s, landed in 2026-12 (not the approved Nov). Payment for an unrelated seller: 0.4 s (no wait). Generate during an uncommitted refund: no wait, slip stale, approve 409, fine after recalc.
- S4 (REPRODUCED, SQL level): deadlock between a transaction that inserts income for seller X then a refund spanning X and Y, and a batch approval locking X,Y in uuid order. Postgres aborted the payment txn. Needs a single request with two payments (cancel with refund + fee) racing a batch approval.

## Decision 85 (salary 30000)
resign_date set (SQL): 10-01 -> Oct 968.00 (1/31), later 0/no slip; 10-31 -> Oct 30000; 11-15 -> Nov 15000.00 (15/30); 11-30 -> 30000; 12-31 -> Dec 30000. 28-day month CODE-READ only (uses real month length).
No API writes resign_date (only the employees select reads it). Via API PATCH status RESIGNED on 12-13: audit-log fallback gives Dec 12581.00 (13/31 = 12580.65, rounded to whole dollars), Oct/Nov full. RESIGNED with neither date nor audit: no slip at all (even with Oct worked) unless they have commission.
Rehire (RESIGNED -> ACTIVE) with PENDING Dec: refreshed to 30000; resign again: 12581. APPROVED slip untouched when salary later changes (36000 -> stays 33000). PENDING: base refreshed 30000->33000, manual deductions 500 and overtime 200 kept, net 32700. Unpaid leave 2 days on prorated base: 1000 (2 x 15000 / 30), net 14100 consistent.

## Migration 0039 (DB from origin/main init.sql, 4030 payments, 7 audit rows, second tenant, PENDING/FAILED/VOIDED, refunds across sellers)
- Backfill wrote 0 audit rows (7 -> 7), also on 204,030 payments with audit trigger on (212,007 -> 212,007); 4.9-8.9 s wall for 200k. Trigger state 'O' after.
- Second run: NOTICE 0 and 0, md5 of payment commission columns identical. Index skip.
- Forced error before re-enable: DO is atomic, trigger stays enabled, no rows backfilled (columns from ALTER stay unless run with -1). Originally disabled: stays disabled (D). Originally ENABLE ALWAYS: becomes 'O' (S4).
- Equal to live trigger: same history (3000 A, move to B, 2000 B, refunds 3500/1000/9999) via trigger and via migration: identical employee/amount/income date parts (periods in backfill = refund month, by design).
- Non-owner role (role created and dropped): ALTER fails on salary_records/payments, DO fails at DISABLE TRIGGER, nothing changed.
- init.sql and schema.ts agree for the 3 new columns; runbook text and ci.yml drop/select lines match (CODE-READ; CI not run).

## Regression
Taipei boundaries 09-30 23:30 excluded, 10-01 00:30 + 10-31 23:30 = Oct 50.00, 11-01 00:30 Nov 25.00. 6 parallel generates: 1 insert, 5 recalcs, 1 row 100.00. PAID slip untouched by a later refund (carry -25 lands Dec). Payments API has no commission fields. Audit: salary_records hidden from manager (0 vs admin 100). Manager (own branches) can read a payment's audit detail with commission_clawback (employee ids, amounts, period): S4 (period reveals approved state).

## Findings
F1 S3 (REPRODUCED, SQL only; app blocks void of refunded income and revert of a revert): voiding a receipt after a refund consumed part of it double claws. 2000 receipt (50.00 paid Oct approved), refund 1000 (-25), void: Nov carry 75.00 instead of 50.00 (-25 extra). If Oct still PENDING: receipt drops out, refund -25 stays: carry 25.00 for a receipt never paid.
F2 S3 (REPRODUCED, SQL only; no app path): void then un-void of an approved-month receipt pays it twice: Oct 100.00 approved + Nov 100.00.
F3 S3 (REPRODUCED): refund is priced at the refund month's rate, not the rate paid. 4000 receipt paid 100.00 at 2.5%; rate set to 10; full refund in Nov: claw 400.00 (carry 400.00).
F4 S3 (REPRODUCED): resigned seller with only a refund in a later month gets no slip, so the debt is not recorded (Nov 100.00 approved, Dec refund 2000: no Dec slip). Lost if rehired.
F5 S3 (CODE-READ + REPRODUCED fallback): resignation date is the date HR clicked RESIGNED when resign_date is empty (no API writes it). Late data entry pays base for days after leaving.
F6 S4: pro-rated base rounded to whole dollars (12581 vs 12580.65). F7 S4: deadlock above. F8 S4: ENABLE ALWAYS trigger becomes ENABLE after backfill. F9 S4: manager reads commission_clawback in payment audit detail.

## Questions
1. Back-dated refund ignores receipts dated after it; a refund entered before a later-dated receipt is not re-split. Intended?
2. Refund clawed at refund-month rate (F3): intended or use the rate of the original receipt's month?
3. Resigned employee debt (F4): record a slip with carry?
4. Should resign_date be writable by HR (F5)?

## Tests (empty DB gym_r13_payroll_t)
10 files referencing payroll/commission: 275/275. Plus audit-triggers, payments-real-db, payment-webhook-routes, contracts-lifecycle-real-db, contracts-transfer-renew-signature-real-db, audit-logs-api with the two payroll files: 202/202.
Mutations, one at a time, restored (file identical to ref afterwards): newest-first -> 1 fail (N2); pre-start filter in split -> 2 fail (N3 + pre-cutoff); void claw-back -> 2 fail (N5 + no-rewrite); 409 on stale -> 1 fail (N1); resigned pro-rating -> 1 fail; manual_fields -> 1 fail (F8); PENDING-only rewrite guard -> 2 fail. All 7 caught.

## Not checked
Jan 2027 generation of parked rows (window), lesson/bonus staleness on approval, class bonus branch filter, real webhooks, cancel/transfer-fee routes end to end, frontend, 28-day month live, vice_manager, legacy camelCase audit rows, rate decrease direction of F3.

Stopped: server (pids 5136, 5139, 5140) killed, port 8421 down; databases gym_r13_payroll, _t, _m dropped (0 left); temp role dropped. Nothing written in the repo.
