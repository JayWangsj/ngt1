# Startup reliability and timing

## Scope and compatibility

Based on `efcdbb352c2fcd929bba3ed7a43b85319f79ccb3` (v2.0.27 baseline). This change preserves all 17 required-file hashes and path checks. It adds bounded startup timing, fixes readiness/cleanup behavior and a reproduced incomplete-cache defect. No business schema, migration, durability settings, release assets or installed desktop entry are changed.

- Startup file measurements use fixed relative identifiers, elapsed milliseconds and bytes read. Only 17 measurements are retained in memory, then queued after hashing to avoid competing log I/O. Missing and modified files, including changes preserving both size and modification time, still fail closed.
- Entry/ownership, manifest, file verification, database runtime preparation, PostgreSQL spawn/readiness, application process/health and confirmed/unconfirmed browser requests are distinguishable. Sending a browser request is not counted as confirmation of an application window.
- Startup timing events survive sanitized export and are not collapsed across repeated startups. Raw output, private paths, credentials and business details remain withheld.
- Managed database readiness has one parent-owned monotonic 90-second budget, including launcher creation. A new internal `NGT_DATABASE_MANAGED_READINESS=1` marker prevents the child exhausting its old 100-attempt limit. Independently run scripts and old-manager calls without the marker retain their own bounded 90-second wait. Temporary refusals retry; permanent failures stop promptly. Owner-pipe closure is handled even before database preparation finishes.
- Database-ready detection checks the launcher's exact PID every 200 ms. Application health has a real 180-second monotonic limit, requests bounded by remaining time, 250 ms polling for five seconds and 500 ms thereafter. Existing version/database checks remain intact.
- Startup failure with confirmed process cleanup is recorded as `startup-failed`; unknown or live processes still produce `database-stop-unconfirmed`. Abnormal exit codes remain abnormal, and the original readiness failure is retained alongside cleanup errors.
- A matching runtime-cache marker no longer hides a missing cached file. Cache checks/copies are timed; complete same-version caches are reused. Fingerprints and existing cache verification policy are otherwise unchanged.

## Reproductions and process evidence

The original user diagnostic remains incomplete. These tests establish executable defects and corrected behavior; they do not prove the shop machine's original root cause.

| Scenario | Baseline evidence | Updated evidence |
| --- | --- | --- |
| Temporary refusal injected for 25 seconds | Actual launcher ended after 100 attempts / 10.904 s with `57P03` | First launch remained alive and became ready at 25.482 s; saved test data remained readable |
| Abnormal launcher exit after all processes stopped | Regression expected `startup-failed`, received `database-stop-unconfirmed` | Correct failed-start classification; unknown cleanup still retains the guard |
| Launcher fails before its startup gate opens | New regression received residual `database-starting` state | Confirm owned processes are stopped and persist the failed-start result before returning |
| Authentication refusal | Not separately timed on baseline | Failed in 0.972 s, preserving the original test database |
| Standalone timeout with a deliberately jumping `Date.now()` | Fixed-count behavior reproduced above | Monotonic deadline terminated at 90.389 s, more than 100 attempts, with `DB_READY_TIMEOUT`; original `57P03` retained in detail |
| Immediate PostgreSQL stop | Disposable fault injection only | PostgreSQL logged automatic recovery; both committed probe rows survived |
| Matching cache marker but missing cached `pg_ctl.exe` | New regression actually failed: copy not attempted | Cache is prepared again; intact cache reuse and version-change invalidation also pass |

The real Windows manager control path was also exercised with a non-networking Node launcher fixture. It ignored a wrong-PID marker, passed the supervised-readiness flag, and accepted its own marker only after 25 seconds. The same parent deadline/cleanup implementation was tested with a shortened three-second budget and left no owned Job processes. A real PostgreSQL process suite separately exercised startup, authentication, cancellation, exit and recovery on isolated dynamic ports.

## File verification experiment

Release-mode benchmark, same 17 real files, one discarded pass followed by 10 warm samples per mode. This is a component benchmark, not a cold-OS or desktop startup benchmark. The local archive used as a read-only asset fixture identifies itself as v2.0.27 / `f20bc0bf6866416256d0cdb65148ed9fa892213c`; it is not presented as exact-SHA release qualification for this change.

| Mode | Warm median | Range |
| --- | ---: | ---: |
| Serial, no timing output | 93.291 ms | 91.225–97.345 ms |
| Serial, per-file timing queued after hashing | 92.991 ms | 91.824–100.793 ms |
| Two-worker prototype, test code only | 66.034 ms | 65.334–66.608 ms |

The prototype saved only about 27 ms, below the required 500 ms absolute benefit. Target cold/HDD testing is also unavailable. Production therefore retains serial verification; the prototype exists only in an explicitly invoked benchmark test. The sub-millisecond serial difference is noise, not a claimed speedup.

The user's 37.6-second verification duration was not reproduced on this machine. It would be misleading to compare that shop measurement with the local warm numbers or promise the same reduction. New per-file timing will identify the slow component on that machine. End-to-end cold startup and already-running desktop-open latency remain unmeasured here.

## Validation and release boundary

- PASS: 97 distinct Rust library tests, including Windows Job/process control, remaining HTTP request budget, all-file integrity rechecks, cleanup classification and safe timing export. The final gate-failure and deadline cases were rerun after their change; the manual release-mode benchmark above was executed separately.
- PASS: 57 targeted Node unit tests covering startup, runtime cache and update compatibility; 8 real Windows PostgreSQL process cases, including 25-second refusal, actual 90-second timeout, early owner exit, WAL recovery and Unicode/space-path persistence.
- PASS: TypeScript, targeted ESLint/Prettier, Rust formatting and all-target/all-feature Clippy. Candidate manager/updater release builds and public `verify-release` CLI smoke checks validate an isolated file fixture, reject same-size tampering and accept its restoration.
- NOT RUN: three clean-OS cold boots, full desktop/browser startup timing, ordinary-user/offline Win10 22H2 acceptance and slow/HDD target measurements.
- NOT RUN: generated-installer acceptance on a disposable GitHub-hosted Windows runner, exact-candidate Verify MVP/Release Ready and Draft/production-updater release gates. Local process tests do not replace these.

Local evidence is retained under `.local/`: baseline cleanup/readiness regression logs, `manager-tests.log`, `database-process-tests.log`, `hash-benchmark.{log,json}`, `clippy.log`, candidate build/CLI results and isolated database logs. Fixture databases remain in dedicated `startup-db-test-*` directories; no formal or resident-preview database was used. This development commit is not a declaration of release readiness. No push, merge, tag, publication, installer deployment or resident-preview refresh is authorized by this task.
