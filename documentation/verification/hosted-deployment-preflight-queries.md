# Proposed hosted preflight — READ ONLY, NOT EXECUTED

Prepared as read-only planning, **not authorization to connect**. The recurrence appendix was reviewed against updated main `ec7a74d`, PR #145 review corrections, and the deployment procedure review. An independently authorized operator must verify project identity and read scope first. Do not open credential files, export keys/JWTs, query password columns, call application RPCs or perform test mutations as part of this preflight. Hold results privately; catalog/function definitions and account statistics can be sensitive.

Run one numbered block at a time, promptly closing a bounded read-only transaction:

**Submit the complete wrapper and its approved SELECT block together in the same database session/submission.** BEGIN, SET LOCAL, the queries and ROLLBACK must share that session for the read-only transaction and local timeouts to apply. Do not assume a SQL dashboard preserves a transaction across separately executed requests; if session continuity is not established, do not split the wrapper across submissions.

```sql
BEGIN READ ONLY;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '15s';
SET LOCAL search_path = 'pg_catalog';
-- Paste ONE approved SELECT block below.
ROLLBACK;
```

These statements have been reviewed against checked-in SQL. The recurrence catalog blocks were exercised read-only against the retained disposable local schema; **nothing was executed against hosted Supabase**. The local execution did not validate every earlier general-purpose hierarchy query. A timeout, missing object, denied privilege or incomplete RLS visibility is an unresolved result, never a clean bill of health. Capture errors without forcing access. The later catalog blocks assume PostgreSQL 17; stop for compatibility review if version/object checks disagree. Do not hold a long catalog/data snapshot open during deployment.

## 1. Version, identity, prerequisites and migration history

```sql
SELECT current_database(), current_user, session_user,
       current_setting('server_version') AS server_version,
       current_setting('server_version_num') AS server_version_num,
       current_setting('transaction_read_only') AS transaction_read_only,
       current_setting('statement_timeout') AS statement_timeout,
       current_setting('lock_timeout') AS lock_timeout,
       current_setting('search_path') AS search_path;
SELECT rolname, rolsuper, rolcreaterole, rolinherit, rolbypassrls
FROM pg_roles WHERE rolname IN (current_user, session_user);
SELECT object_name, to_regclass(object_name) AS relation
FROM (VALUES ('public.tasks'), ('public.projects'), ('auth.users'),
             ('realtime.messages'), ('supabase_migrations.schema_migrations')) v(object_name);
SELECT to_regprocedure('auth.uid()') AS auth_uid,
       to_regprocedure('public.delete_project(uuid)') AS delete_project,
       to_regprocedure('realtime.send(jsonb,text,text,boolean)') AS send,
       to_regprocedure('realtime.topic()') AS topic;
SELECT extname, extversion FROM pg_extension ORDER BY extname;
```

Only if the migration table exists:

```sql
SELECT column_name, data_type FROM information_schema.columns
WHERE table_schema='supabase_migrations' AND table_name='schema_migrations'
ORDER BY ordinal_position;
SELECT version FROM supabase_migrations.schema_migrations ORDER BY version;
```

If `statements` exists, the operator may privately inspect statements for disputed versions. A recorded version is not a file checksum, and SQL parser/line-ending differences make a raw-file digest incomparable to a statement-array digest. Compare runtime definitions/ownership as well. Missing ledger entries must not be “repaired” or baselined automatically.

## 2. Table shape, ownership, constraints, indexes and triggers

```sql
SELECT n.nspname, c.relname, c.relkind, pg_get_userbyid(c.relowner) AS owner,
       c.relrowsecurity, c.relforcerowsecurity, c.relreplident, c.relacl
FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
WHERE (n.nspname='public' AND c.relname IN ('tasks','projects'))
   OR n.nspname IN ('realtime','project_hierarchy_private','task_notification_private')
ORDER BY 1,2;
SELECT table_name, column_name, data_type, udt_name, is_nullable, column_default
FROM information_schema.columns
WHERE table_schema='public' AND table_name IN ('tasks','projects')
ORDER BY table_name, ordinal_position;
SELECT conrelid::regclass AS relation, conname, contype, convalidated,
       pg_get_constraintdef(oid, true) AS definition
FROM pg_constraint WHERE conrelid IN ('public.tasks'::regclass,'public.projects'::regclass)
ORDER BY 1,2;
SELECT schemaname, tablename, indexname, indexdef FROM pg_indexes
WHERE schemaname='public' AND tablename IN ('tasks','projects') ORDER BY 2,3;
SELECT tgrelid::regclass AS relation, tgname, tgenabled, tgisinternal,
       pg_get_triggerdef(oid, true) AS definition
FROM pg_trigger WHERE tgrelid IN ('public.tasks'::regclass,'public.projects'::regclass)
ORDER BY 1,2;
```

Compare to all seven source migrations, not merely column names: same-owner FKs, validated constraints, unique keys, trigger enablement and any unexpected rules/policies/functions matter. A reviewed schema-only export/diff can supplement these results **only with separately authorized access and redaction**, not by reading local deployment credentials now.

## 3. Complete hierarchy/data preflight and sizing

Require full approved table visibility first; ordinary user-RLS results cannot attest to all accounts:

