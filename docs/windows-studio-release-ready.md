# Windows Studio Release Ready

Release Ready qualifies one exact source commit before creating a release tag.
It requires the Verify MVP gates and the disposable Windows installer, repair,
and Rust online-update acceptance jobs to pass for that commit. The online
update test serves the exact candidate installer and assets through a local
mock GitHub Releases API, then verifies the installed version, commit, database,
and business data.

The versioned backup import job runs the supported business backup fixtures
against an isolated PostgreSQL database. It covers the legacy v1 and v9 formats,
the current v10 round trip, import rollback, and rejection of a repeated import.

The formal tagged-release workflow adds a standard-user production-updater
acceptance against the exact candidate Draft Release. It checks the Draft build
identity and asset hashes through an isolated `GH_CONFIG_DIR`, then verifies
that the packaged Rust updater downloads the exact installer, completes the
update, and preserves the business database and seeded business data. The
GitHub CLI token-source matrix runs in the Windows candidate build.

The installer gate covers the published v2.0.26 baseline and a missing previous
run-state record, retaining seeded business data. The isolated web-update test
uses a synthetic lower core version and clicks the real installed web UI once;
it does not mock the web API or replace the native result-file protocol. A
separate updater-test repository is not required. Release Ready remains non-writing: it does not create
tags, Draft Releases, public Releases, or GitHub repository refs. The formal
tagged-release workflow retains the exact-SHA Verify MVP, Release Ready,
publication, and asset-integrity gates.

## Workshop qualification for v2.0.26

The `windowsPrereleaseVersion` entry in package.json holds this exact version's
verified assets in a private Draft. It does not publish a prerelease. Use the
installer from that Draft for both real Windows checks, then publish that same
Draft as a stable release. Record the tagged commit and installer SHA256 before
testing and check both again before publication. Do not rebuild or replace assets
after workshop qualification.

- On clean Win10 22H2 x64, install offline as a standard user. Verify no login
  startup entry and that the desktop entry starts the application on demand.
- On a disposable copy of the workshop state, use the real v2.0.23 and v2.0.24
  installers to reproduce the failed upgrade, then run the Draft installer and
  verify the active version, database and Windows registration. Run the legacy
  updater handoff separately. Keep the actual business JSON in the workshop's
  isolated environment and record the import outcome and business reconciliation.
- Also run the v2.0.26 installer while the currently installed NGTManager runtime
  and business window are still open. Do not close the app first. Confirm the
  installer safely stops the active runtime, completes the replacement, and
  returns with the new version healthy. If installation fails, confirm the one
  NGTManager diagnostics export contains both structured manager diagnostics
  and the sanitized Inno Setup log excerpt.
- Interrupt preparation, migration, database recovery and Windows registration
  separately. Compare the operation ID, version, backup and terminal result.
  Check drag/minimize responsiveness throughout installation and record three
  comparable runs on the same machine.

Cloud acceptance uses a disposable hosted runner and a synthetic update
baseline. Both real Windows checks are required before the Draft is published.

## Candidate promotion and v2.0.27 recovery fixes

Release Ready builds once. The tag workflow downloads the unique, unexpired
candidate artifact by run ID and artifact ID, with a name scoped to the exact
SHA and run attempt. It also requires the matching acceptance-updater artifact;
the acceptance binary is never included in production packages. Artifacts are
retained for seven days. Missing/expired artifacts block promotion; rerun Release
Ready for the same SHA rather than rebuilding in the tag workflow. Installer,
web-update and backup acceptance evidence is reused for these same bytes. The
formal workflow still tests the production updater against the Draft and hashes
all public downloads after publication. Deliberate Draft holds are explicit.

The v2.0.25 baseline is a local candidate, not an existing public Release. Its
retained local installer has SHA256
`be245529cf2ea17b0fa33c0f3020e0b06f118992daeaeb12ae521f7f1c4bb921`.
Use `BaselineVersion`, `BaselineInstallerPath` and `BaselineSha256` in the hosted
installer acceptance when that exact file is provided. Do not invent a public
v2.0.25 download or count synthetic metadata as real old-version qualification.

Older installations whose web command rejects `--result-file` cannot download
their own fix through that broken command. They need one manual **in-place**
installation of the new candidate. Preserve data and backups; do not uninstall
or replace files in the already published v2.0.26 Release. Real Win10 workshop
qualification, old local-candidate acceptance and new cross-run Actions behavior
remain separate evidence requirements until actually executed.
