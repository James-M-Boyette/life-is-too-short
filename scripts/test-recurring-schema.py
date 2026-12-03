"""Inactive recurrence schema integrity/ACL tests in disposable PostgreSQL 17.

No hosted connections, credentials, ports or existing volumes. Baseline migrations
and the candidate run unchanged as a NOSUPERUSER postgres owning the app objects.
This is an SQL/Auth-table fixture, not a GoTrue/PostgREST integration claim.
"""
import argparse
import concurrent.futures
import importlib.util
import json
import pathlib
import subprocess
import sys
import tomllib

sys.dont_write_bytecode = True
ROOT = pathlib.Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('hierarchy_fixture', ROOT / 'scripts/test-project-hierarchy-db.py')
h = importlib.util.module_from_spec(spec)
spec.loader.exec_module(h)
MIGRATION = ROOT / 'supabase/migrations/20261203000000_add_recurring_task_schema.sql'
A, B = h.OWNER, h.OTHER


class SchemaConnection(h.Connection):
    def execute(self, sql):
        # The reused concurrency fixture tunes a superuser-only setting; this
        # schema suite deliberately grants no such privilege to its migration role.
        if sql.startswith('SET deadlock_timeout'):
            return []
        return super().execute(sql)


class SchemaLab(h.Lab):
    def bootstrap(self, database):
        pass

    def docker(self, *args, **kwargs):
        if args[:2] == ('run', '--detach'):
            # Newer Supabase images omit runuser. Start this owned fixture as
            # the image's postgres OS user instead; SQL role tests stay unchanged.
            args = list(args)
            args[-1] = "mkdir -p /tmp/hierarchy-data; initdb -D /tmp/hierarchy-data -A trust -U postgres && exec postgres -D /tmp/hierarchy-data -c listen_addresses='' -c unix_socket_directories=/tmp -c deadlock_timeout=100ms"
            index = args.index('--entrypoint')
            args[index:index] = ['--user', 'postgres']
        return super().docker(*args, **kwargs)

    def connect(self, **kwargs):
        connection = SchemaConnection(self, **kwargs)
        self.connections.append(connection)
        return connection


def identifier(number):
    return h.ident(1000 + number)