```sql
SELECT row_security_active('public.projects'::regclass) AS projects_rls_for_auditor,
       row_security_active('public.tasks'::regclass) AS tasks_rls_for_auditor;
SELECT count(*) AS projects FROM public.projects;
SELECT count(*) AS tasks FROM public.tasks;
SELECT min(n) AS min_tasks, max(n) AS max_tasks, avg(n) AS mean_tasks,
       count(*) AS accounts_with_tasks,
       count(*) FILTER (WHERE n>1000) AS accounts_over_1000,
       count(*) FILTER (WHERE n>5000) AS accounts_over_5000
FROM (SELECT user_id, count(*) AS n FROM public.tasks GROUP BY user_id) s;
SELECT pg_total_relation_size('public.projects') AS project_bytes,
       pg_total_relation_size('public.tasks') AS task_bytes;
SELECT count(*) AS invalid_project_parent_edges
FROM public.projects p LEFT JOIN public.projects parent ON parent.id=p.parent_project_id
WHERE p.parent_project_id IS NOT NULL
  AND (parent.id IS NULL OR parent.user_id IS DISTINCT FROM p.user_id);
SELECT count(*) AS invalid_task_project_edges
FROM public.tasks t LEFT JOIN public.projects p ON p.id=t.project_id
WHERE t.project_id IS NOT NULL AND (p.id IS NULL OR p.user_id IS DISTINCT FROM t.user_id);
-- Only with separately approved auth-ID visibility; no emails/passwords selected.
SELECT 'projects' AS relation, count(*) AS orphan_owners
FROM public.projects p LEFT JOIN auth.users u ON u.id=p.user_id WHERE u.id IS NULL
UNION ALL
SELECT 'tasks', count(*) FROM public.tasks t
LEFT JOIN auth.users u ON u.id=t.user_id WHERE u.id IS NULL;
```

All-row traversal below includes rootless cycles and paths entering cycles. **Read-only does not mean load-free:** recursive inspection can consume substantial CPU, memory and I/O, especially for large/deep graphs. Schedule it within an approved low-load window after reviewing sizing; keep the wrapper's bounded timeout. It has no artificial depth cutoff that could hide long cycles. A timeout or otherwise incomplete inspection is inconclusive: stop and review an isolated-copy strategy rather than reporting zero cycles or raising production timeouts casually.

```sql
WITH RECURSIVE ancestry AS (
  SELECT p.id AS start_id, p.user_id, p.id, p.parent_project_id,
         ARRAY[p.id] AS path, false AS repeated
  FROM public.projects p
  UNION ALL
  SELECT a.start_id, a.user_id, p.id, p.parent_project_id,
         array_append(a.path,p.id), p.id=ANY(a.path)
  FROM ancestry a JOIN public.projects p
    ON p.id=a.parent_project_id AND p.user_id=a.user_id
  WHERE NOT a.repeated
)
SELECT count(DISTINCT start_id) AS starts_reaching_a_cycle
FROM ancestry WHERE repeated;
```

Any invalid edge/cycle blocks installation and requires a separately approved repair; this plan does not repair data. Counts/aggregates avoid task content and user emails. They do not measure serialized API response size or concurrent active devices; those need approved canary/usage evidence later.

## 4. Effective grants, column grants, defaults, roles and RLS

PostgreSQL 17-specific privilege list includes MAINTAIN. Metadata alone must be interpreted with inheritance, PUBLIC grants, owner powers and enabled API paths.

```sql
WITH objects AS (
 SELECT c.oid, n.nspname||'.'||c.relname AS relation
 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
 WHERE c.relkind IN ('r','p','v','m') AND (
   (n.nspname='public' AND c.relname IN ('tasks','projects')) OR
   n.nspname IN ('realtime','project_hierarchy_private','task_notification_private'))
), roles AS (SELECT rolname FROM pg_roles WHERE rolname IN ('anon','authenticated','service_role'))
SELECT roles.rolname, o.relation, p.privilege,
       has_table_privilege(roles.rolname,o.oid,p.privilege) AS effective_table_privilege
FROM objects o CROSS JOIN roles CROSS JOIN
  (VALUES ('SELECT'),('INSERT'),('UPDATE'),('DELETE'),('TRUNCATE'),('REFERENCES'),('TRIGGER'),('MAINTAIN')) p(privilege)
ORDER BY 1,2,3;
SELECT n.nspname, c.relname, a.attname, a.attacl
FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid
JOIN pg_namespace n ON n.oid=c.relnamespace
WHERE a.attnum>0 AND NOT a.attisdropped AND a.attacl IS NOT NULL
 AND (n.nspname IN ('realtime','project_hierarchy_private','task_notification_private')
      OR (n.nspname='public' AND c.relname IN ('tasks','projects')))
ORDER BY 1,2,3;
SELECT pg_get_userbyid(d.defaclrole) AS creator, coalesce(n.nspname,'<global>') AS scope,
       d.defaclobjtype, d.defaclacl
FROM pg_default_acl d LEFT JOIN pg_namespace n ON n.oid=d.defaclnamespace
ORDER BY 1,2,3;
SELECT nspname, pg_get_userbyid(nspowner) AS owner, nspacl
FROM pg_namespace WHERE nspname IN ('public','auth','realtime','graphql_public',
 'project_hierarchy_private','task_notification_private');
SELECT rolname, rolcanlogin, rolsuper, rolinherit, rolcreaterole, rolcreatedb,
       rolreplication, rolbypassrls FROM pg_roles ORDER BY rolname;
SELECT pg_get_userbyid(roleid) AS granted_role, pg_get_userbyid(member) AS member,
       pg_get_userbyid(grantor) AS grantor, admin_option, inherit_option, set_option
FROM pg_auth_members ORDER BY 1,2;
SELECT schemaname, tablename, policyname, permissive, roles, cmd, qual, with_check
FROM pg_policies WHERE schemaname IN ('public','realtime','project_hierarchy_private','task_notification_private')
ORDER BY 1,2,3;
SELECT schemaname, sequencename, sequenceowner FROM pg_sequences WHERE schemaname='public';
SELECT r.rolname, c.oid::regclass AS sequence, c.relacl,
 has_sequence_privilege(r.oid,c.oid,'USAGE') AS usage,
 has_sequence_privilege(r.oid,c.oid,'SELECT') AS select_right,
 has_sequence_privilege(r.oid,c.oid,'UPDATE') AS update_right
FROM pg_roles r CROSS JOIN pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
WHERE r.rolname IN ('anon','authenticated','service_role')
 AND c.relkind='S' AND n.nspname='public';
SELECT r.rolname, n.nspname,
 has_schema_privilege(r.oid,n.oid,'USAGE') AS usage,
 has_schema_privilege(r.oid,n.oid,'CREATE') AS create_right
FROM pg_roles r CROSS JOIN pg_namespace n
WHERE r.rolname IN ('anon','authenticated','service_role')
 AND n.nspname IN ('public','realtime','project_hierarchy_private','task_notification_private');
```

