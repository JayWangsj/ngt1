# Database recovery verification — 2026-12-12

## Implemented behavior

- Manager-owned processes discard inherited database connection settings and use the installation environment. Startup still requires database readiness and real application/database health verification.
- The database launcher probes fresh connections with a total deadline and publishes bounded, atomic status. The manager monitors application health off its control loop, verifies runtime identity, distinguishes application-only recovery from database recovery, and resets failure timing after scheduling gaps.
- Persistent failures require at least three observations and 30 seconds before automatic recovery. Recovery is fenced against new Prisma writes, including complete transactions; already admitted work may drain. No disconnected write is replayed. Three recovery attempts require ten minutes of uninterrupted health before the allowance resets.
- Recovery respects installation/update ownership, maintenance, process ownership, confirmed shutdown, and user exit. Unconfirmed recovery retains native diagnostics and does not launch a second instance. Older verified releases without the new monitor are not classified as failed databases.
- Browser recovery status preserves the current form, blocks new actions, and exposes diagnostics even in a native modal drawer. Shared buttons combine recovery availability with their own disabled state. Root-layout errors have an independent fallback.
- Database logs retain recent stderr context. Diagnostics include health/recovery snapshots and distinguish safe Prisma/connection error codes. Native tray diagnostics and startup-error export do not require a working web application.

## Executed locally

| Check | Result | Evidence |
| --- | --- | --- |
| Relevant Vitest suites | PASS — 41 tests | `.local/recovery-validation/unit.log` |
| Release/health Node tests | PASS — 30 tests | `.local/recovery-validation/release-node.log` |
| Actual Windows PostgreSQL outage and Prisma reconnection | PASS — 1 integration test | `.local/recovery-validation/postgres-integration.log` |
| Native policy, health snapshot and recovery ownership | PASS — 5 tests | `.local/recovery-validation/policy.log` |
| Existing runtime recovery/operation ownership | PASS — 3 tests | `.local/recovery-validation/recovery-native.log` |
| Real Windows independent probe deadline | PASS — 1 test | `.local/recovery-validation/probe-native.log` |
| Real Windows database launcher readiness and deadline cleanup | PASS — 2 tests | `.local/recovery-validation/native.log` |
| Desktop and modal-drawer customer draft recovery | PASS — 1600px and 1280px | `.local/recovery-validation/e2e.log` |
| Windows PowerShell 5.1 acceptance coordinator | PASS | `.local/recovery-validation/coordinator.log` |
| Modified-file ESLint, Prettier, TypeScript, Rust Clippy and diff checks | PASS | `.local/recovery-validation/` |
| Changed PowerShell parsing and hosted-only injection refusal | PASS | Parser checks and Node regression |

The PostgreSQL integration test creates its own cluster and `ngt_recovery_test`, admits an ongoing transaction, blocks a new write, checks lease cleanup, stops PostgreSQL, observes failed connections, restarts it, and verifies that the two admitted rows exist once and the rejected row does not exist. Browser tests use a separate fixture on port 55529, not the resident preview database.

## Three review passes

1. Data: write fencing covers model mutations, raw SQL and full transactions; recovery never retries submitted work. Diagnostics redact secrets. Existing business constraints and database schema are unchanged.
2. Timing: probes are bounded and serialized, old identities are rejected, suspend gaps reset suspicion, application-only exits preserve PostgreSQL, operation ownership is rechecked before restart, and uncertain stops retain ownership rather than starting duplicates.
3. UI/evidence: native modal layering was verified with real clicks; drafts and sidebar width survive diagnostic dialog close; button recovery does not override its own disabled conditions; independent diagnostics remain available when the application is unavailable.

## Required external qualification — NOT RUN

- Exact-SHA Verify MVP and Release Ready on GitHub-hosted Windows.
- Real candidate installer fault injection: terminate the verified application process, confirm PostgreSQL is unchanged, terminate the owned PostgreSQL process, confirm full recovery, then reverify the preserved business snapshot. This is wired into installer acceptance and intentionally refuses ordinary computers.
- Windows 10 22H2 standard-user desktop checks, including sleep/resume and native folder visibility.
- Original-machine root-cause confirmation. The supplied report proves a P1001 after successful startup but lacks decisive late PostgreSQL evidence. The new logs and monitors do not retroactively establish that cause.

No release qualification or original-machine diagnosis is claimed from the local results. No merge, push, tag or publication is part of this implementation.