def run(lab, node):
    checks = []

    def passed(name):
        checks.append(name)
        print('PASS: ' + name, flush=True)

    def bootstrap(sql):
        result = lab.docker('exec', '-i', lab.container, 'psql', '-XqAt', '-v', 'ON_ERROR_STOP=1',
                            '-U', 'fixture_admin', '-d', 'hierarchy', input=sql)
        return result.stdout

    lab.admin.execute('CREATE ROLE fixture_admin LOGIN SUPERUSER')
    bootstrap("""
        ALTER ROLE postgres RENAME TO fixture_bootstrap;
        CREATE ROLE postgres LOGIN NOSUPERUSER CREATEROLE;
        ALTER DATABASE hierarchy OWNER TO postgres;
        CREATE SCHEMA auth AUTHORIZATION fixture_admin;
        CREATE TABLE auth.users(id uuid PRIMARY KEY);
        CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
            $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
        GRANT USAGE ON SCHEMA auth TO postgres, anon, authenticated, service_role;
        GRANT SELECT, INSERT, DELETE, REFERENCES ON auth.users TO postgres;
    """)
    migration_files = []
    for path in sorted((ROOT / 'supabase/migrations').glob('*.sql')):
        if path == MIGRATION or path.name == '20261109060000_add_private_task_broadcast.sql':
            continue
        assert path.name < MIGRATION.name, 'Unexpected future migration'
        lab.raw('hierarchy', path.read_text(encoding='utf-8'))
        migration_files.append(path.name)
    admin = lab.connect()
    assert admin.scalar("SELECT NOT rolsuper AND rolcreaterole AND NOT rolbypassrls FROM pg_roles WHERE rolname=current_user") == 't'
    assert admin.scalar("SELECT tableowner=current_user FROM pg_tables WHERE schemaname='public' AND tablename='tasks'") == 't'
    admin.execute(f"INSERT INTO auth.users VALUES ('{A}'),('{B}')")
    existing = identifier(1)
    admin.execute(f"INSERT INTO public.tasks(id,user_id,title,description,planned_date,due_date,project_position,planned_position) VALUES ('{existing}','{A}','One off','**Markdown**','2026-12-03','2026-12-04',1024,2048)")
    before = json.loads(admin.scalar(f"SELECT to_jsonb(t) FROM public.tasks t WHERE id='{existing}'"))
    lab.raw('hierarchy', MIGRATION.read_text(encoding='utf-8'))
    after = json.loads(admin.scalar(f"SELECT to_jsonb(t) FROM public.tasks t WHERE id='{existing}'"))
    assert all(after[key] == value for key, value in before.items())
    assert all(value is None for key, value in after.items() if key not in before)
    passed('unchanged migration chain installs as non-superuser owner; existing row unchanged')

    user = lab.connect(role='authenticated', owner=A)
    other = lab.connect(role='authenticated', owner=B)
    anon = lab.connect(role='anon')
    service = lab.connect(role='service_role')

    def error(sql, state='23514', connection=admin):
        return h.expect_error(connection, sql, state)

    def series(number, owner=A, mode='fixed', frequency='day', policy='replace', **changes):
        series_id, rule_id = identifier(number), identifier(number + 100)
        values = {
            'frequency': f"'{frequency}'", 'interval': '1', 'weekdays': 'NULL',
            'anchor_date': "'2026-12-03'", 'timezone': "'America/New_York'",
            'mode': f"'{mode}'", 'unfinished_policy': 'NULL' if mode == 'after_completion' else f"'{policy}'",
            'date_field': "'planned_date'", 'generation_from': "'2026-12-03T05:00:00Z'",
        }
        values.update(changes)
        return f"""BEGIN;
            INSERT INTO public.recurring_series(id,user_id,mode,template_title,current_rule_id)
                VALUES ('{series_id}','{owner}','{mode}','Series','{rule_id}');
            INSERT INTO public.recurring_rule_versions(id,user_id,series_id,version_no,{','.join(values)})
                VALUES ('{rule_id}','{owner}','{series_id}',1,{','.join(values.values())});
            COMMIT;"""

    def occurrence(number, series_number=10, owner=A, index=0, predecessor=None):
        parent = 'NULL' if predecessor is None else f"'{identifier(predecessor)}'"
        policy = 'NULL' if series_number in (13, 14) else "'replace'"
        expiry = 'NULL,NULL' if series_number in (13, 14) else "'2026-12-04','2026-12-04T05:00:00Z'"
        return f"""INSERT INTO public.tasks(id,user_id,title,recurring_series_id,recurrence_rule_id,
            recurrence_index,original_scheduled_date,original_available_at,original_expires_on,
            original_expires_at,recurrence_policy,keep_outstanding_override,recurrence_outcome,
            recurrence_revision,recurrence_calendar_anchor_date,generated_from_task_id)
            VALUES ('{identifier(number)}','{owner}','Occurrence','{identifier(series_number)}',
                '{identifier(series_number+100)}',{index},'2026-12-03','2026-12-03T05:00:00Z',
                {expiry},{policy},false,'pending',1,'2026-12-03',{parent})"""

    admin.execute(series(10))
    admin.execute(series(11, owner=B))
    admin.execute(series(12))
    admin.execute(series(13, mode='after_completion'))
    admin.execute(series(14, owner=B, mode='after_completion'))
    admin.execute(occurrence(20))
    admin.execute(occurrence(40, series_number=13))
    admin.execute(f"UPDATE public.tasks SET is_done=true,status='done',recurrence_outcome='completed',outcome_effective_at=statement_timestamp(),outcome_recorded_at=statement_timestamp() WHERE id='{identifier(40)}'")
    admin.execute(occurrence(41, series_number=13, index=1, predecessor=40))
    passed('owned series/rules and occurrence lineage with deferred current-rule integrity')

    for column in ['reconciled_through', 'next_work_at']:
        assert admin.scalar(f"SELECT {column} IS NULL FROM public.recurring_series WHERE id='{identifier(10)}'") == 't'
        admin.execute(f"UPDATE public.recurring_series SET {column}='2026-12-03T05:00:00Z' WHERE id='{identifier(10)}'")
        assert admin.scalar(f"SELECT {column}='2026-12-03T05:00:00Z'::timestamptz FROM public.recurring_series WHERE id='{identifier(10)}'") == 't'
        admin.execute(f"UPDATE public.recurring_series SET {column}=NULL WHERE id='{identifier(10)}'")
        for value in ['infinity', '-infinity']:
            error(f"UPDATE public.recurring_series SET {column}='{value}' WHERE id='{identifier(10)}'")
            assert admin.scalar(f"SELECT {column} IS NULL FROM public.recurring_series WHERE id='{identifier(10)}'") == 't'
    passed('nullable series timestamps accept finite values and NULL, reject both infinities without changing state')

    for role, connection in [('anon', anon), ('authenticated', user), ('service_role', service)]:
        for table in ['public.recurring_series', 'public.recurring_rule_versions']:
            if role == 'authenticated':
                assert connection.scalar(f'SELECT count(*) FROM {table}') == '3'
            else:
                error(f'SELECT * FROM {table}', '42501', connection)
            for privilege in ['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'TRIGGER', 'REFERENCES']:
                assert admin.scalar(f"SELECT has_table_privilege('{role}','{table}','{privilege}')") == 'f'
        error('SELECT * FROM recurrence_private.action_receipts', '42501', connection)
        for function in ['resolve_boundary(date,text)', 'valid_timezone(text)', 'valid_weekdays(smallint[])', 'guard_task_recurrence()', 'guard_rule_history()']:
            assert admin.scalar(f"SELECT has_function_privilege('{role}','recurrence_private.{function}','EXECUTE')") == 'f'
        assert admin.scalar(f"SELECT NOT has_schema_privilege('{role}','recurrence_private','USAGE')") == 't'
    assert other.scalar('SELECT count(*) FROM public.recurring_series') == '2'
    assert other.scalar(f"SELECT count(*) FROM public.tasks WHERE id='{identifier(20)}'") == '0'
    passed('RLS owner reads and effective API/private/function privileges')

    user.execute(f"UPDATE public.tasks SET title='Changed',description='Draft',is_done=true,status='done',planned_date='2026-12-04',due_date='2026-12-05',project_position=42,planned_position=84 WHERE id='{existing}'")
    assert user.scalar(f"SELECT is_done AND completed_at IS NOT NULL FROM public.tasks WHERE id='{existing}'") == 't'
    user.execute(f"UPDATE public.tasks SET is_done=false,status='todo' WHERE id='{existing}'")
    assert user.scalar(f"SELECT completed_at IS NULL FROM public.tasks WHERE id='{existing}'") == 't'
    user.execute(f"UPDATE public.tasks SET completed_at='2000-01-01' WHERE id='{existing}'")
    assert user.scalar(f"SELECT completed_at IS NULL FROM public.tasks WHERE id='{existing}'") == 't'
    user.execute(f"INSERT INTO public.tasks(user_id,title) VALUES ('{A}','ordinary new')")
    user.execute(f"DELETE FROM public.tasks WHERE id='{existing}'")
    error(f"INSERT INTO public.tasks(user_id,title) VALUES ('{B}','cross-account')", '42501', user)
    assert other.scalar(f"WITH changed AS (UPDATE public.tasks SET title='Bad' WHERE id='{identifier(20)}' RETURNING id) SELECT count(*) FROM changed") == '0'
    assert other.scalar(f"WITH removed AS (DELETE FROM public.tasks WHERE id='{identifier(20)}' RETURNING id) SELECT count(*) FROM removed") == '0'
    assert user.scalar(f"SELECT title FROM public.tasks WHERE id='{identifier(20)}'") == 'Occurrence'
    passed('one-off CRUD/completion/restore/scheduling/ordering and cross-account isolation unchanged')

    for sql in [occurrence(22, index=2),
                f"UPDATE public.tasks SET recurrence_revision=99 WHERE id='{identifier(20)}'",
                f"UPDATE public.tasks SET is_done=true,status='done' WHERE id='{identifier(20)}'",
                f"UPDATE public.tasks SET planned_date='2027-01-01' WHERE id='{identifier(20)}'",
                f"UPDATE public.tasks SET recurring_series_id=NULL WHERE id='{identifier(20)}'"]:
        error(sql, '42501', user)
    error(f"DELETE FROM public.tasks WHERE id='{identifier(20)}'", connection=user)
    error(occurrence(22, index=2), '42501', service)
    user.execute("SET request.recurrence_trusted = 'true'")
    error(f"UPDATE public.tasks SET recurrence_outcome='skipped' WHERE id='{identifier(20)}'", '42501', user)
    user.execute(f"UPDATE public.tasks SET title='Owner content',planned_position=4096 WHERE id='{identifier(20)}'")
    assert user.scalar(f"SELECT recurrence_revision FROM public.tasks WHERE id='{identifier(20)}'") == '2'
    passed('direct lifecycle/metadata forgery denied, including service role and spoofed GUC; content/order allowed')

    for field, value in [('original_scheduled_date', "'2026-12-02'"), ('original_available_at', "'2026-12-03T06:00Z'"),
                         ('original_expires_on', "'2026-12-05'"), ('recurrence_index', '8'),
                         ('generated_from_task_id', 'NULL'), ('recurring_series_id', 'NULL')]:
        target = 41 if field == 'generated_from_task_id' else 20
        error(f"UPDATE public.tasks SET {field}={value} WHERE id='{identifier(target)}'")
    error(occurrence(22), '23505')
    error(occurrence(22, series_number=13, index=2, predecessor=40), '23505')
    error(occurrence(22, series_number=12, index=2, predecessor=40), '23503')
    error(occurrence(22, series_number=14, owner=B, predecessor=40), '23503')
    error(occurrence(22, index=2, predecessor=20))
    error(occurrence(22, series_number=13, index=2, predecessor=41))
    error(occurrence(22, predecessor=22), '23503')
    error(occurrence(22, owner=B), '23503')
    error(f"UPDATE public.recurring_series SET current_rule_id='{identifier(111)}' WHERE id='{identifier(10)}'", '23503')
    error(f"UPDATE public.recurring_series SET advancing_task_id='{identifier(20)}' WHERE id='{identifier(10)}'")
    admin.execute(f"UPDATE public.recurring_series SET advancing_task_id='{identifier(40)}' WHERE id='{identifier(13)}'")
    error(f"UPDATE public.recurring_series SET advancing_task_id='{identifier(20)}' WHERE id='{identifier(13)}'", '23503')
    passed('immutable provenance, unique slots/successors, owned-series links and self-lineage rejection')

    first, second = lab.connect(), lab.connect()
    first.execute('BEGIN')
    second.execute('BEGIN')
    first.execute(occurrence(70, index=2))
    with concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
        pending = pool.submit(second.execute, occurrence(71, index=2))
        lab.blocked(second, first)
        first.execute('COMMIT')
        try:
            pending.result(timeout=10)
        except h.SqlError as failure:
            assert failure.state == '23505'
        else:
            raise AssertionError('Concurrent duplicate slot committed')
    second.execute('ROLLBACK')
    assert admin.scalar(f"SELECT count(*) FROM public.tasks WHERE recurring_series_id='{identifier(10)}' AND recurrence_index=2") == '1'
    passed('independent concurrent inserts serialize at unique slot index; loser rolls back')

    invalids = [dict(interval='0'), dict(interval='-1'), dict(frequency="'hour'"), dict(date_field="'due_at'"),
                dict(weekdays="ARRAY[1,1]::smallint[]", frequency="'week'"),
                dict(weekdays="ARRAY[8]::smallint[]", frequency="'week'"),
                dict(weekdays="ARRAY[NULL]::smallint[]", frequency="'week'"),
                dict(weekdays="ARRAY[]::smallint[]", frequency="'week'"),
                dict(weekdays="ARRAY[[1,2]]::smallint[]", frequency="'week'"),
                dict(weekdays="ARRAY[1]::smallint[]"), dict(timezone="'EST'"), dict(timezone="'Mars/Olympus'"),
                dict(unfinished_policy='NULL'), dict(end_date="'2026-12-01'"),
                dict(generation_from="'infinity'"),
                dict(frequency="'week'", weekdays='ARRAY[1]::smallint[]', end_date="'2026-12-03'"),
                dict(anchor_date="'2011-12-30'", timezone="'Pacific/Apia'")]
    for changes in invalids:
        result = lab.raw('hierarchy', series(30, **changes), check=False)
        assert result.returncode != 0, changes
        assert admin.scalar(f"SELECT count(*) FROM public.recurring_series WHERE id='{identifier(30)}'") == '0'
    admin.execute(series(30, frequency='week', weekdays='ARRAY[5,1,3]::smallint[]'))
    admin.execute(series(31, mode='after_completion', frequency='month'))
    error(f"UPDATE public.recurring_rule_versions SET anchor_date='2026-12-04' WHERE id='{identifier(110)}'")
    admin.execute(f"UPDATE public.recurring_rule_versions SET generation_until='2026-12-10T05:00Z' WHERE id='{identifier(110)}'")
    error(f"UPDATE public.recurring_rule_versions SET generation_until='2026-12-11T05:00Z' WHERE id='{identifier(110)}'")
    error(f"DELETE FROM public.recurring_rule_versions WHERE id='{identifier(130)}'")
    passed('invalid schedules roll back atomically; immutable rule definitions and one-time closure')

    assert admin.scalar(f"SELECT completed_at=outcome_effective_at FROM public.tasks WHERE id='{identifier(40)}'") == 't'
    admin.execute(f"UPDATE public.tasks SET is_done=false,status='todo',recurrence_outcome='pending',outcome_effective_at=NULL,outcome_recorded_at=NULL WHERE id='{identifier(40)}'")
    assert admin.scalar(f"SELECT completed_at IS NULL FROM public.tasks WHERE id='{identifier(40)}'") == 't'
    error(occurrence(22, series_number=13, index=2, predecessor=40))
    error(f"UPDATE public.tasks SET recurrence_outcome='completed' WHERE id='{identifier(40)}'")
    admin.execute(f"UPDATE public.tasks SET is_done=true,status='done',recurrence_outcome='completed',outcome_effective_at=statement_timestamp(),outcome_recorded_at=statement_timestamp() WHERE id='{identifier(40)}'")
    error(occurrence(22, series_number=13, index=2, predecessor=40), '23505')
    assert admin.scalar(f"SELECT count(*) FROM public.tasks WHERE generated_from_task_id='{identifier(40)}'") == '1'
    passed('completed_at compatibility and retained successor through restoration/recompletion')

    admin.execute(f"UPDATE public.tasks SET recurrence_outcome='missed',status='cancelled',outcome_effective_at=original_expires_at,outcome_recorded_at=statement_timestamp() WHERE id='{identifier(70)}'")
    assert admin.scalar(f"SELECT NOT is_done AND completed_at IS NULL AND recurrence_outcome='missed' FROM public.tasks WHERE id='{identifier(70)}'") == 't'
    admin.execute(f"UPDATE public.tasks SET recurrence_outcome='skipped',status='cancelled',outcome_effective_at=statement_timestamp(),outcome_recorded_at=statement_timestamp() WHERE id='{identifier(41)}'")
    assert admin.scalar(f"SELECT NOT is_done AND completed_at IS NULL AND recurrence_outcome='skipped' FROM public.tasks WHERE id='{identifier(41)}'") == 't'
    error(f"UPDATE public.tasks SET recurrence_outcome='missed',status='cancelled',outcome_effective_at=statement_timestamp(),outcome_recorded_at=statement_timestamp() WHERE id='{identifier(41)}'")
    error(f"INSERT INTO public.tasks(user_id,title,recurrence_outcome) VALUES ('{A}','partial','pending')")
    error(occurrence(72, index=3).replace('2026-12-03T05:00:00Z', '2026-12-03T06:00:00Z'))
    error(f"UPDATE public.tasks SET keep_outstanding_override=true WHERE id='{identifier(41)}'")
    admin.execute(f"UPDATE public.tasks SET planned_date='2027-02-01',keep_outstanding_override=true WHERE id='{identifier(20)}'")
    assert admin.scalar(f"SELECT original_scheduled_date='2026-12-03' AND original_expires_on='2026-12-04' FROM public.tasks WHERE id='{identifier(20)}'") == 't'
    passed('missed/skipped remain distinct from completed; partial metadata/wrong boundary denied; rescheduling retains origins')

    first.execute('BEGIN')
    second.execute('BEGIN')
    first.execute(occurrence(75, series_number=13, index=2, predecessor=41))
    with concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
        pending = pool.submit(second.execute, occurrence(76, series_number=13, index=3, predecessor=41))
        lab.blocked(second, first)
        first.execute('COMMIT')
        try:
            pending.result(timeout=10)
        except h.SqlError as failure:
            assert failure.state == '23505'
        else:
            raise AssertionError('Concurrent duplicate successor committed')
    second.execute('ROLLBACK')
    assert admin.scalar(f"SELECT count(*) FROM public.tasks WHERE generated_from_task_id='{identifier(41)}'") == '1'
    passed('independent concurrent advancement candidates cannot commit two successors')

    converted = identifier(77)
    user.execute(f"INSERT INTO public.tasks(id,user_id,title,description,due_date,planned_position) VALUES ('{converted}','{A}','Convert fixture','Retain content','2026-12-09',6789)")
    metadata = ','.join(key for key in after if key not in before and key != 'recurrence_index')
    admin.execute(f"UPDATE public.tasks SET ({metadata})=(SELECT {metadata} FROM public.tasks WHERE id='{identifier(20)}'),recurrence_index=9 WHERE id='{converted}'")
    assert user.scalar(f"SELECT title='Convert fixture' AND description='Retain content' AND due_date='2026-12-09' AND planned_position=6789 AND recurring_series_id='{identifier(10)}' FROM public.tasks WHERE id='{converted}'") == 't'
    passed('trusted fixture can attach metadata in place without replacing task identity/content/companion date/order')

    project, child = identifier(50), identifier(51)
    user.execute(f"INSERT INTO public.projects(id,user_id,name) VALUES ('{project}','{A}','Parent')")
    user.execute(f"INSERT INTO public.projects(id,user_id,name,parent_project_id) VALUES ('{child}','{A}','Child','{project}')")
    retained_ids = ','.join(f"'{identifier(number)}'" for number in (20, 40, 41, 70))
    user.execute(f"UPDATE public.tasks SET project_id='{project}' WHERE id IN ({retained_ids})")
    admin.execute(f"UPDATE public.recurring_series SET template_project_id='{project}' WHERE id='{identifier(10)}'")
    error(f"UPDATE public.recurring_series SET template_project_id='{project}' WHERE id='{identifier(11)}'", '23503')
    error(f"SELECT public.delete_project('{project}')", 'P0001', other)
    user.execute(f"SELECT public.delete_project('{project}')")
    assert user.scalar(f"SELECT project_id IS NULL FROM public.tasks WHERE id='{identifier(20)}'") == 't'
    assert user.scalar(f"SELECT count(*) FROM public.tasks WHERE id IN ({retained_ids}) AND project_id IS NULL") == '4'
    assert user.scalar(f"SELECT parent_project_id IS NULL FROM public.projects WHERE id='{child}'") == 't'
    assert user.scalar(f"SELECT template_project_id IS NULL FROM public.recurring_series WHERE id='{identifier(10)}'") == 't'
    passed('existing delete_project promotes children and preserves occurrence/task/template ownership')

    admin.execute(f"INSERT INTO recurrence_private.action_receipts(user_id,request_id,operation,series_id,task_id,request,applied_revision,affected_task_ids) VALUES ('{A}','{identifier(60)}','complete','{identifier(10)}','{identifier(20)}','{{}}',1,ARRAY['{identifier(20)}']::uuid[])")
    error(f"INSERT INTO recurrence_private.action_receipts(user_id,request_id,operation,series_id,request,applied_revision,affected_task_ids) VALUES ('{B}','{identifier(61)}','complete','{identifier(10)}','{{}}',1,ARRAY[]::uuid[])", '23503')
    error(f"INSERT INTO recurrence_private.action_receipts(user_id,request_id,operation,series_id,task_id,request,applied_revision,affected_task_ids) VALUES ('{A}','{identifier(63)}','complete','{identifier(12)}','{identifier(20)}','{{}}',1,ARRAY[]::uuid[])", '23503')
    error(f"UPDATE recurrence_private.action_receipts SET series_id='{identifier(12)}' WHERE user_id='{A}' AND request_id='{identifier(60)}'", '23503')
    admin.execute(f"INSERT INTO recurrence_private.action_receipts(user_id,request_id,operation,series_id,request,applied_revision,affected_task_ids) VALUES ('{A}','{identifier(64)}','pause','{identifier(10)}','{{}}',1,ARRAY[]::uuid[])")
    assert admin.scalar(f"SELECT count(*) FROM recurrence_private.action_receipts WHERE user_id='{A}' AND series_id='{identifier(10)}'") == '2'
    assert admin.scalar(f"SELECT task_id IS NULL FROM recurrence_private.action_receipts WHERE request_id='{identifier(64)}'") == 't'
    passed('private receipts require a task in the same owned series, allow taskless receipts and enforce bounded storage')
    error(f"INSERT INTO recurrence_private.action_receipts(user_id,request_id,operation,series_id,request,applied_revision,affected_task_ids) VALUES ('{A}','{identifier(60)}','complete','{identifier(10)}','{{}}',1,ARRAY[]::uuid[])", '23505')
    error(f"INSERT INTO recurrence_private.action_receipts(user_id,request_id,operation,series_id,request,applied_revision,affected_task_ids) VALUES ('{A}','{identifier(62)}','complete','{identifier(10)}',jsonb_build_object('large',repeat('x',17000)),1,ARRAY[]::uuid[])")

    javascript = """import {pathToFileURL} from 'node:url';
        const g=await import(pathToFileURL(process.cwd()+'/src/app/features/tasks/recurrence/recurrence-date.golden.ts'));
        console.log(JSON.stringify(g.boundaryGoldenCases));"""
    result = subprocess.run([node, '--input-type=module', '-'], input=javascript, cwd=ROOT,
                            text=True, encoding='utf-8', capture_output=True, check=True)
    for case in json.loads(result.stdout):
        call = f"recurrence_private.resolve_boundary('{case['date']}','{case['timeZone']}')"
        if case['date'] != case['resolvedDate']:
            error(f'SELECT {call}')
        else:
            actual = admin.scalar(f"SELECT to_char({call} AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"')")
            assert actual == case['instant']
    error("SELECT recurrence_private.resolve_boundary(NULL,'UTC')")
    error("SELECT recurrence_private.resolve_boundary('2026-12-03','+02:00')")
    passed('actual schema boundary function matches TS goldens; skipped civil date fails closed')

    cleanup_parent, cleanup_child = identifier(78), identifier(79)
    user.execute(f"INSERT INTO public.projects(id,user_id,name) VALUES ('{cleanup_parent}','{A}','Cleanup parent')")
    user.execute(f"INSERT INTO public.projects(id,user_id,name,parent_project_id) VALUES ('{cleanup_child}','{A}','Cleanup child','{cleanup_parent}')")
    user.execute(f"UPDATE public.tasks SET project_id='{cleanup_child}' WHERE id='{converted}'")
    admin.execute(f"UPDATE public.recurring_series SET template_project_id='{cleanup_parent}' WHERE id='{identifier(10)}'")
    other.execute(f"INSERT INTO public.tasks(id,user_id,title) VALUES ('{identifier(80)}','{B}','Other account preserved')")
    bootstrap(f"DELETE FROM auth.users WHERE id='{A}'")
    for table in ['public.tasks', 'public.projects', 'public.recurring_series', 'public.recurring_rule_versions', 'recurrence_private.action_receipts', 'project_hierarchy_private.account_guards']:
        assert admin.scalar(f"SELECT count(*) FROM {table} WHERE user_id='{A}'") == '0', table
    assert admin.scalar(f"SELECT count(*) FROM public.recurring_series WHERE user_id='{B}'") == '2'
    assert other.scalar(f"SELECT title FROM public.tasks WHERE id='{identifier(80)}'") == 'Other account preserved'
    passed('Auth-owner cascade removes owned graph/history/receipts without affecting other account')
    assert admin.scalar("SELECT count(*) FROM pg_publication_tables WHERE schemaname='public' AND tablename='tasks'") == '0'
    assert admin.scalar("SELECT to_regnamespace('task_notification_private') IS NULL") == 't'
    assert admin.scalar("SELECT bool_and(NOT prosecdef AND proconfig @> ARRAY['search_path=\"\"']) FROM pg_proc WHERE pronamespace='recurrence_private'::regnamespace") == 't'
    config = tomllib.loads((ROOT / 'supabase/config.toml').read_text(encoding='utf-8'))
    assert 'recurrence_private' not in config['api']['schemas']
    passed('no Broadcast dependency, no public RPC, invoker-only empty-search-path helpers')
    return {'postgres': lab.version, 'migration_role': 'postgres NOSUPERUSER CREATEROLE NOBYPASSRLS',
            'baseline_migrations': migration_files, 'candidate': MIGRATION.name, 'checks': checks,
            'limitations': ['SQL role/auth.users fixture; no GoTrue/PostgREST or hosted verification',
                            'No lifecycle RPC or concurrency serialization implemented in Phase 2']}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--image', default='public.ecr.aws/supabase/postgres:17.6.1.063')
    parser.add_argument('--node', default='node')
    parser.add_argument('--report', type=pathlib.Path)
    args = parser.parse_args()
    lab = SchemaLab(args.image)
    try:
        lab.start()
        report = run(lab, args.node)
        if args.report:
            args.report.parent.mkdir(parents=True, exist_ok=True)
            args.report.write_text(json.dumps(report, indent=2) + '\n', encoding='utf-8')
        print(f"PASS: {len(report['checks'])} schema/security check groups", flush=True)
    finally:
        lab.stop()


if __name__ == '__main__':
    main()