For column-effective rights not captured by a table grant, run the same objects/roles CTE with `has_any_column_privilege(roles.rolname,o.oid,'SELECT,INSERT,UPDATE,REFERENCES')`; inspect exact column ACL entries/grantors and role memberships privately if true. Inspect grant options too, e.g. `aclexplode(relacl)`/`aclexplode(attacl)`; `is_grantable=true` and dependent onward grants matter to REVOKE RESTRICT. No public sequence is expected from the checked-in UUID-key schema; unexpected sequences/creators require review. Do not treat service_role as row-isolated merely because table privileges were narrowed.

Only when helper roles exist, an effective capability matrix (PG17) supplements direct membership rows:

```sql
SELECT a.rolname AS subject, h.rolname AS helper,
 pg_has_role(a.oid,h.oid,'MEMBER') AS member,
 pg_has_role(a.oid,h.oid,'SET') AS can_set,
 pg_has_role(a.oid,h.oid,'USAGE') AS inherits
FROM pg_roles a CROSS JOIN pg_roles h
WHERE a.rolname IN ('anon','authenticated','service_role','postgres')
 AND h.rolname IN ('project_hierarchy_checker','task_notification_sender');
```

Before first install, helper object/role name collisions are blockers, not objects to adopt/drop. After an already-recorded install, compare expected runtime state. Trusted migration-role ADMIN-only creator membership is distinct from residual SET/inherited authority; API roles must have neither membership nor effective helper capability.

## 5. Function signatures, security and intended entry points

```sql
SELECT n.nspname, p.oid::regprocedure AS signature, pg_get_userbyid(p.proowner) AS owner,
 p.prosecdef, p.provolatile, p.proconfig, p.proacl
FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
WHERE n.nspname IN ('public','realtime','project_hierarchy_private','task_notification_private')
 OR (n.nspname='auth' AND p.proname='uid') ORDER BY 1,2;
SELECT r.rolname, p.oid::regprocedure AS signature,
 has_function_privilege(r.oid,p.oid,'EXECUTE') AS effective_execute
FROM pg_roles r CROSS JOIN pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
WHERE r.rolname IN ('anon','authenticated','service_role')
 AND n.nspname IN ('public','realtime','project_hierarchy_private','task_notification_private')
ORDER BY 1,2;
SELECT p.oid::regprocedure AS signature, pg_get_functiondef(p.oid) AS definition
FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
WHERE (n.nspname='public' AND p.proname IN ('delete_project','set_updated_at'))
 OR (n.nspname='realtime' AND p.proname IN ('send','topic','broadcast_changes'))
 OR n.nspname IN ('project_hierarchy_private','task_notification_private');
```

Keep definitions private and redact any unexpected embedded secrets. Review unknown exposed SECURITY DEFINER functions/SQL wrappers, rather than invoking them. Confirm auth.uid dependency, delete_project ownership check/search_path/child-promotion/task-Inbox semantics, helper owner/limited rights, and native send/topic signatures and bodies. PUBLIC execution of invoker send is not itself permission to publish: the INSERT RLS boundary must also hold.

## 6. Publications, replica identity, partitions and exposure

