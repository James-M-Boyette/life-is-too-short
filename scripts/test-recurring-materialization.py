"""Exact-slot materialization acceptance in disposable PostgreSQL only."""
import argparse
import concurrent.futures
import importlib.util
import json
import pathlib
import uuid

sys_path = pathlib.Path(__file__).resolve().parents[1]
import sys
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location('completion_resume', sys_path / 'scripts/test-recurring-completion-resume.py')
r = importlib.util.module_from_spec(spec)
spec.loader.exec_module(r)
b = r.e.b
A, B = r.A, r.B
MIGRATION = sys_path / 'supabase/migrations/20261208000000_add_exact_recurring_occurrence_materialization.sql'
RPC = 'public.ensure_recurring_occurrence(uuid,uuid,bigint,uuid,bigint)'
PRIVATE = 'recurrence_private.ensure_recurring_occurrence(uuid,uuid,bigint,uuid,bigint)'


def run(lab):
    r.install_final(lab)
    result = lab.raw('hierarchy', MIGRATION.read_text(encoding='utf-8'), check=False)
    assert result.returncode == 0, result.stdout
    for connection in lab.connections:
        if connection is not lab.admin:
            connection.close()
    admin = lab.connect()
    checks = []

    def passed(name):
        checks.append(name)
        print('PASS: ' + name, flush=True)

    def ident():
        return str(uuid.uuid4())

    def literal(value):
        return b.literal(value)

    def fixture(sql):
        if sql.lstrip().startswith(('INSERT', 'UPDATE', 'DELETE', 'BEGIN;')):
            sql = 'SET ROLE postgres; ' + sql
        result = lab.docker('exec', '-i', lab.container, 'psql', '-XqAt', '-v', 'ON_ERROR_STOP=1',
                            '-U', 'fixture_admin', '-d', 'hierarchy', input=sql, check=False)
        assert result.returncode == 0, result.stdout
        return result.stdout.strip()

    fixture(f"INSERT INTO auth.users VALUES ('{A}'),('{B}') ON CONFLICT DO NOTHING")
    user = lab.connect(role='authenticated', owner=A)
    second = lab.connect(role='authenticated', owner=A)
    other = lab.connect(role='authenticated', owner=B)
    anonymous = lab.connect(role='anon')
    for connection in (user, second, other, anonymous):
        connection.process.stdin.write('\\set VERBOSITY verbose\n')
        connection.process.stdin.flush()
    anonymous.execute("SET request.jwt.claim.sub=''")

    def error(sql, state='23514', connection=user):
        return b.s.h.expect_error(connection, sql, state)

    def row(table, key):
        return json.loads(admin.scalar(f"SELECT to_jsonb(t) FROM {table} t WHERE id='{key}'"))

    today = admin.scalar("SELECT (clock_timestamp() AT TIME ZONE 'UTC')::date::text")

    def series_fixture(anchor=None, until=None, owner=A, policy='keep', version=1, generation_from=None,
                       date_field='planned_date'):
        anchor = anchor or today
        sid, rid, root = ident(), ident(), ident()
        gen_from = generation_from or f"{anchor}T00:00:00Z"
        generation_until = 'NULL' if until is None else literal(until) + '::timestamptz'
        fixture(f"""BEGIN;
            INSERT INTO public.recurring_series(id,user_id,state,mode,template_title,template_description,current_rule_id,
                generation_revision,last_generated_rule_id,last_generated_index)
                VALUES('{sid}','{owner}','active','fixed','Exact slot template','**copied**','{rid}',4,'{rid}',0);
            INSERT INTO public.recurring_rule_versions(id,user_id,series_id,version_no,mode,frequency,interval,anchor_date,
                date_field,timezone,unfinished_policy,generation_from,generation_until)
                VALUES('{rid}','{owner}','{sid}',{version},'fixed','day',1,'{anchor}','{date_field}','UTC','{policy}',
                    '{gen_from}'::timestamptz,{generation_until});
            INSERT INTO public.tasks(id,user_id,title,description,planned_date,project_position,planned_position,
                recurring_series_id,recurrence_rule_id,recurrence_index,original_scheduled_date,original_available_at,
                original_expires_on,original_expires_at,recurrence_policy,keep_outstanding_override,recurrence_outcome,
                recurrence_revision,recurrence_calendar_anchor_date,status,is_done)
                VALUES('{root}','{owner}','Imported root','root','{anchor}',1024,1024,'{sid}','{rid}',0,'{anchor}',
                    recurrence_private.resolve_boundary('{anchor}','UTC'),NULL,NULL,'{policy}',false,'pending',1,'{anchor}','todo',false);
            COMMIT;""")
        return sid, rid, root

    def call(sid, rid, slot, request=None, revision=4, connection=user):
        sql = f"SELECT public.ensure_recurring_occurrence('{sid}','{rid}',{slot},'{request or ident()}',{revision})"
        try:
            return json.loads(connection.scalar(sql))
        except Exception as failure:
            print(f"ERROR: ensure call failed: {failure!r}; sql={sql}", flush=True)
            raise

    catalog = admin.scalar(f"SELECT jsonb_build_object('security_definer',prosecdef,'owner',proowner::regrole::text,'config',proconfig)::text FROM pg_proc WHERE oid='{RPC}'::regprocedure")
    assert json.loads(catalog) == {'security_definer': True, 'owner': 'recurrence_materializer',
        'config': ['search_path=""', 'row_security=on', 'TimeZone=UTC', 'lock_timeout=5s', 'statement_timeout=10s']}, catalog
    for role in ('PUBLIC', 'anon', 'authenticated', 'service_role'):
        if role == 'PUBLIC':
            assert admin.scalar(f"SELECT NOT has_function_privilege('public','{RPC}','EXECUTE') AND NOT has_function_privilege('public','{PRIVATE}','EXECUTE')") == 't'
        else:
            assert admin.scalar(f"SELECT NOT has_function_privilege('{role}','{RPC}','EXECUTE') AND NOT has_function_privilege('{role}','{PRIVATE}','EXECUTE')") == 't'
    assert admin.scalar("SELECT NOT rolsuper AND NOT rolcreatedb AND NOT rolcreaterole AND NOT rolreplication AND NOT rolbypassrls AND NOT rolcanlogin FROM pg_roles WHERE rolname='recurrence_materializer'") == 't'
    assert admin.scalar("SELECT NOT pg_has_role('authenticated','recurrence_materializer','SET') AND NOT has_table_privilege('recurrence_materializer','public.tasks','UPDATE') AND NOT has_column_privilege('recurrence_materializer','public.tasks','title','SELECT')") == 't'
    assert admin.scalar("SELECT has_column_privilege('recurrence_materializer','recurrence_private.reconciliation_turns','boundary_blocked_at','SELECT') AND NOT has_table_privilege('recurrence_materializer','recurrence_private.reconciliation_turns','UPDATE')") == 't'
    fixture(f"GRANT EXECUTE ON FUNCTION {RPC},public.catch_up_recurring_tasks(integer,integer),public.pause_recurring_series(uuid,uuid,bigint) TO authenticated")
    passed('dedicated non-login role, owner context, fixed search path, bounded timeout, narrow task grants and closed default RPC execution')

    sid, rid, root = series_fixture()
    before_series = row('public.recurring_series', sid)
    before_progress = admin.scalar(f"SELECT coalesce(jsonb_agg(to_jsonb(p)),'[]') FROM recurrence_private.generation_progress p WHERE series_id='{sid}'")
    request = ident()
    created = call(sid, rid, 1, request, before_series['generation_revision'])
    task = row('public.tasks', created['task_id'])
    assert created['resolution'] == 'created' and created['affected_task_ids'] == [task['id']]
    assert task['title'] == 'Exact slot template' and task['description'] == '**copied**'
    assert task['planned_date'] == admin.scalar(f"SELECT ('{today}'::date+1)::text") and task['due_date'] is None
    assert task['recurrence_index'] == 1 and task['original_scheduled_date'] == task['planned_date']
    assert task['original_expires_on'] is None and task['original_expires_at'] is None
    assert task['generated_from_task_id'] is None and task['recurrence_advanced_at'] is None
    assert task['recurrence_outcome'] == 'pending' and task['recurrence_revision'] == 1
    after_series = row('public.recurring_series', sid)
    assert after_series['generation_revision'] == before_series['generation_revision'] + 1
    assert after_series['last_generated_rule_id'] == before_series['last_generated_rule_id']
    assert after_series['last_generated_index'] == before_series['last_generated_index']
    assert after_series['next_work_at'] == before_series['next_work_at']
    assert admin.scalar(f"SELECT count(*) FROM recurrence_private.generation_progress WHERE series_id='{sid}'") == '0'
    assert json.loads(user.scalar(f"SELECT public.ensure_recurring_occurrence('{sid}','{rid}',1,'{request}',{before_series['generation_revision']})"))['receipt_replayed'] is True
    user.execute(f"UPDATE public.tasks SET title='Edited after ensure' WHERE id='{task['id']}'")
    user.execute(f"SELECT public.pause_recurring_series('{sid}','{ident()}',{after_series['generation_revision']})")
    replay = json.loads(user.scalar(f"SELECT public.ensure_recurring_occurrence('{sid}','{rid}',1,'{request}',{before_series['generation_revision']})"))
    assert replay['resolution'] == 'created' and replay['receipt_replayed'] is True
    assert replay['current_series_revision'] > replay['applied_revision'] and replay['current_outcome'] == 'pending'
    assert row('public.tasks', task['id'])['title'] == 'Edited after ensure'
    error(f"SELECT public.ensure_recurring_occurrence('{sid}','{rid}',2,'{request}',{before_series['generation_revision']})", '22023')
    passed('creation records immutable fixed provenance and durable receipt; exact replay survives later task/series changes without rewriting either')

    # Existing exact slot resolution is safe even when the series has since paused
    # and the caller has a stale revision: it cannot create or replace a row.
    before_task = row('public.tasks', task['id'])
    existing_request = ident()
    resolved = call(sid, rid, 1, existing_request, 1)
    assert resolved['resolution'] == 'existing_slot' and resolved['task_id'] == task['id']
    assert row('public.tasks', task['id']) == before_task
    assert row('public.recurring_series', sid)['generation_revision'] == replay['current_series_revision']
    passed('an existing slot resolves to its canonical UUID without state, provenance, or revision mutation')

    # Simulate a timezone database update changing the current boundary. The
    # immutable task value is deliberately perturbed using test-only trigger
    # bypass to model a boundary different from the value frozen at creation.
    frozen_sid, frozen_rid, _ = series_fixture()
    frozen_revision = row('public.recurring_series', frozen_sid)['generation_revision']
    frozen_result = call(frozen_sid, frozen_rid, 1, revision=frozen_revision)
    frozen_before = row('public.tasks', frozen_result['task_id'])
    frozen_request = ident()
    frozen_probe = fixture(f"""BEGIN;
        CREATE OR REPLACE FUNCTION recurrence_private.resolve_boundary(local_date date,zone text)
        RETURNS timestamptz LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=''
        AS $$ BEGIN RAISE EXCEPTION 'boundary drift probe'; END $$;
        SELECT set_config('request.jwt.claim.sub','{A}',true);
        SET LOCAL ROLE authenticated;
        SELECT public.ensure_recurring_occurrence('{frozen_sid}','{frozen_rid}',1,'{frozen_request}',1);
        ROLLBACK;""")
    resolved_frozen = json.loads(next(line for line in frozen_probe.splitlines() if line.startswith('{')))
    frozen_after_fixture = row('public.tasks', frozen_result['task_id'])
    assert resolved_frozen['resolution'] == 'existing_slot' and resolved_frozen['task_id'] == frozen_result['task_id']
    assert row('public.tasks', frozen_result['task_id']) == frozen_after_fixture
    assert frozen_after_fixture['original_available_at'] == frozen_before['original_available_at']
    passed('existing-slot resolution does not recompute frozen availability from current timezone-boundary data')

    due_sid, due_rid, _ = series_fixture(date_field='due_date')
    due_revision = row('public.recurring_series', due_sid)['generation_revision']
    due_result = call(due_sid, due_rid, 1, revision=due_revision)
    due_task = row('public.tasks', due_result['task_id'])
    assert due_task['due_date'] == due_task['original_scheduled_date'] and due_task['planned_date'] is None
    passed('Due-field materialization writes the obligation date and leaves the Planned field empty')

    blocked_sid, blocked_rid, _ = series_fixture()
    blocked_revision = row('public.recurring_series', blocked_sid)['generation_revision']
    blocked_request = ident()
    blocked_existing = call(blocked_sid, blocked_rid, 1, request=blocked_request, revision=blocked_revision)
    fixture(f"INSERT INTO recurrence_private.reconciliation_turns(series_id,user_id,last_attempt,boundary_blocked_at) VALUES('{blocked_sid}','{A}',clock_timestamp(),clock_timestamp())")
    error(f"SELECT public.ensure_recurring_occurrence('{blocked_sid}','{blocked_rid}',2,'{ident()}',{blocked_revision + 1})", '55000')
    resolved_while_blocked = call(blocked_sid, blocked_rid, 1, revision=1)
    replay_while_blocked = user.scalar(f"SELECT public.ensure_recurring_occurrence('{blocked_sid}','{blocked_rid}',1,'{blocked_request}',{blocked_revision})")
    assert json.loads(replay_while_blocked)['receipt_replayed'] is True
    assert resolved_while_blocked['resolution'] == 'existing_slot' and resolved_while_blocked['task_id'] == blocked_existing['task_id']
    assert admin.scalar(f"SELECT count(*) FROM public.tasks WHERE recurring_series_id='{blocked_sid}'") == '2'
    passed('quarantine rejects fresh slot creation while existing-slot identity remains readable')

    replace_sid, replace_rid, _ = series_fixture(policy='replace')
    replace_revision = row('public.recurring_series', replace_sid)['generation_revision']
    replace_result = call(replace_sid, replace_rid, 1, revision=replace_revision)
    replace_task = row('public.tasks', replace_result['task_id'])
    assert replace_task['original_expires_on'] == admin.scalar(f"SELECT ('{today}'::date+2)::text")
    assert replace_task['original_expires_at'] == admin.scalar(f"SELECT to_jsonb(recurrence_private.resolve_boundary('{replace_task['original_expires_on']}','UTC'))#>>'{{}}'")
    assert replace_task['recurrence_policy'] == 'replace' and not replace_task['keep_outstanding_override']
    passed('Replace expiry and policy are frozen from the originating rule while the other date field remains untouched')

    active_sid, active_rid, _ = series_fixture()
    active_revision = row('public.recurring_series', active_sid)['generation_revision']
    error(f"SELECT public.ensure_recurring_occurrence('{active_sid}','{active_rid}',2,'{ident()}',{active_revision - 1})", '40001')
    horizon_result = call(active_sid, active_rid, 89, revision=active_revision)
    assert row('public.tasks', horizon_result['task_id'])['original_scheduled_date'] == admin.scalar(f"SELECT ('{today}'::date+89)::text")
    horizon_revision = row('public.recurring_series', active_sid)['generation_revision']
    error(f"SELECT public.ensure_recurring_occurrence('{active_sid}','{active_rid}',90,'{ident()}',{horizon_revision})", '23514')
    error(f"SELECT public.ensure_recurring_occurrence('{active_sid}','{active_rid}',3652060,'{ident()}',{active_revision})", '22023')
    error(f"SELECT public.ensure_recurring_occurrence('{active_sid}','{ident()}',1,'{ident()}',{horizon_revision})", '42501')
    error(f"SELECT public.ensure_recurring_occurrence('{ident()}','{active_rid}',1,'{ident()}',{horizon_revision})", '42501')
    error(f"SELECT public.ensure_recurring_occurrence('{active_sid}','{active_rid}',2,'{ident()}',{horizon_revision})", '42501', other)
    try:
        anonymous.scalar(f"SELECT public.ensure_recurring_occurrence('{active_sid}','{active_rid}',1,'{ident()}',{active_revision})")
        raise AssertionError('anonymous ensure unexpectedly succeeded')
    except Exception as failure:
        assert failure.state == '42501'
    assert admin.scalar(f"SELECT count(*) FROM recurrence_private.action_receipts WHERE series_id='{active_sid}'") == '1'
    assert admin.scalar(f"SELECT count(*) FROM public.tasks WHERE recurring_series_id='{active_sid}'") == '2'
    passed('stale, over-horizon, invalid identity, cross-owner and anonymous requests fail without receipt or task mutation')

    rollback_sid, rollback_rid, _ = series_fixture()
    rollback_before = row('public.recurring_series', rollback_sid)
    rollback_request = ident()
    fixture("CREATE FUNCTION recurrence_private.fail_materialization_receipt() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Injected receipt failure' USING ERRCODE='P0001'; END $$; CREATE TRIGGER fail_materialization_receipt BEFORE INSERT ON recurrence_private.action_receipts FOR EACH ROW WHEN (NEW.operation='ensure') EXECUTE FUNCTION recurrence_private.fail_materialization_receipt()")
    error(f"SELECT public.ensure_recurring_occurrence('{rollback_sid}','{rollback_rid}',1,'{rollback_request}',{rollback_before['generation_revision']})", 'P0001')
    assert row('public.recurring_series', rollback_sid)['generation_revision'] == rollback_before['generation_revision']
    assert admin.scalar(f"SELECT count(*) FROM public.tasks WHERE recurring_series_id='{rollback_sid}'") == '1'
    assert admin.scalar(f"SELECT count(*) FROM recurrence_private.action_receipts WHERE series_id='{rollback_sid}'") == '0'
    fixture('DROP TRIGGER fail_materialization_receipt ON recurrence_private.action_receipts; DROP FUNCTION recurrence_private.fail_materialization_receipt()')
    retried = call(rollback_sid, rollback_rid, 1, rollback_request, rollback_before['generation_revision'])
    assert retried['resolution'] == 'created'
    assert admin.scalar(f"SELECT count(*) FROM recurrence_private.action_receipts WHERE series_id='{rollback_sid}'") == '1'
    passed('receipt insertion failure rolls back task and revision atomically; retry reuses the request ID and applies once')

    old_anchor = admin.scalar(f"SELECT ('{today}'::date-3)::text")
    closed_at = admin.scalar(f"SELECT ('{today}'::date+2)::text") + 'T00:00:00Z'
    old_sid, old_rid, _ = series_fixture(anchor=old_anchor, until=closed_at)
    # A second version is current while the selected old version still has
    # prospective slots inside its own closed window.
    new_rid = ident()
    new_start = admin.scalar(f"SELECT ('{today}'::date+2)::text")
    fixture(f"""BEGIN; UPDATE public.recurring_rule_versions SET generation_until='{new_start}T00:00:00Z' WHERE id='{old_rid}';
        INSERT INTO public.recurring_rule_versions(id,user_id,series_id,version_no,mode,frequency,interval,anchor_date,date_field,timezone,unfinished_policy,generation_from)
            VALUES('{new_rid}','{A}','{old_sid}',2,'fixed','day',1,'{new_start}','planned_date','UTC','keep','{new_start}T00:00:00Z');
        UPDATE public.recurring_series SET current_rule_id='{new_rid}' WHERE id='{old_sid}'; COMMIT;""")
    old_slot = 4
    old_revision = row('public.recurring_series', old_sid)['generation_revision']
    old_result = call(old_sid, old_rid, old_slot, revision=old_revision)
    assert old_result['resolution'] == 'created' and row('public.tasks', old_result['task_id'])['recurrence_rule_id'] == old_rid
    error(f"SELECT public.ensure_recurring_occurrence('{old_sid}','{old_rid}',5,'{ident()}',{row('public.recurring_series',old_sid)['generation_revision']})", '23514')
    passed('prospective materialization accepts a non-current immutable rule only inside its exact closed generation window')

    completion_sid, completion_rid = ident(), ident()
    fixture(f"""BEGIN;
        INSERT INTO public.recurring_series(id,user_id,state,mode,template_title,current_rule_id,generation_revision,advancing_task_id)
            VALUES('{completion_sid}','{A}','active','after_completion','Completion head','{completion_rid}',4,NULL);
        INSERT INTO public.recurring_rule_versions(id,user_id,series_id,version_no,mode,frequency,interval,anchor_date,
            date_field,timezone,unfinished_policy,generation_from)
            VALUES('{completion_rid}','{A}','{completion_sid}',1,'after_completion','day',1,'{today}','planned_date','UTC',NULL,'{today}T00:00:00Z');
        COMMIT;""")
    error(f"SELECT public.ensure_recurring_occurrence('{completion_sid}','{completion_rid}',1,'{ident()}',4)", '23514')
    assert admin.scalar(f"SELECT count(*) FROM public.tasks WHERE recurring_series_id='{completion_sid}'") == '0'
    passed('completion-based rules are rejected without manufacturing a head or successor')

    # A version-two rule begins today with an anchor five days earlier. Its first
    # required slot is today's index five; the worker must later pass that same
    # already materialized row without replacing its UUID.
    worker_sid, worker_rid, worker_root = ident(), ident(), ident()
    prior_rid = ident()
    worker_anchor = admin.scalar(f"SELECT ('{today}'::date-5)::text")
    fixture(f"""BEGIN;
        INSERT INTO public.recurring_series(id,user_id,state,mode,template_title,template_description,current_rule_id,
            generation_revision,last_generated_rule_id,last_generated_index)
            VALUES('{worker_sid}','{A}','active','fixed','Exact slot template','**copied**','{worker_rid}',4,'{prior_rid}',0);
        INSERT INTO public.recurring_rule_versions(id,user_id,series_id,version_no,mode,frequency,interval,anchor_date,
            date_field,timezone,unfinished_policy,generation_from,generation_until)
            VALUES('{prior_rid}','{A}','{worker_sid}',1,'fixed','day',1,'{worker_anchor}','planned_date','UTC','keep',
                '{worker_anchor}T00:00:00Z','{today}T00:00:00Z');
        INSERT INTO public.recurring_rule_versions(id,user_id,series_id,version_no,mode,frequency,interval,anchor_date,
            date_field,timezone,unfinished_policy,generation_from)
            VALUES('{worker_rid}','{A}','{worker_sid}',2,'fixed','day',1,'{worker_anchor}','planned_date','UTC','keep','{today}T00:00:00Z');
        INSERT INTO public.tasks(id,user_id,title,planned_date,project_position,planned_position,recurring_series_id,
            recurrence_rule_id,recurrence_index,original_scheduled_date,original_available_at,recurrence_policy,
            keep_outstanding_override,recurrence_outcome,recurrence_revision,recurrence_calendar_anchor_date,status,is_done)
            VALUES('{worker_root}','{A}','Old root','{worker_anchor}',1024,1024,'{worker_sid}','{prior_rid}',0,'{worker_anchor}',
                recurrence_private.resolve_boundary('{worker_anchor}','UTC'),'keep',false,'pending',1,'{worker_anchor}','todo',false);
        COMMIT;""")
    worker_revision = row('public.recurring_series', worker_sid)['generation_revision']
    worker_result = call(worker_sid, worker_rid, 5, revision=worker_revision)
    early_task = row('public.tasks', worker_result['task_id'])
    fixture(f"GRANT EXECUTE ON FUNCTION public.catch_up_recurring_tasks(integer,integer) TO authenticated")
    user.execute('SELECT public.catch_up_recurring_tasks(100,32)')
    assert row('public.tasks', early_task['id']) == early_task
    assert admin.scalar(f"SELECT next_index::text FROM recurrence_private.generation_progress WHERE rule_id='{worker_rid}'") == '6'
    assert admin.scalar(f"SELECT count(*) FROM public.tasks WHERE recurring_series_id='{worker_sid}' AND recurrence_rule_id='{worker_rid}' AND recurrence_index=5") == '1'
    passed('the bounded worker later encounters the exact early slot, preserves its row, and advances progress beyond it once')

    # Two request IDs racing on the same slot serialize on the series row; the
    # winner creates the task and the second call returns its canonical identity.
    concurrent_sid, concurrent_rid, _ = series_fixture()
    concurrent_revision = row('public.recurring_series', concurrent_sid)['generation_revision']
    one = ident()
    two = ident()
    sql_one = f"SELECT public.ensure_recurring_occurrence('{concurrent_sid}','{concurrent_rid}',2,'{one}',{concurrent_revision})"
    sql_two = f"SELECT public.ensure_recurring_occurrence('{concurrent_sid}','{concurrent_rid}',2,'{two}',{concurrent_revision})"
    user.execute('BEGIN')
    first = json.loads(user.scalar(sql_one))
    with concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
        pending = pool.submit(second.scalar, sql_two)
        lab.blocked(second, user)
        user.execute('COMMIT')
        concurrent_result = json.loads(pending.result(timeout=10))
    assert concurrent_result['task_id'] == first['task_id']
    assert concurrent_result['resolution'] == 'existing_slot'
    assert admin.scalar(f"SELECT count(*) FROM public.tasks WHERE recurring_series_id='{concurrent_sid}' AND recurrence_rule_id='{concurrent_rid}' AND recurrence_index=2") == '1'
    assert admin.scalar(f"SELECT count(*) FROM recurrence_private.action_receipts WHERE series_id='{concurrent_sid}' AND request_id IN ('{one}','{two}')") == '2'
    passed('concurrent requests for one slot serialize to a single canonical task and retain independent durable receipts')

    locked_sid, locked_rid, _ = series_fixture()
    locked_revision = row('public.recurring_series', locked_sid)['generation_revision']
    locked_sql = f"SELECT public.ensure_recurring_occurrence('{locked_sid}','{locked_rid}',1,'{ident()}',{locked_revision})"
    admin.execute('BEGIN')
    admin.execute(f"SELECT id FROM public.recurring_series WHERE id='{locked_sid}' FOR UPDATE")
    with concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
        pending = pool.submit(second.scalar, locked_sql)
        try:
            pending.result(timeout=8)
            raise AssertionError('ensure unexpectedly passed the series lock')
        except b.s.h.SqlError as failure:
            assert failure.state == '55P03'
    admin.execute('ROLLBACK')
    assert admin.scalar(f"SELECT count(*) FROM public.tasks WHERE recurring_series_id='{locked_sid}'") == '1'
    passed('the configured series lock timeout returns an explicit failure without a partial task')

    # Task and receipt cleanup follows Auth ownership cascades.
    cleanup_sid, cleanup_rid, _ = series_fixture()
    cleanup_revision = row('public.recurring_series', cleanup_sid)['generation_revision']
    cleanup = call(cleanup_sid, cleanup_rid, 1, revision=cleanup_revision)
    fixture(f"DELETE FROM auth.users WHERE id='{A}'")
    assert admin.scalar(f"SELECT count(*) FROM public.tasks WHERE user_id='{A}'") == '0'
    assert admin.scalar(f"SELECT count(*) FROM public.recurring_series WHERE user_id='{A}'") == '0'
    assert admin.scalar(f"SELECT count(*) FROM recurrence_private.action_receipts WHERE user_id='{A}'") == '0'
    assert admin.scalar(f"SELECT count(*) FROM auth.users WHERE id='{B}'") == '1'
    passed('owner deletion cascades materialized tasks, series and receipts without affecting another owner')
    return dict(postgres=lab.version, checks=checks)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--image', default='public.ecr.aws/supabase/postgres:17.11.0.004')
    parser.add_argument('--report', type=pathlib.Path)
    args = parser.parse_args()
    lab = b.s.SchemaLab(args.image)
    try:
        lab.start()
        report = run(lab)
        if args.report:
            args.report.parent.mkdir(parents=True, exist_ok=True)
            args.report.write_text(json.dumps(report, indent=2) + '\n', encoding='utf-8')
        print(f"PASS: {len(report['checks'])} exact-slot materialization acceptance groups", flush=True)
    finally:
        lab.stop()


if __name__ == '__main__':
    main()
