# Backup Workflow — Windows Native Command Handling

**Base:** updated `main` after PR #147, `a7d20ce`
**Branch:** `codex/backup-native-command-handling`
**Scope:** Windows PowerShell native process handling in the owner-operated backup script. No hosted Supabase, production credentials, backup files, migrations, grants, Cron jobs, or application data were accessed or changed.

## Finding and reproduction

The owner-facing command runs under Windows PowerShell 5.1 with `$ErrorActionPreference = 'Stop'`. The previous `Invoke-BackupCli` merged native stdout and stderr with `2>&1`. Windows PowerShell converted ordinary stderr text from a successful process into a terminating `NativeCommandError`, so the script stopped before inspecting `$LASTEXITCODE`.

This reproduced locally with Windows PowerShell `5.1.26100.10248` and harmless `cmd.exe` output:

```powershell
$ErrorActionPreference = 'Stop'
$output = & $env:ComSpec /d /c 'echo diagnostic-on-stderr 1>&2 & echo valid-stdout' 2>&1
```

The command terminated on `diagnostic-on-stderr` even though `cmd.exe` exited zero and wrote `valid-stdout` to standard output.

## Correction

`Invoke-BackupNativeCommand` now resolves the executable before invocation, temporarily changes error handling only around that process call, captures standard output separately, discards standard error, and immediately captures the freshly reset `$LASTEXITCODE`. It restores the previous error preference and exit-code variable afterward. Missing executables, launch errors, absent/invalid exit codes, and nonzero exits all fail closed without persisting CLI diagnostics. `Invoke-BackupCli` restores its caller's working directory, including failure paths.

The `git status` and `git rev-parse` calls used for source provenance also use this wrapper, so Git stderr cannot trigger the same PowerShell behavior. Their exit codes and stdout are checked separately. Target confirmation, migration baselines, canonical source hashes, dump structure checks, staging, and publication safeguards remain in place.

## Verification

Command, executed in Windows PowerShell 5.1:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/test-backup-validation.ps1
```

**Passed: 40 checks** — the original 33 validation/orchestration checks plus seven actual-process regressions:

- stdout only with exit code zero;
- informational stderr plus valid stdout with exit code zero;
- stderr and nonzero exit code;
- nonzero exit code without stderr;
- missing executable;
- stdout isolation for version and migration-list parsing;
- restoration of strict error handling and the caller working directory.

The existing partial/failed artifact and non-overwrite checks remain included in the 33 original cases. The test uses real `cmd.exe` processes, not only a PowerShell `pnpm` mock. `.github/workflows/deploy-pages.yml` already runs this script in the Windows PowerShell CI job, so the new cases are included without adding a separate job.

| Check | Result | Notes |
| --- | --- | --- |
| Windows PowerShell 5.1 native-process suite | **Passed** | 40 checks; stderr never appears in parsed stdout; nonzero and missing-command cases fail closed. |
| Existing backup validation and publication protections | **Passed** | 33 existing cases retained and passed. |
| Pinned Supabase CLI version through corrected PowerShell boundary | **Passed** | `supabase.exe --version` returned `2.120.0` with a disposable local CLI profile and no database/network request. |
| Actual Supabase CLI dump through the corrected PowerShell boundary | **Blocked** | The local Docker Linux-engine named pipe was absent before the harness could create its isolated network. No container, network, or database call was made. No Docker restart was attempted. The earlier direct CLI acceptance from PR #147 is not equivalent evidence for this new PowerShell boundary. |
| Hosted backup, credentials, migrations, grants, Cron, or activation | **Not run by design** | This correction does not authorize production access or retry the owner's backup. |

No Angular tests were run because application code is unchanged. The Windows CI job will provide clean-checkout automated verification for the native process regressions.

## Remaining limitation

Native stderr is deliberately discarded, including potentially useful CLI error text, to avoid leaking sensitive diagnostics into logs or backup artifacts. A failed process reports its executable and exit code only. Operators should use the separately approved, secure Supabase tooling to investigate a failure; this script does not persist stderr.