```sql
SELECT pubname, pg_get_userbyid(pubowner) AS owner, puballtables,
       pubinsert, pubupdate, pubdelete, pubtruncate FROM pg_publication ORDER BY pubname;
SELECT pubname, schemaname, tablename FROM pg_publication_tables ORDER BY 1,2,3;
SELECT relname, relreplident FROM pg_class
WHERE oid IN ('public.tasks'::regclass,'public.projects'::regclass);
-- Only if block 1 confirmed realtime.messages exists:
SELECT t.relid::regclass AS relation, t.parentrelid::regclass AS parent,
       t.level, t.isleaf, c.relrowsecurity, c.relforcerowsecurity, c.relacl,
       pg_get_expr(c.relpartbound,c.oid) AS partition_bound
FROM pg_partition_tree('realtime.messages'::regclass) t JOIN pg_class c ON c.oid=t.relid
ORDER BY t.level,t.relid;
-- Filter settings: never dump complete role settings or JWT/credential GUCs.
SELECT d.setdatabase, d.setrole, setting
FROM pg_db_role_setting d CROSS JOIN LATERAL unnest(d.setconfig) c(setting)
WHERE split_part(setting,'=',1) IN ('pgrst.db_schemas','pgrst.db_extra_search_path','pgrst.db_max_rows');
```

Block 4 must cover **direct child-partition** privileges, not only messages parent RLS. Future partition creation/grants and retention are separate platform checks. Existing raw tasks membership in **any** publication (including ALL TABLES) blocks #75 as written. Catalog evidence does not authorize removal or prove old subscribers stopped; identify consumers and approve cutover separately. Do not run the historical publication/FULL proposal.

## 7. Contention observation (no cancellation or locking)

```sql
SELECT pid, usename, state, wait_event_type, wait_event, xact_start,
       pg_blocking_pids(pid) AS blockers
FROM pg_stat_activity
WHERE datname=current_database() AND pid<>pg_backend_pid();
```

No query text, bind parameters, connection passwords or tokens are requested. Restricted visibility is a limitation to record, not a reason to escalate without approval. Do not cancel backends or take migration locks during preflight.

## Dashboard/support evidence — cannot be inferred from SQL above

Obtain redacted read-only evidence, without revealing/copying API keys or connection strings:

- Correct project/organization, current plan, spend-cap state, actual Realtime project limits, peak connections, events/sec and message/rate-limit logs; monthly message/egress/compute usage and other projects sharing quotas.
- Effective Data API exposed schemas/max rows/search path, grant automation/default platform permissions, GraphQL enablement and callable wrappers. Empty DB-setting rows do not prove external gateway configuration is safe.
- Managed Realtime/GoTrue/PostgREST versions and native authorization-probe behavior, from supported platform version/log/support evidence. PostgreSQL extension versions are not those service versions.
- Current partitions/retention/creation health, backups/PITR availability, latest successful restore point, restore procedure and external Storage/configuration coverage.
- Actual Pages release/bundle hashes, active/cached client versions, signup/invitation policy relevant to cost exposure and beta device inventory.

Read-only inspection cannot prove allowed/denied writes, transactional rollback, trigger firing or live notification delivery. Those require separately approved fixture-based validation after installation (or an appropriately isolated target-matching rehearsal), not SQL role impersonation or destructive production probes in this assignment.

## Recurring-task activation preflight (READ ONLY, PREPARATION ONLY)

Use the same transaction wrapper above. These blocks are catalog/data inspection only. Compare the returned installed migration versions with the current exact 23-file recurrence manifest in the [production deployment runbook](../operations/recurring-tasks-production-deployment.md); the private Broadcast migration `20261109060000_add_private_task_broadcast.sql` must remain absent. SQL migration history does not prove file hashes, so compare the reviewed local manifest hashes separately. Stop on any missing/extra predecessor, duplicate object, unexpected owner, grant, membership, policy, timeout or extension. Do not repair the ledger or adopt existing objects.

Before recurrence installation, absence of the recurrence schema, relations, functions and executor roles is expected; do not run post-install queries using relation casts. After all ordered recurrence migration versions are present, run this guarded existence inventory. Any recurrence object missing after the full manifest is installed blocks rollout. A partial ledger or object set is an error; never repair it through this preflight.

```sql
WITH expected(kind, object_name) AS (VALUES
 ('schema','recurrence_private'),
 ('table','public.recurring_series'),
 ('table','public.recurring_rule_versions'),
 ('table','recurrence_private.action_receipts'),
 ('table','recurrence_private.generation_progress'),
 ('table','recurrence_private.reconciliation_turns'),
 ('table','recurrence_private.reconciliation_budgets'),
 ('table','recurrence_private.conversion_controls'),
 ('function','public.read_recurring_task_working_set(date,date,uuid,integer)'),
 ('function','public.convert_task_to_recurring(uuid,uuid,timestamptz,jsonb)'),
 ('function','public.ensure_recurring_occurrence(uuid,uuid,bigint,uuid,bigint)'),
 ('function','recurrence_private.run_reconciliation_batch(integer,integer)')
)
SELECT kind, object_name,
       CASE kind
         WHEN 'schema' THEN to_regnamespace(object_name) IS NOT NULL
         WHEN 'table' THEN to_regclass(object_name) IS NOT NULL
         WHEN 'function' THEN to_regprocedure(object_name) IS NOT NULL
       END AS installed
FROM expected ORDER BY kind, object_name;
```

### Version and exact migration ledger

```sql
SELECT current_database(), current_user, session_user,
       current_setting('server_version') AS server_version,
       current_setting('server_version_num') AS server_version_num;
SELECT version FROM supabase_migrations.schema_migrations ORDER BY version;
```

The current recurrence chain depends on the task baseline, task date/ordering, hierarchy/privilege/publication predecessor changes, completion timestamps, and 14 ordered recurrence migrations, ending with the conversion emergency-stop migration. The historical 21-file/13-recurrence list in the integrated acceptance report predates this additive change. The approved manifest is exact and ordered; `supabase db push` is not an acceptable substitute.

