# Installer progress initialization repair

## Scope

Base: `193f5d51c65efaaf0878bca60e27f46fab5291a9`.
Branch: `codex/installer-progress-initialization`.

Fix the fixed yellow segment that appears before the first extraction progress
callback. Startup after boot is deferred. Installation transactions, package
verification, database operations and desktop preview configuration are unchanged.

## Cause and change

The fill control was created visible at a fixed width of 96 scaled pixels.
Activity mode only changed a Boolean, leaving its previous geometry visible
until a later animation update. Layout changes also retained the old fill width.

The fill is now hidden with zero width before parenting. A shared renderer
immediately applies measured or activity geometry. Activity starts outside the
track, repeated heartbeats retain the animation clock, and resizing recomputes
geometry without resetting measured progress or the clock. Phase transitions
reset their own progress; measured progress remains monotonic within a phase.

Completion fills the track only when the manager result reports success. Failure
stops activity, retains the last measured position when available, and ignores
subsequent native extraction callbacks. Existing attempt-ID filtering remains.

No production timer, thread, polling loop, bitmap cache or dependency was added.
Moving an activity segment only changes its position; its rounded region is
recreated only when dimensions change. Pixel-test bitmaps are test-only and are
released in `finally` blocks. No memory/performance savings are claimed.

## Executed verification (2026-12-04)

- **Baseline FAIL:** adding the initial geometry assertion to the previous
  implementation produced `Initial progress exposes an unmeasured fill before
  the first extraction callback`. Local evidence:
  `.local/desktop-ui-test-7794d7c34d7346e89fb1456025663b57/english.txt`.
- **PASS, Inno Setup 6.7.1:**
  `scripts/test-windows-studio-desktop-ui.ps1 -CompilerPath .local/inno-6.7.1/ISCC.exe`.
  English, Italian, Simplified Chinese, automatic language and automatic silent
  entries passed. Each runs the progress transition sequence three times.
  Evidence: `.local/desktop-ui-test-adfd5ce6aa8e41639fb9acd93d8a60f2`.
- **PASS, Inno Setup 6.7.3:** the same five entries passed before testing the
  release-pinned compiler.
- **PASS:** production preprocessor path compiled with Inno 6.7.1, without
  `DesktopUiTest`, using the noninstallable UI payload. Its output under
  `.local/noninstallable-script-compile` was never executed.
- **PASS:** `git diff --check`.

Coverage: empty initial geometry and native painted pixels; real zero and
measured callbacks; monotonicity; activity/measured handoff; invalid counters;
clamping; foreign attempt; failure and success; repeated heartbeats; eight
manager phases; button styles; rounded regions; minimize/restore; and 16
normalized layout cases (four resolutions with 96/120/144/192 DPI sizing).
Normalized layouts do not change the operating system DPI. Native pixel checks
paint controls into a test bitmap; they are not a recorded visible installation.
The UI fixture exits before installation transactions.

The pinned compiler was downloaded from the [official 6.7.1 release](https://github.com/jrsoftware/issrc/releases/tag/is-6_7_1),
with SHA256 `4d11e8050b6185e0d49bd9e8cc661a7a59f44959a621d31d11033124c4e8a7b0`
and a valid Authenticode signature. Its task-local portable installation did not
replace the system compiler.

## Three omission reviews

1. **State and boundaries:** creation, first zero callback, phase reset,
   monotonic measured progress, repeated activity, wrong attempt, failure and
   verified completion are covered by executed UI assertions.
2. **Rendering and cost:** mode changes update immediately; resizing preserves
   state and clock; production allocates no new frame buffers or background
   workers. Test GDI resources are released.
3. **Delivery and limits:** independent worktree preserves the main checkout.
   Both compiler branches compile. Real installation, extraction timing and
   three visible full runs, actual Windows DPI switching, and hosted Windows
   candidate acceptance are **NOT RUN**. They remain required before release;
   local checks do not establish release readiness. No push, merge, tag,
   publication or desktop preview update was performed.
