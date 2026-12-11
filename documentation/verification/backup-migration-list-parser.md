# Backup Workflow — Migration-List Format Compatibility

**Base:** updated `main` after PR #148, `f880770`
**Branch:** `codex/backup-migration-list-parser`
**Scope:** strict parsing of the pinned Supabase CLI migration-list output. No hosted connection, credential access, production backup, migration, grant, Cron, or recurrence activation was performed.

## Finding

After the Windows PowerShell native-command correction, the owner-operated backup advanced past the stderr failure and stopped because `Get-MigrationBaseline` did not recognize the pinned CLI table. The owner supplied a read-only diagnostic from Supabase CLI 2.120.0 under Windows PowerShell 5.1.26100.10248. Its output wraps each Local, Remote, and Time (UTC) cell in backticks, including remote-empty cells represented as a backtick containing a space. The old parser only matched bare numeric identifier cells and an unwrapped date prefix, then skipped every line that did not match; it therefore rejected the entire table as unsupported.

The first committed fixture accidentally omitted the owner-supplied row for `20261207010000_add_recurring_working_set_read.sql`. That transcription mistake made the regression reject the incomplete fixture and was incorrectly reported as a discrepancy in the owner's inventory. The corrected fixture now matches the complete supplied output. It passes strict parsing and establishes **22 local IDs**, **eight installed remote migrations**, **thirteen pending approved recurrence migrations**, and **one deferred Broadcast migration**. A separate explicitly synthetic negative fixture removes the working-set-read row and is rejected by the exact local inventory check.

## Correction

`Get-MigrationBaseline` now parses exactly three named columns and validates every row instead of silently ignoring malformed content. It removes only properly paired backtick wrappers, supports empty wrapped/unwrapped cells and the prior unwrapped table format, accepts ASCII pipe and box-drawing separators, validates fourteen-digit IDs and real timestamps, and rejects duplicate IDs, all-empty rows, unexpected columns, malformed quoting, repeated separators, malformed lines, and nonblank content after trailing table whitespace. It continues to compare the full local identifier set against the approved plus deferred manifest and the full remote set against the exact selected baseline. Partial recurrence installation and a remotely installed deferred Broadcast migration still fail closed.

The pinned CLI's `supabase migration list --help` advertises `--output-format text|json|stream-json`, but an actual migration-list invocation against a synthetic ledger could not be completed. Docker Desktop is available, but this host did not actually publish a requested ephemeral `127.0.0.1` database binding: container inspection retained the requested `HostConfig.PortBindings`, while `docker port <container> 5432/tcp` reported no public port and `.NetworkSettings.Ports` contained no active binding. The disposable test aborted before invoking migration-list, then removed only its uniquely labeled container and internal network. Explicit `--expose 5432` did not change that result. No Docker settings or retained containers were modified. The production command was not changed based only on help text; the complete owner-captured table is the fixture verified by the parser.

## Verification

Windows PowerShell 5.1 command:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/test-backup-validation.ps1
```

**Passed: 61 checks** — all 40 existing backup validation/orchestration checks remain, plus 21 migration-list parser, process-boundary, and synthetic orchestration checks. New coverage includes:

- exact complete owner-supplied output (passes with 22 local / 8 installed / 13 pending / 1 deferred);
- a separately labeled synthetic omission of the working-set-read migration (fails the exact local inventory check);
- complete recurrence-installed and pre-recurrence inventories using wrapped cells;
- unexpected remote-only, missing-local, extra-local, duplicate, malformed-row, malformed-quote, and invalid-timestamp rejection;
- rejection of identifiers that are not exactly fourteen digits;
- partial recurrence and installed deferred Broadcast rejection;
- LF/CRLF, surrounding whitespace, empty cells, supported box-drawing separator, and prior unwrapped format;
- exact complete captured output through actual `cmd.exe` stdout and the corrected PowerShell boundary;
- successful backup orchestration and validated manifest publication using the complete owner-supplied table.

The owner-supplied output and approved local source inventory agree. The earlier discrepancy was caused solely by the incomplete fixture transcription. No fixture altered the approved migration manifest or weakened its exact-match requirement.

The pinned CLI help command succeeded in a disposable local profile and reported the output-format choices. Docker server 29.8.2 was available only through an elevated read-only Docker API call. The synthetic database dump harness then passed: pinned CLI 2.120.0 ran through Windows PowerShell 5.1 `Invoke-BackupCli` on a uniquely labeled container attached to an internal, no-port network. It emitted ten expected COPY sections (4,369 bytes), and the repository's actual dump validator accepted the output; the machine-readable result is [supabase-cli-backup-local.json](supabase-cli-backup-local.json). A database-backed migration-list call and CLI JSON behavior remain unverified because the required loopback port was not actually published. The native `cmd.exe` boundary regression parses the captured table format, and backup orchestration publishes a validated synthetic manifest, but that is not actual CLI migration-list acceptance. Docker, global networking, firewall, antivirus, hosted Supabase, credentials, and the retained owner-test environment were untouched. No production backup was retried.

`python -B -c "import ast,pathlib; ast.parse(pathlib.Path('scripts/test-supabase-cli-backup.py').read_text(encoding='utf-8'))"` and `git diff --check` passed. `pnpm format:check` was attempted but could not start because the managed Node version shim reports “No active Node.js version is configured”; this change contains no Angular source, which is the formatter's configured scope. No Node version was installed or switched for this assignment.

## Remaining action

The parser's earlier fixture discrepancy is resolved. Any production backup remains subject to the runbook's target confirmation, provenance, exact baseline, dump validation, publication and owner-operated safeguards. This source/test correction does not itself establish a successful hosted backup, hosted inspection, or production recovery.
