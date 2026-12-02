# Inventory product pagination

## Change and compatibility

Based on `1983e49`, the inventory page now renders at most 12 complete product views. Filtering, counts and pagination run in the database; reservations are aggregated for the current page only. Usage metadata contains whole-usage totals and distinct navigation options, without per-product relations or project text. Existing editor catalog props remain unchanged.

The three read-only endpoints are `/api/inventory/products`, `/api/inventory/products/metadata` and `/api/inventory/products/ids`. All check request source and actor, return `Cache-Control: no-store`, validate parameters and conceal database errors. Only explicit toolbar selection requests all matching IDs. The header checkbox remains current-page selection. The existing write service's 500-ID deletion limit remains in force; selecting more does not bypass that limit or split the write.

Search preserves concatenated-field matching, literal `%`/`_`, and its existing precedence over device navigation. Manual compatibility and enabled repair-rule relations retain their last-value/first-position merge semantics, including trimmed whitespace keys. Whole-usage totals exclude unlimited stock from quantity/cost. Page items keep the existing edit fields and use favorite/name/id ordering. No schema, migration, write-service, dependency or visual-style changes were made.

## Method

Measured on 2026-12-02 using the dedicated `inventory_products_test` database on local PostgreSQL 17.10, Node 24.21.0 and Next 16.3.5. Both variants used production standalone builds, identical synthetic fixtures and a fresh application process for each size. Each case warmed inventory once, then measured three complete HTML GETs. Times below are medians, not P95. Bytes are decoded HTML UTF-8 bytes, not compressed network traffic.

Fixtures contain 10,000/50,000 enabled products (70% repair, 30% retail), two product categories, five brands, phone/tablet relations, 40 model values, 10% without manual compatibility, and one enabled project association per 1,000 products. Existing seed editor catalogs are identical between variants. This does not model every possible catalog shape or the shop's Windows 10 machine.

Application Private Bytes were sampled after health, each HTML request and browser interaction. The maximum below is the maximum of those checkpoints, not a continuously sampled peak or a process-tree measurement. Chrome heap was sampled after explicit cross-page selection. No forced GC was used, and these results are not evidence of a memory leak or a guaranteed reduction in idle shop-machine memory.

## Results

| Products | Baseline HTML | Optimized HTML | Baseline warmed GET | Optimized warmed GET | Baseline app Private Bytes max | Optimized app Private Bytes max |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 10,000 | 4,446,038 B | 51,157 B | 344.0 ms | 58.3 ms | 388.3 MiB | 183.9 MiB |
| 50,000 | HTTP 500 | 58,087 B | unavailable | 249.7 ms | unavailable | 180.7 MiB |

The unmodified baseline fails at 50,000 products with Prisma P2035: 32,768 bind variables exceed its 32,767 limit while loading all product relations. No successful baseline latency/memory comparison is claimed for that size. The optimized HTML contains exactly 12 fixture product IDs at both sizes; baseline 10,000 contains all 10,000. HTML still grows somewhat with the unchanged editor project catalog and distinct navigation options.

Single observed browser interactions (not distributions):

| Products / variant | Search including input handling | Next page with search active | Explicit select-all | Chrome JS heap |
| --- | ---: | ---: | ---: | ---: |
| 10,000 baseline | 39.4 ms | 49.1 ms | 22.8 ms | 32.0 MiB |
| 10,000 optimized | 420.4 ms | 169.0 ms | 54.1 ms | 10.6 MiB |
| 50,000 optimized | 1,339.8 ms | 1,051.8 ms | 114.5 ms | 12.7 MiB |

Optimized search includes the new 250 ms debounce. Filtering and paging now read current database data rather than an already-loaded full browser array; this reduces initial transfer/heap but adds request/query latency. Counts, relation merging, search and aggregates still scan data and are not limited to 12 physical database rows. There is no cross-request snapshot or polling.

Independent optimized read samples: 10,000 metadata 3,933 B / 51.9 ms, list 4,037 B / 15.4 ms; 50,000 metadata 6,456 B / 246.5 ms, list 4,039 B / 28.4 ms. Metadata is fetched on usage changes and successful write invalidation, not each filter/page change. Metadata uses a set query rather than one correlated relation merge per product.

## Verification

- Baseline regression actually failed: 25 fixture product IDs shipped, expected 12. Final optimized test passes, with zero initial duplicate product API requests.
- 3 unit tests: strict parameters, source/actor checks, fixed pagination, no-store and generic failures.
- 6 integration tests: 12/12/1, empty/clamped pages, stable ties, legacy filter equivalence and search literals, effective relations/whitespace, statuses, Decimal totals, unlimited stock, current-page reservations and unchanged business data after reads.
- 21 E2E tests: 11 new product pagination cases, 7 existing inventory navigation/editor/style/animation cases, and 3 existing movement/new-product/unlimited-stock workflows. These include errors/retry, late list/metadata/ID responses, cross-page selection, failed writes, save invalidation and deletion page clamping.
- TypeScript, targeted ESLint/Prettier, isolated production build and diff checks passed. Inventory route, actual CSS asset, all three product endpoints and the movement endpoint were smoke-tested over HTTP with no-store on reads. Desktop/mobile screenshots were inspected; resident desktop preview was not updated.

Raw local evidence is in `.local/products-{baseline,optimized}-benchmark.{json,log}`, `.local/products-baseline-regression.log` and the isolated Playwright artifacts. No push, merge, release or desktop-preview deployment is part of this change.