### Recurrence function owners, settings and executable rights

```sql
WITH expected(signature, authenticated_allowlisted_after_grants) AS (VALUES
 ('public.read_recurring_task_working_set(date,date,uuid,integer)',true),
 ('public.convert_task_to_recurring(uuid,uuid,timestamptz,jsonb)',true),
 ('public.complete_recurring_occurrence(uuid,uuid,bigint,bigint)',true),
 ('public.skip_recurring_occurrence(uuid,uuid,bigint,bigint)',true),
 ('public.restore_recurring_occurrence(uuid,uuid,bigint,bigint)',true),
 ('public.reschedule_recurring_occurrence(uuid,uuid,bigint,bigint,text,date,boolean)',true),
 ('public.pause_recurring_series(uuid,uuid,bigint)',true),
 ('public.end_recurring_series(uuid,uuid,bigint)',true),
 ('public.revise_recurring_rule(uuid,uuid,bigint,date,jsonb)',true),
 ('public.resume_recurring_series(uuid,uuid,bigint,date,jsonb)',true),
 ('public.revise_completion_recurring_rule(uuid,uuid,bigint,jsonb)',true),
 ('public.resume_completion_recurring_series(uuid,uuid,bigint,uuid,date,jsonb)',true),
 ('public.ensure_recurring_occurrence(uuid,uuid,bigint,uuid,bigint)',true),
 ('public.catch_up_recurring_tasks(integer,integer)',false),
 ('recurrence_private.run_reconciliation_batch(integer,integer)',false)
), resolved AS (
 SELECT signature, authenticated_allowlisted_after_grants, to_regprocedure(signature) AS procedure
 FROM expected
)
SELECT expected.signature, p.oid::regprocedure AS installed_signature,
       pg_get_userbyid(p.proowner) AS owner, p.prosecdef, p.proconfig, p.proacl,
       expected.authenticated_allowlisted_after_grants
FROM resolved expected LEFT JOIN pg_proc p ON p.oid=expected.procedure::oid
ORDER BY expected.signature;
```

#### Phase A — immediately after recurrence migrations, before grants or worker installation

Run only this phase-specific query at this stage. Every listed API role/function pair is expected to return `can_execute = false`; a missing function returns NULL and is also a blocker.

```sql
-- Phase A: immediately after all 15 recurrence migrations, before any API grants.
-- Every API role must be unable to execute every listed function.
WITH expected(signature) AS (VALUES
 ('public.read_recurring_task_working_set(date,date,uuid,integer)'),
 ('public.convert_task_to_recurring(uuid,uuid,timestamptz,jsonb)'),
 ('public.complete_recurring_occurrence(uuid,uuid,bigint,bigint)'),
 ('public.skip_recurring_occurrence(uuid,uuid,bigint,bigint)'),
 ('public.restore_recurring_occurrence(uuid,uuid,bigint,bigint)'),
 ('public.reschedule_recurring_occurrence(uuid,uuid,bigint,bigint,text,date,boolean)'),
 ('public.pause_recurring_series(uuid,uuid,bigint)'),
 ('public.end_recurring_series(uuid,uuid,bigint)'),
 ('public.revise_recurring_rule(uuid,uuid,bigint,date,jsonb)'),
 ('public.resume_recurring_series(uuid,uuid,bigint,date,jsonb)'),
 ('public.revise_completion_recurring_rule(uuid,uuid,bigint,jsonb)'),
 ('public.resume_completion_recurring_series(uuid,uuid,bigint,uuid,date,jsonb)'),
 ('public.ensure_recurring_occurrence(uuid,uuid,bigint,uuid,bigint)'),
 ('public.catch_up_recurring_tasks(integer,integer)'),
 ('recurrence_private.run_reconciliation_batch(integer,integer)')
), resolved AS (
 SELECT signature, to_regprocedure(signature) AS procedure
 FROM expected
), api_roles AS (
 SELECT oid,rolname FROM pg_roles WHERE rolname IN ('anon','authenticated','service_role')
)
SELECT api_roles.rolname AS api_role, expected.signature,
       p.oid::regprocedure AS installed_function,
       CASE WHEN p.oid IS NULL THEN NULL ELSE has_function_privilege(api_roles.oid,p.oid,'EXECUTE') END AS can_execute,
       false AS expected_immediately_after_migrations
FROM api_roles CROSS JOIN resolved expected
LEFT JOIN pg_proc p ON p.oid=expected.procedure::oid
ORDER BY 1,2;
```

At Phase A, all 13 public recurrence API wrappers, `public.catch_up_recurring_tasks`, and the private worker function are closed to `authenticated`, `anon`, and `service_role`. The private conversion-control table is not among the callable RPCs and must be unreadable/unwritable to all API roles. Its empty state keeps conversions denied by the server trigger. Recurrence stays disabled and no Cron schedule or scheduler role is installed.

Also verify that the server conversion stop is fail-closed immediately after migration. Expected: one enabled trigger, zero control rows, no API table privileges, and a non-definer trigger function owned by `postgres`.

