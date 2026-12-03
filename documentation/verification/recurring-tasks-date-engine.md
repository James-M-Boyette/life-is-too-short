# Recurring tasks — Phase 1 date evaluator

December 3, 2026. Implementation branch: `codex/recurring-tasks-date-engine`, based on main `a230908`, with the reviewed design retained in commit `556d817`. Local verification only; no hosted access or application migrations.

## Implemented contract

The feature-local [model](../../src/app/features/tasks/recurrence/recurrence-date.model.ts) and [pure functions](../../src/app/features/tasks/recurrence/recurrence-date.util.ts) have no Angular, state, network or runtime package dependencies. The only application type reused is the existing Planned/Due field union.

- `getFixedOccurrence(rule, index)` evaluates a zero-based slot from the original anchor. The selected field is explicit; no companion date is inferred.
- `findNextFixedOccurrence(rule, date, inclusive?)` binary-searches the schedule. Its default is strictly after the supplied date.
- `enumerateFixedOccurrences(rule, window)` seeks to the window start and returns at most 1,000 slots with explicit `hasMore`/`nextIndex`. Both window endpoints and the rule end date are inclusive. `nextIndex` can be passed to the indexed evaluator; this is not a persistence cursor.
- `getCompletionSuccessor(rule, event, successorIndex)` uses the actual completion instant's date in the rule zone, or an explicit skipped nominal expected date and retained calendar anchor. It never consults today's date or discards overdue successors. Completion establishes a new calendar anchor; a skip preserves it.
- `getDateInTimeZone(instant, zone)` accepts explicit-offset RFC3339 instants and returns a Gregorian calendar date. It rejects naive timestamps, invalid dates and invalid zones.

Dates are strict `YYYY-MM-DD` in years 0001–9999. Positive safe-integer intervals are supported; product/SQL interval quotas remain a later decision. Out-of-range future slots return null. Invalid rules/arguments throw `RangeError`. The evaluator does not infer account ownership, generate IDs or allocate successor indices; those are future atomic persistence responsibilities.

Monthly/yearly fixed slots calculate directly from the original day/month, not from the previously clamped result. Completion-based skip chains also retain the anchor (January 31 → February 28 → March 31). Each actual completion intentionally resets that anchor to its actual local date.

Weekly schedules use ISO weekdays 1–7 and Monday-based weeks. The anchor's week is week zero; only selected days on/after the anchor appear in that partial week, followed by every Nth week. Missing weekday selection means the anchor's weekday. Input weekday arrays are copied/sorted without mutation. A rule whose end date excludes every selected slot is invalid. Conversion UI may impose a stricter first-slot selection later; it is not implemented here. Selected weekdays are supported only for fixed weekly recurrence.

Slots have a deterministic JSON tuple key `[seriesId, ruleVersionId, slotIndex]`; dates are not identity. Results and nested date boundaries are frozen copies. Replace expires at the next nominal slot within this rule's end/date domain; Keep and the final slot have no expiry. Later rule edits or occurrence-only rescheduling cannot mutate an already returned boundary. This does not yet enforce any lifecycle in the database.

## Timezone boundary policy and limitations

Calendar arithmetic uses UTC solely to encode Gregorian date ordinals; it never adds 24-hour durations to zoned instants. The caller supplies the series zone. Host-local `Date` constructors/getters are not used. `Intl` validates IANA-style identifiers (or UTC); fixed offsets and ambiguous abbreviations are rejected. Runtime and PostgreSQL timezone databases can differ after political rule changes, so later releases must repeat relevant golden comparisons.

`availableOn` and `expiresOn` deliberately contain **date + zone**, not a JavaScript-resolved midnight instant. Later persistence resolves `date::timestamp AT TIME ZONE zone`. PostgreSQL chooses the pre-transition offset for nonexistent local times and the post-transition offset for ambiguous times; see [PostgreSQL 17's documented policy](https://www.postgresql.org/docs/17/datetime-invalid-input.html). This avoids relying on JavaScript's different fold disambiguation.

Actual PostgreSQL checks cover New York 23/25-hour days, São Paulo's midnight gap and Havana's midnight fold. They also establish that Samoa's skipped December 30, 2011 resolves to December 31. **Persistence gate:** reject a boundary whose resolved instant does not round-trip to its nominal date, rather than silently activating two slots together. The pure date engine can represent that nominal date; it does not claim that every civil midnight exists, implement inverse timezone conversion, or enforce that future persistence rejection. No custom timezone resolver was introduced.

## Verification

Node 24.22.3, pnpm 9.15.9, existing NVM runtime. No runtime upgrade or persistent PATH change.

| Check | Result |
| --- | --- |
| Focused recurrence spec | 105 tests passed. |
| Full configured Angular suite | `pnpm testNoWatch`: 538 passed, 2 existing local-integration tests skipped. Existing reactive-form disabled warnings and jsdom navigation messages remain. |
| Type checks | `pnpm exec tsc --noEmit -p tsconfig.app.json` and `-p tsconfig.spec.json` passed. |
| Formatting | `pnpm format:check` passed. |
| Production build | `pnpm build:prod` passed; existing AppSidebar 4.31 kB and TaskRow 7.25 kB component-style warnings remain. |
| PostgreSQL comparison | 46 shared golden cases passed on actual disposable PostgreSQL 17.6, with SQL session timezone Pacific/Auckland. No app migrations applied; no public application tables created. |
| Whitespace | `git diff --check` passed. |

The [golden fixtures](../../src/app/features/tasks/recurrence/recurrence-date.golden.ts) are executed by both the component-test runner and the [PostgreSQL comparison harness](../../scripts/test-recurrence-dates.py). SQL uses independent native date/interval calculations, not a port of the TypeScript ordinal algorithm. The harness also compares Node outputs with host `TZ` set to UTC, America/New_York and Asia/Tokyo. It creates and disposes only its own network-isolated container with no host ports; existing databases/volumes are untouched. It reuses the existing PostgreSQL fixture's lifecycle with application bootstrap explicitly disabled.

Reproduce with:

```powershell
pnpm exec ng test --watch=false --include=src/app/features/tasks/recurrence/recurrence-date.util.spec.ts
python scripts/test-recurrence-dates.py --node 'C:/Users/james/AppData/Local/Author Software/nvm/.nodejs/node.exe'
```

Regression coverage includes early/late completion, chained skips, leap centuries, month-end recovery, inclusive ends, frozen identities/boundaries, huge intervals/indices, bounded far-future lookup and invalid input. These tests do not establish persistence concurrency, ownership/RLS, UI behavior or hosted timezone compatibility. Browser/physical-device tests are not applicable to this unconnected pure module.

## Next integration boundary

Angular coordinators can later consume these functions for previews without changing existing one-off scheduling utilities. PostgreSQL must implement matching authoritative calendar calculations and rerun these shared cases before adding recurrence operations. Immutable rule versions and server-owned slot/lineage allocation must supply the identity inputs. Atomicity, idempotency, quotas, missed-slot reconciliation, historical outcomes and reschedule/restore semantics remain later phases. Production stays API-only; deferred Broadcast #75 is unrelated.
