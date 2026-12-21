# Recurring RPC conflict compatibility

## Scope and finding

The recurrence RPCs used SQLSTATE `40001` for expected application-level stale-revision conflicts. PostgREST 14.5 can retry an application-raised serialization code rather than promptly returning the conflict. The Task Priorities Phase 2 fix established `PT409` as the application conflict code.

The additive migration `20261221000000_fix_recurring_rpc_conflict_sqlstates.sql` replaces the reviewed stale-revision raise in nine existing function definitions: conversion, occurrence outcome, rescheduling, series state, both rule revisions, both Resume operations, and exact materialization. Each function is guarded by both its expected `40001` code and its operation-specific stale-revision message. Genuine PostgreSQL serialization failures remain unchanged. The migration retains each function's owner, ACL, security mode, volatility, and configuration.

## Non-superuser migration and privilege restoration

The migration runs as the existing `postgres` migration principal; it does not require superuser status. It uses the same `recurrence_converter` role required to replace the converter-owned function and temporarily enables `SET ROLE` for that function. It temporarily grants `CREATE` on `public` only when the converter does not already have effective CREATE access. It handles the existing direct membership by grantor: if the temporary grant creates a separate membership row, it removes only that row; if it updates the current grantor's existing row, it restores its original SET option. It verifies the full original membership state and effective schema privilege before commit. A failure rolls back the transaction.

**Isolated database evidence: Passed.** The harness confirmed that local `postgres` is not a superuser, applied the migration as `postgres`, and compared all `postgres` membership rows including grantor, ADMIN, INHERIT, and SET flags before and after. Function ownership and execution attributes were also checked by the migration. No role was permanently elevated.

## Exact migration and backup boundaries

The current recurrence source manifest is exactly 23 files (8 predecessors plus 15 recurrence migrations); Broadcast remains excluded. New artifacts must contain that exact ordered inventory and source hashes. Current installed migration totals are 8 for `pre-recurrence`, 23 for `recurrence-installed`, 24 for `priority-installed`, and 25 for `priority-customized`.

Backup verification also retains the previously accepted historical inventory: the exact 22-file recurrence prefix, with its matching source hashes and digest. In particular, the deployed priority-customized boundary of 24 installed migrations remains verifiable as 22 recurrence migrations plus the priority and customization migrations. This compatibility path does not accept an arbitrary shorter inventory: missing, reordered, extra, hash-mismatched, or cross-boundary migrations are rejected. New artifacts continue to require the full current 23-file inventory.

## Isolated PostgREST acceptance

The local harness verifies all nine current function definitions and makes a deliberately stale Pause request through PostgREST. The request must return HTTP 409 with SQLSTATE `PT409` promptly.

- `recurrence-installed`: passed. The stale request returned HTTP 409 / `PT409` in 0.181 seconds. Synthetic pinned-CLI Auth/application export and transactional restore passed.
- `priority-customized`: passed. The stale request returned HTTP 409 / `PT409` in 0.186 seconds. The synthetic export contained the expected 14 COPY tables; hash recheck, transactional restoration, original UUID/password authentication, RLS isolation, foreign keys, and low-contrast priority restoration passed.

The runs use disposable isolated synthetic resources only. No hosted project or retained owner-test database was accessed.

## Phase 2 release evidence

The owner reports the Phase 2 production release at the preceding 24-migration boundary and validated backups: 152,863-byte application-data export and a combined Auth/application export containing 14 tables and 157,745 bytes. These remain owner-reported facts and were not independently inspected here. This assignment did not apply the new recurrence compatibility migration to production.

## Verification

- `python scripts/test-auth-recovery.py --cli-schema-mode recurrence-installed --report documentation/verification/recurring-rpc-conflict-compatibility-local.json` — passed.
- `python scripts/test-auth-recovery.py --cli-schema-mode priority-customized --report documentation/verification/recurring-rpc-conflict-compatibility-priority-customized-local.json` — passed.
- `powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/test-backup-validation.ps1` — passed all 76 checks, including positive verification of the current 23-file inventory, all four historical migration modes (8/22/23/24 installed), and rejection of an altered historical prefix.

The database harness runs additionally establish PostgREST error status and code, the pinned CLI restore path, and the function metadata assertions. No hosted access or production mutation was performed.