```sql
SELECT
    (SELECT count(*) = 0 FROM recurrence_private.conversion_controls) AS conversions_stopped,
    (SELECT t.tgenabled = 'O'
     FROM pg_trigger t
     WHERE t.tgrelid = 'public.recurring_series'::regclass
       AND t.tgname = 'recurring_series_conversion_control'
       AND NOT t.tgisinternal) AS control_trigger_enabled,
    (SELECT pg_get_userbyid(p.proowner) = 'postgres' AND NOT p.prosecdef
     FROM pg_proc p
     WHERE p.oid = 'recurrence_private.guard_recurring_series_creation()'::regprocedure) AS trigger_is_invoker,
    NOT has_table_privilege('anon','recurrence_private.conversion_controls','SELECT')
      AND NOT has_table_privilege('authenticated','recurrence_private.conversion_controls','SELECT')
      AND NOT has_table_privilege('service_role','recurrence_private.conversion_controls','SELECT')
      AND NOT has_table_privilege('authenticated','recurrence_private.conversion_controls','INSERT')
      AND NOT has_table_privilege('authenticated','recurrence_private.conversion_controls','UPDATE')
      AND NOT has_table_privilege('authenticated','recurrence_private.conversion_controls','DELETE') AS api_roles_cannot_control_it;
```

After separate grant and activation review, the conversion control still remains empty until the owner explicitly enables conversion. The same query should then show the trigger and ACL checks intact; only `conversions_stopped` changes to false after the singleton row is inserted. Do not include the control table in the 13-function authenticated allowlist.

#### Phase B — after separately authorized API grants, before client activation

Run this phase-specific query only after the reviewed grant change. The 13 allowlisted functions are expected true only for `authenticated`; every `anon` and `service_role` row, plus the two non-allowlisted functions, is expected false.

```sql
-- Phase B: run only after the separately authorized authenticated grants.
-- Only the 13 true entries may be executable by authenticated; anon and service_role stay denied.
WITH expected(signature, authenticated_allowlisted_after_grants) AS (VALUES
 ('public.read_recurring_task_working_set(date,date,uuid,integer)',true),
 ('public.convert_task_to_recurring(uuid,uuid,timestamptz,jsonb)',true),
 ('public.complete_recurring_occurrence(uuid,uuid,bigint,bigint)',true),
 ('public.skip_recurring_occurrence(uuid,uuid,bigint,bigint)',true),
 ('public.restore_recurring_occurrence(uuid,uuid,bigint,bigint)',true),
 ('public.reschedule_recurring_occurrence(uuid,uuid,bigint,bigint,text,date,boolean)',true),
 ('public.pause_recurring_series(uuid,uuid,bigint)',true),
 ('public.end_recurring_series(uuid,uuid,bigint)',true),
 ('public.revise_recurring_rule(uuid,uuid,bigint,date,jsonb)',true),
 ('public.resume_recurring_series(uuid,uuid,bigint,date,jsonb)',true),
 ('public.revise_completion_recurring_rule(uuid,uuid,bigint,jsonb)',true),
 ('public.resume_completion_recurring_series(uuid,uuid,bigint,uuid,date,jsonb)',true),
 ('public.ensure_recurring_occurrence(uuid,uuid,bigint,uuid,bigint)',true),
 ('public.catch_up_recurring_tasks(integer,integer)',false),
 ('recurrence_private.run_reconciliation_batch(integer,integer)',false)
), resolved AS (
 SELECT signature, authenticated_allowlisted_after_grants, to_regprocedure(signature) AS procedure
 FROM expected
), api_roles AS (
 SELECT oid,rolname FROM pg_roles WHERE rolname IN ('anon','authenticated','service_role')
)
SELECT api_roles.rolname AS api_role, expected.signature,
       p.oid::regprocedure AS installed_function,
       CASE WHEN p.oid IS NULL THEN NULL ELSE has_function_privilege(api_roles.oid,p.oid,'EXECUTE') END AS can_execute,
       CASE WHEN api_roles.rolname='authenticated' THEN expected.authenticated_allowlisted_after_grants ELSE false END
           AS expected_after_authorized_grants
FROM api_roles CROSS JOIN resolved expected
LEFT JOIN pg_proc p ON p.oid=expected.procedure::oid
ORDER BY 1,2;
```

At Phase B, only the 13 allowlisted wrappers may be executable by `authenticated`. `public.catch_up_recurring_tasks(integer,integer)` and `recurrence_private.run_reconciliation_batch(integer,integer)` remain closed to API roles. Worker access is handled only by the separately authorized least-privilege scheduler roles.

#### Executor membership and scheduler identity

Check the executor roles at both phases. The scheduler roles should be absent before worker installation; if installed later, compare them and their memberships with the approved least-privilege pattern.

