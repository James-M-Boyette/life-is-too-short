# One-command full backup automation

**Status:** Local implementation and synthetic verification only. This report does not claim hosted Supabase access, production exports, or owner acceptance. The feature branch remains subject to independent review.

## Implementation

`pnpm backup:full` is a PowerShell 7 entry point. It dot-sources the existing external DPAPI helper and invokes its ordinary `Invoke-WithLitsSupabaseCredentials` function within the same scope. Missing helper, tool versions, Docker, project link, migration inventory, process failures, and interrupted exports fail closed with stage-specific messages. The Windows PowerShell 5.1 `backup-prod.ps1` remains the application-only exporter and performs the single interactive target confirmation.

Schema mode is detected by comparing remote migration IDs with the exact known mode sets: pre-recurrence, recurrence-installed, priority-installed, and priority-customized. Unknown/intermediate/incomplete states and deferred Broadcast are rejected. Existing offline `backup:prod -VerifyBackupDirectory` compatibility, including its accepted historical migration artifact shape, remains in place.

The shared [`backup-contract.ps1`](../../scripts/backup-contract.ps1) owns the app and combined COPY inventories, persistent Auth exclusions, the `recurrence_private.conversion_controls` operational exclusion, and plain SQL COPY framing validation. Both native-process helpers resolve `.ps1`, `.cmd`, and `.bat` shims through a PowerShell child using encoded JSON argument arrays; `.exe` files launch directly. Timeouts, stdout/stderr separation, exit checks, and sanitized errors apply to both paths. The full command validates exactly 12 app COPY sections and 14 combined sections at the current priority-customized baseline. It writes into an owner/SYSTEM-protected unique timestamped directory and checks ACL readback for the root, exported files, and child directories. Unexpected allow entries and partial rights fail closed. The full manifest is published only after both artifacts pass framing, size, hash, ACL, and app-manifest verification. Failed work is left in a `.partial-full-*` directory and cannot be accepted by the offline full verifier.

`pnpm backup:verify-full -- <directory>` performs local verification only. It needs no hosted credentials or connection and is not a restore rehearsal.

## Synthetic verification

| Check | Result | Evidence |
| --- | --- | --- |
| Application/combined inventory counts | **Passed** | Priority-customized inventory is 12 / 14 tables. |
| Required Auth and operational exclusions | **Passed** | Exclusion list includes MFA recovery codes, OAuth authorizations and conversion controls. |
| Valid COPY framing, data rows, completion marker and supported trailing SQL | **Passed** | Synthetic 14-table fixture includes `RESET ALL`, comment, and `\unrestrict`. |
| Missing and unexpected table rejection | **Passed** | Synthetic fixtures rejected. |
| Malformed header and interrupted COPY rejection | **Passed** | Synthetic fixtures rejected. |
| Missing helper, target mismatch, missing Docker command, other missing command and native nonzero exit | **Passed** | Synthetic path/target checks and harmless `cmd.exe` processes; no Docker daemon was queried. |
| Exact priority-customized migration detection | **Passed** | Synthetic table detected the known 25-migration state; one extra remote ID was rejected. |
| Helper visibility from the dot-source scope | **Passed** | A temporary synthetic helper defined an ordinary function without global scope; the wrapper invoked it and confirmed it did not leak into the caller. |
| Windows PowerShell pnpm shim process handling | **Passed** | Windows command resolution selected a temporary `pnpm.ps1`; both process helpers forwarded arguments containing spaces, quotes and shell metacharacters losslessly, and rejected a nonzero exit. |
| Unexpected/partial ACL allow rules and inheritance policy | **Passed** | Synthetic ACL rule tests rejected an unexpected identity, partial read grants and non-inheritable root rules. The runtime also checks every exported file and child directory. |
| Applying and reading back destination ACLs in this managed sandbox | **Blocked** | The sandbox filesystem did not retain `SetAccessRuleProtection`; the production wrapper checks root protection and all descendant allow entries, then stops before export if the filesystem does not retain the owner/SYSTEM-only ACL. |
| Hosted exports and production credentials | **Not run by design** | No hosted connection or production export was attempted. |
| Docker-dependent local export/restore | **Not run** | The owner’s retained/test database was not contacted or modified. |
| Actual Node 24 / credential-helper / Docker-backed owner command | **Not Run** | The local NVM shell had no active Node version; only Node 22 was available by explicit path. The Node 24 check and all external boundaries were exercised with synthetic test doubles. |
| Documented pnpm entry points in a fresh PowerShell 7 process | **Passed** | Used the pinned pnpm 9.15.9 JavaScript entry through the available Node 22 path because NVM had no active Node version. Synthetic invalid-target cases confirmed arguments reach both `.ps1` entry points without starting an export. |
| Existing Windows PowerShell 5.1 backup validation/orchestration suite | **Passed** | 77 checks passed, including native process handling, exact automatic mode detection, migration history compatibility, manifests and failure artifacts. |
| Angular/production builds | **Not applicable** | No application source or build configuration changed. |

The synthetic command was run in a new `pwsh -NoProfile` process. It exercises successful and failed orchestration with mocked local boundaries, but does not exercise the external credential helper, real Docker availability, remote migration output, real CLI export, hosted project behavior, or ACL application on the owner’s storage. The owner should run the full command only after this change is merged, the checkout is clean, Node 24 is active, and the usual backup authorization and storage safety checks are satisfied. If the ACL readback check fails on the intended backup destination, the owner should stop and choose another approved protected local destination rather than weakening the check.

## Operational constraints

The current expected production baseline is 25 approved installed migrations in `priority-customized`, with Broadcast excluded. Exact expected table coverage is enforced rather than inferred from observed dump rows. The two exports are separate database operations, so use the existing write/Auth/worker freeze guidance across both; the combined dump itself captures selected Auth and application schemas in one database snapshot. Hashes detect accidental changes but do not encrypt or authenticate storage. Keep the combined Auth dump on approved protected storage and out of Git, CI artifacts, and shared logs.
