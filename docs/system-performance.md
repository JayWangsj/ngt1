# System performance baseline

The comparison uses Windows, Node 24, PostgreSQL 17 and Chromium at 1600 × 1000.
The baseline source is `a3fea60`. The two servers use Turbopack production builds
with separate loopback ports and databases. The resident desktop preview is
for UI smoke checks.

## Reproduce

1. Provision three empty local databases named `ngt_perf_*_test`, migrate
   each with the baseline migrations, then run
   `node --env-file=<fixture.env> scripts/seed-performance.mjs <size>`
   for sizes 10000, 100000 and 500000.
2. Clone each seeded database while no app is connected. Apply candidate
   migrations to the candidate clone only. Run
   `node --env-file=<fixture.env> scripts/verify-performance-snapshot.mjs`
   on each side and compare business table counts and hashes before timing.
3. Build the baseline and candidate from separate checkouts. Start on distinct
   loopback ports with their own database URLs. Run
   `node scripts/benchmark-performance.mjs http://127.0.0.1:3251 http://127.0.0.1:3252`.
   Set `NGT_BENCH_CASES` to a comma-separated selection to isolate a slow case.
   The default is five warm-ups and 30 measured pairs. Run one benchmark at a time.
4. For a database-only comparison on a single snapshot, run
   `node --env-file=<fixture.env> --import tsx scripts/benchmark-order-query.ts`.
   Each iteration verifies page IDs and counts. Use `NGT_BENCH_CANDIDATE_ONLY=1`
   for growth measurements when the legacy query cannot return all rows.
   Candidate-only measurements do not establish a speedup.

## Snapshot checks

| Orders | Customers | Logical fixture SHA-256, identical for both copies |
| ---: | ---: | --- |
| 10,000 | 3,000 | `b7451441ee4b63ca29fb45efd2486f2520405222ffe2e8a0d194149867a5c74b` |
| 100,000 | 30,000 | `7c4b401d24de5221200003708ea877849736f01ea6f0710c6a2a21e494df61d8` |
| 500,000 | 150,000 | `ca7cf399c7fa67dcb569af0494026e50080c8c970bfb38a79fcf18001898b987` |

The hashes are for the fixture copies used in this run. They include columns
with database defaults, so reseeding a new snapshot can produce a different
hash. The comparison requires both copies of a run to match.

## Database and application query measurements

100,000 orders, five warm-ups and 30 measured samples per implementation.
These measurements were taken before applying the optional trigram indexes.

| Scenario | Baseline median / P95 | Candidate median / P95 | Median speedup |
| --- | ---: | ---: | ---: |
| Rare search | 1253 / 1576 ms | 284 / 544 ms | 4.41× |
| Common search | 736 / 1268 ms | 403 / 770 ms | 1.83× |
| Complete order number | 1288 / 2078 ms | 288 / 527 ms | 4.47× |
| Unpaid | 12292 / 16291 ms | 612 / 1027 ms | 20.08× |

Unpaid returned 49,999 complete orders to the old calculation and 25 complete
orders to the candidate. At 500,000 orders the legacy Prisma engine failed
while materializing the result. The candidate returned 25 orders and a count
of 250,000 in 4008 ms median over five samples. The 500,000-order migration
completed in approximately 4.1 seconds locally. This is a migration duration
measurement, with no concurrent writer, and does not qualify Windows update.

The small production smoke run measured an order-search median of 2896 to
533 ms and unpaid from 11929 to 748 ms (two samples each). These are indicative.
On the focused customer-detail run, five samples gave median/P95 of 196/441 ms
before and 209/281 ms after. The P95 met the 300 ms target in this small sample,
while the median did not improve. The customer page still transfers about
7.13 MB of HTML and serialized data on this fixture, including when focused
on a single search result. That is a separate list-loading bottleneck.
The same five-sample production run measured search at 4184/4805 ms before
and 664/674 ms after (median/P95, including debounce). This is a 6.30× median
improvement and still 24 ms above the 650 ms P95 target.
The five-sample unpaid interaction measured 14505/16339 ms before and
804/829 ms after (median/P95). Median speedup was 18.04×. The 500 ms P95
target remains open.
Cold runs, production backup/import at 500,000 orders, isolated installer
upgrade/rollback and release qualification are pending.

The one-sample system sweep identified the dashboard (about 12 seconds)
and customer list (candidate 4.43 seconds, baseline over 20 seconds) as the
next targets. The dashboard repeatedly creates a Rome date formatter while
processing payment history. Reusing the formatter gave 107–115 ms to about
2 ms for 3000 calls with equal output in three local runs. That measures the
date helper only. A production page rerun after this change is still needed.

## Review

1. Measurement: verified identical logical business data for all three pairs.
   The 30-sample query benchmark and the small production interactions use
   different timing boundaries and are reported separately.
2. Correctness: the PostgreSQL comparison exercises VAT, discounts, products,
   refunds, pagination, multiple search paths and invalid-amount fallback.
   Customer Playwright checks cover progressive rows, out-of-order responses,
   history and failed drafts.
3. Rollout: the 500,000-order migration and the index query plans were checked
   locally. The index migration remains uncommitted pending packaged Windows
   upgrade and rollback validation. Concurrent migration locks and the
   complete production scenario matrix also remain open.