```sql
SELECT rolname, rolcanlogin, rolsuper, rolinherit, rolcreaterole, rolbypassrls
FROM pg_roles WHERE rolname IN (
 'recurrence_converter','recurrence_outcome_executor','recurrence_rule_editor',
 'recurrence_completion_resumer','recurrence_materializer','recurrence_reconciler',
 'recurrence_cron_scheduler','recurrence_cron_runner'
) ORDER BY rolname;
SELECT granted.rolname AS granted_role, member.rolname AS member,
       m.admin_option, m.set_option, m.inherit_option
FROM pg_auth_members m
JOIN pg_roles granted ON granted.oid=m.roleid
JOIN pg_roles member ON member.oid=m.member
WHERE granted.rolname LIKE 'recurrence_%'
   OR member.rolname IN ('anon','authenticated','service_role','postgres')
ORDER BY 1,2;
WITH api AS (SELECT oid,rolname FROM pg_roles WHERE rolname IN ('anon','authenticated','service_role')),
expected_helpers(rolname) AS (VALUES
 ('recurrence_converter'),('recurrence_outcome_executor'),('recurrence_rule_editor'),
 ('recurrence_completion_resumer'),('recurrence_materializer'),('recurrence_reconciler'),
 ('recurrence_cron_runner'))
SELECT api.rolname AS api_role, expected_helpers.rolname AS helper_role,
       CASE WHEN helper.oid IS NULL THEN NULL ELSE pg_has_role(api.oid,helper.oid,'MEMBER') END AS is_member,
       CASE WHEN helper.oid IS NULL THEN NULL ELSE pg_has_role(api.oid,helper.oid,'USAGE') END AS inherits_privileges,
       CASE WHEN helper.oid IS NULL THEN NULL ELSE pg_has_role(api.oid,helper.oid,'SET') END AS can_set_role
FROM api CROSS JOIN expected_helpers
LEFT JOIN pg_roles helper ON helper.rolname=expected_helpers.rolname
ORDER BY 1,2;
```

For both phases, all function owners/settings must match reviewed migration source; executor roles must be NOLOGIN/NOBYPASSRLS and not members of API roles. The read RPC is SECURITY INVOKER and depends on existing owner-scoped table RLS/SELECT. Lifecycle RPCs retain operation-specific executor owners and authenticated-user identity checks. Compare each actual owner/search_path/row_security/timeout/proacl to migration source. Direct task-table grants and column ACLs must not allow API clients to bypass lifecycle guards.

If a separately reviewed scheduler is installed, keep `recurrence_cron_runner` NOLOGIN/NOBYPASSRLS with only `USAGE` on `recurrence_private` and `EXECUTE` on `run_reconciliation_batch(integer,integer)`. pg_cron requires its job identity to be LOGIN-capable in both background-worker and connection execution modes; this was observed in isolated pg_cron 1.6.4 checks. A distinct `recurrence_cron_scheduler` may therefore be LOGIN, but must be non-superuser, NOINHERIT, NOBYPASSRLS, have no direct task or worker-function privilege, and receive only `SET` membership in the runner role plus the reviewed ability to schedule/unschedule its own job. The connection-based local role pattern is now verified; still confirm the actual extension and authentication behavior on the target version before activation. Do not assume these roles are deployed or grant a scheduler identity to API roles.

### Recurrence RLS and table capabilities

Run this block only after the complete, approved recurrence manifest gate above reports the recurrence tables present. The `to_regclass` lookup keeps a missing table from aborting a read-only pre-install preflight; a missing relation at this stage is a blocker, not a reason to skip review.

```sql
WITH expected(name) AS (VALUES
 ('public.tasks'),('public.recurring_series'),('public.recurring_rule_versions')
), resolved AS (
 SELECT name, to_regclass(name) AS relation FROM expected
)
SELECT resolved.name, c.oid::regclass AS relation, pg_get_userbyid(c.relowner) AS owner,
       c.relrowsecurity, c.relforcerowsecurity, c.relacl
FROM resolved LEFT JOIN pg_class c ON c.oid=resolved.relation
ORDER BY resolved.name;
SELECT schemaname, tablename, policyname, permissive, roles, cmd, qual, with_check
FROM pg_policies
WHERE schemaname IN ('public','recurrence_private')
  AND tablename IN ('tasks','recurring_series','recurring_rule_versions',
                    'action_receipts','generation_progress','reconciliation_turns',
                    'reconciliation_budgets')
ORDER BY 1,2,3;
WITH expected(name) AS (VALUES
 ('public.tasks'),('public.recurring_series'),('public.recurring_rule_versions')
), resolved AS (
 SELECT name, to_regclass(name) AS relation FROM expected
), api AS (
 SELECT oid,rolname FROM pg_roles WHERE rolname IN ('anon','authenticated','service_role')
)
SELECT api.rolname, resolved.name, c.oid::regclass AS relation,
       has_table_privilege(api.oid,c.oid,'SELECT') AS can_select,
       has_table_privilege(api.oid,c.oid,'INSERT') AS can_insert,
       has_table_privilege(api.oid,c.oid,'UPDATE') AS can_update,
       has_table_privilege(api.oid,c.oid,'DELETE') AS can_delete
FROM api CROSS JOIN resolved LEFT JOIN pg_class c ON c.oid=resolved.relation
WHERE c.oid IS NOT NULL ORDER BY 1,2;

WITH expected(relation_name,column_name) AS (VALUES
 ('public.tasks','recurring_series_id'),('public.tasks','recurrence_rule_id'),
 ('public.tasks','recurrence_index'),('public.tasks','original_scheduled_date'),
 ('public.tasks','original_available_at'),('public.tasks','original_expires_on'),
 ('public.tasks','original_expires_at'),('public.tasks','recurrence_outcome'),
 ('public.tasks','recurrence_advanced_at'),('public.tasks','recurrence_calendar_anchor_date'),
 ('public.tasks','recurrence_revision'),('public.recurring_series','current_rule_id'),
 ('public.recurring_series','generation_revision'),('public.recurring_series','state'),
 ('public.recurring_rule_versions','version_no'),('public.recurring_rule_versions','rule_parameters')
), resolved AS (
 SELECT expected.*, to_regclass(relation_name) AS relation
 FROM expected
), api AS (
 SELECT oid,rolname FROM pg_roles WHERE rolname IN ('anon','authenticated','service_role')
)
SELECT api.rolname AS api_role, resolved.relation_name, resolved.column_name,
       has_column_privilege(api.oid,relation.oid,attribute.attnum,'SELECT') AS can_select,
       has_column_privilege(api.oid,relation.oid,attribute.attnum,'INSERT') AS can_insert,
       has_column_privilege(api.oid,relation.oid,attribute.attnum,'UPDATE') AS can_update,
       has_column_privilege(api.oid,relation.oid,attribute.attnum,'REFERENCES') AS can_reference
FROM api CROSS JOIN resolved
JOIN pg_class relation ON relation.oid=resolved.relation
JOIN pg_attribute attribute ON attribute.attrelid=relation.oid
    AND attribute.attname=resolved.column_name AND attribute.attnum>0 AND NOT attribute.attisdropped
ORDER BY 1,2,3;
```

