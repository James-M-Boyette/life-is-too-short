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
| Windows PowerShell 5.1 native-process suite | **Passed** | 40 checks; stderr never appears in parsed stdout; nonzero and missing-command cases fail closed. Re-run after the recurrence test correction: 40/40. |
| Existing backup validation and publication protections | **Passed** | 33 existing cases retained and passed. |
| Pinned Supabase CLI version through corrected PowerShell boundary | **Passed** | `supabase.exe --version` returned `2.120.0` with a disposable local CLI profile and no database/network request. |
| Actual Supabase CLI dump through the corrected PowerShell boundary | **Blocked** | The local Docker Linux-engine named pipe was absent before the harness could create its isolated network. No container, network, or database call was made. No Docker restart was attempted. The earlier direct CLI acceptance from PR #147 is not equivalent evidence for this new PowerShell boundary. |
| Hosted backup, credentials, migrations, grants, Cron, or activation | **Not run by design** | This correction does not authorize production access or retry the owner's backup. |

## PR #148 recurrence date-test follow-up

GitHub Actions run `48707829732` passed all 40 Windows backup workflow checks. Its Angular Verify job reported 875 passing tests, three failures, and three existing skips. The failures were two TasksPage management actions and a fixed-rule Repeat Editor action, each supplying December 10, 2026 while managed eligibility was computed from the real current date.

The diagnosis was reproduced locally on December 11. Before correction, the Repeat Editor suite had two failures (including the Los Angeles timezone case after local midnight), and the TasksPage suite had both reported failures. `eligibleToday` intentionally reads the current instant in the managed rule timezone; production date validation was correct. The failure was date-dependent fixture design, not an application defect.

The tests now set Vitest's system clock before their first fixture change-detection/component initialization and restore real timers in `afterEach`. The affected management tests use explicit December 9, 10, or 11 clocks according to the behavior they test. A new regression confirms that a December 10 occurrence remains rejected when the UTC managed-rule date is December 11. The Los Angeles management test freezes at `2026-12-11T00:30:00Z`, when UTC is December 11 but Los Angeles is still December 10, and verifies the date remains eligible. No recurrence business logic changed.

| Follow-up check | Result | Notes |
| --- | --- | --- |
| Repeat Editor suite | **Passed** | 20/20 under UTC and 20/20 under America/New_York. Includes a genuine past-date rejection and the UTC/Los Angeles midnight boundary. |
| TasksPage suite | **Passed** | 105/105 under UTC and 105/105 under America/New_York. |
| Full Angular suite | **Passed** | 879 passed, three existing skips, zero failures. |
| Formatting | **Passed** | Repository-wide Prettier check. |
| Production build | **Passed with existing warnings** | No budget changes; warnings remain for `task-row`, `app-sidebar`, and `repeat-editor` component styles. |
| Windows PowerShell backup validation/orchestration | **Passed** | 40/40, including all 33 existing safeguards. |
| Docker availability / CLI database-dump boundary | **Blocked** | `docker info` could not connect to `npipe:////./pipe/dockerDesktopLinuxEngine`; no dump retry was attempted. Docker, firewall, and antivirus settings were untouched. |

This checkout had no active NVM-managed Node version (`nvm list` reported none installed), so Angular and Prettier commands were run through the available bundled Node 24 runtime and repository-local CLI entry points. No runtime installation or global configuration change was made. The Windows PowerShell suite used `powershell.exe` directly.

## Remaining limitation

Native stderr is deliberately discarded, including potentially useful CLI error text, to avoid leaking sensitive diagnostics into logs or backup artifacts. A failed process reports its executable and exit code only. Operators should use the separately approved, secure Supabase tooling to investigate a failure; this script does not persist stderr.
