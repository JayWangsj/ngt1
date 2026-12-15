# Windows install, update and startup timings

Measure each lifecycle separately on the same Windows image and machine.
Use the same target package contents, retained business snapshot and
network conditions. For the online path, record network transfer time
separately from time spent in the installer.

| Workflow | Start | End |
| --- | --- | --- |
| Offline installation | Confirm installation in the wizard | Registration succeeds and the first workspace is interactive |
| Online update | Confirm the offered update | Target version is healthy, work can resume, and the task leaves reconnecting |
| Startup | Open the desktop launcher | Workspace is interactive with the expected runtime and database |

Use the disposable Windows installer and production updater acceptance
workflows for installation and update. Measure fresh and retained data
installs, then run cold and warm starts for ASCII and Unicode paths.
Report median, P95, and failures with the exact source SHA and fixture
identity. A speedup for a phase does not establish a workflow speedup.

The updater writes completed phase times in the update log and structured
diagnostics. The installer records its extraction, copy, candidate
verification and transaction stages. Startup diagnostics record the
runtime manifest, PostgreSQL cache and application readiness.

## Local results

- Baseline `737f62d`, 1,024 warm PostgreSQL cache files, five warmups and
  30 alternating samples. Median 84 to 53 ms and P95 107 to 67 ms.
  A repeat while other local checks were running measured median 206 to
  115 ms and P95 409 to 142 ms. The two runs are reported separately.
  Reproduce with `node scripts/benchmark-windows-runtime-cache.mjs 737f62d`.
- The installer reuses a copy buffer. The streamed-copy test verifies both
  correct output and rejection of altered bytes.
- The updater validates the small checksum sidecar against release
  metadata before downloading the installer. Invalid metadata transfers
  no installer bytes. The streamed installer is still compared with the
  checksum before being renamed and launched.

End-to-end installation, update and startup timings are pending installer
candidate acceptance. The cache measurement improved by 1.59–1.79× at the
median across the two runs.