Expected task-owner access is row-limited by RLS. The baseline grants table-level task UPDATE to application roles, so `has_column_privilege(...,'UPDATE')` can legitimately return true for recurrence columns. Treat this as an effective SQL capability, not proof that a protected update succeeds: the recurrence guard triggers must reject lifecycle/provenance changes unless performed by the owning operation executor. Private receipts, worker progress and budgets remain inaccessible to API roles. Evaluate effective privileges through inherited/public grants, role SET membership and column ACLs, then separately prove direct-write rejection with disposable fixtures after authorization; do not issue write probes in this read-only preflight.

### Scheduler and worker authority

```sql
SELECT name, default_version, installed_version
FROM pg_available_extensions WHERE name IN ('pg_cron','pg_net');
SELECT extname, extversion FROM pg_extension WHERE extname IN ('pg_cron','pg_net');
SELECT current_setting('shared_preload_libraries') AS shared_preload_libraries,
       current_setting('cron.database_name',true) AS cron_database_name,
       current_setting('cron.host',true) AS cron_host,
       current_setting('cron.use_background_workers',true) AS cron_background_workers;
```

When visible to the read-only preflight role, inspect only the localhost authentication rules. Do not expose unrelated host rules or configuration values in the sanitized report:

```sql
SELECT rule_number, type, database, user_name, address, auth_method, error
FROM pg_hba_file_rules
WHERE type = 'local' OR address::text IN ('127.0.0.1','::1')
ORDER BY rule_number;
```

For the owner-reported connection mode (`cron.host=localhost`, background workers off), establish whether the intended dedicated scheduler identity can authenticate through an explicitly narrow localhost rule or a platform-supported private password-file mechanism. Do not assume the hosted PostgreSQL OS home directory or `.pgpass` is owner-writable. Do not enable broad `trust`, place a password in `cron.job`, or use a project-owner/superuser password. If the effective method or supported credential provisioning cannot be established read-only, stop before installing a job and resolve it with the platform owner/support.

Only if `to_regclass('cron.job')` is non-NULL, inspect the job catalog. Run history is a separate optional object: execute its query only if `to_regclass('cron.job_run_details')` is non-NULL. Do not select job `command` or run `return_message`: existing jobs can contain credentials or sensitive text.

```sql
SELECT jobid, username, jobname, schedule, active FROM cron.job ORDER BY jobid;
SELECT jobid, status, start_time, end_time
FROM cron.job_run_details ORDER BY start_time DESC LIMIT 100;
```

No HTTP job, service-role key, anonymous key or caller-supplied JWT is appropriate for recurrence reconciliation. The previous local scheduled-call experiment used the retained owner-test stack; it is not accepted as isolated worker evidence because its reconciliation entry point had global eligible-series scope. The earlier isolated test used background workers and is historical only. The [connection-based acceptance](recurring-tasks-connection-cron-acceptance.md) now verifies PostgreSQL 17.11/pg_cron 1.6.4 with `cron.host=localhost`, background workers off, SCRAM and an ephemeral `.pgpass` in a no-network/no-port container. Production creation of the LOGIN-capable scheduler identity, NOLOGIN worker role, membership/job, credential route, cadence and external lock/statement limits remain separate reviewed activation changes; they are not installed by the migration manifest. Require one transaction per bounded worker call, monitor failed/delayed jobs and backlog, and verify interruption/retry behavior before activation. An existing job is not evidence it belongs to this feature; identify owner, command, schedule and consumers before any change.

### Non-SQL preflight evidence

Catalog queries cannot prove a recoverable backup. Before DDL/grants, the project owner must verify the correct project/organization, backup/PITR status and latest restore point, and a successful restore rehearsal to a separate project. Record external Storage, Auth configuration and secrets coverage. Do not restore over production as a test.

Confirm current Pages artifact/bundle, API-only versus Broadcast setting, feature flags/default-off behavior, Auth/RLS compatibility, registered clients, open tabs and service-worker/cache versions from approved dashboard/release evidence. Roll API-only synchronization to a canary before enabling recurrence; older task-only clients must keep working without raw task change feeds. No read-only SQL can establish external browser cache state, gateway schema exposure, API response compression, or effective proxy timeout.
