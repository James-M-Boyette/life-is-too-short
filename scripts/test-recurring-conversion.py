"""Inactive conversion RPC tests; disposable local PostgreSQL only, no secrets.

Reuses the Phase 2 role/Auth fixture, then installs the candidate unchanged.
Temporary authenticated EXECUTE exists ONLY in this disposable test database.
"""
import argparse
import concurrent.futures
import importlib.util
import json
import pathlib
import subprocess
import sys
import uuid

sys.dont_write_bytecode = True
ROOT = pathlib.Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('schema_tests', ROOT / 'scripts/test-recurring-schema.py')
s = importlib.util.module_from_spec(spec)
spec.loader.exec_module(s)
MIGRATION = ROOT / 'supabase/migrations/20261203010000_add_recurring_task_conversion.sql'
EMERGENCY_STOP_MIGRATION = ROOT / 'supabase/migrations/20261216000000_add_recurring_conversion_emergency_stop.sql'
RPC = 'public.convert_task_to_recurring(uuid,uuid,timestamptz,jsonb)'
A, B = s.A, s.B


def literal(value):
    return "'" + str(value).replace("'", "''") + "'"


def run(lab, node):
    baseline = s.run(lab, node)
    admin = lab.connect()
    def fixture_admin(sql):
        return lab.docker('exec', '-i', lab.container, 'psql', '-XqAt', '-v', 'ON_ERROR_STOP=1',
                          '-U', 'fixture_admin', '-d', 'hierarchy', input=sql)
    installed = lab.raw('hierarchy', MIGRATION.read_text(encoding='utf-8'), check=False)
    assert installed.returncode == 0, installed.stdout
    installed = lab.raw('hierarchy', EMERGENCY_STOP_MIGRATION.read_text(encoding='utf-8'), check=False)
    assert installed.returncode == 0, installed.stdout
    checks = []

    def passed(name):
        checks.append(name)
        print('PASS: ' + name, flush=True)

    admin.execute(f"INSERT INTO auth.users VALUES ('{A}')")
    user = lab.connect(role='authenticated', owner=A)
    other = lab.connect(role='authenticated', owner=B)
    anon = lab.connect(role='anon')
    anon.execute("SET request.jwt.claim.sub = ''")
    service = lab.connect(role='service_role')
    counter = 30000

    def ident():
        nonlocal counter
        counter += 1
        return str(uuid.UUID(int=counter))

    def task(owner=A, date='2040-01-31', **changes):
        task_id = ident()
        data = dict(id=task_id, user_id=owner, title='Original title', description='**Markdown**',
                    planned_date=date, due_date='2040-02-09', due_at='2040-03-01T12:00:00Z', project_position=1024, planned_position=2048)
        data.update(changes)
        columns = ','.join(data)
        values = ','.join('NULL' if v is None else literal(v) for v in data.values())
        admin.execute(f'INSERT INTO public.tasks({columns}) VALUES ({values})')
        return task_id

    def expected(task_id):
        return admin.scalar(f"SELECT updated_at::text FROM public.tasks WHERE id='{task_id}'")

    def rule(**changes):
        data = dict(mode='fixed', frequency='month', interval=1, anchor_date='2040-01-31',
                    date_field='planned_date', timezone='America/New_York', unfinished_policy='replace')
        data.update(changes)
        return data

    def call(task_id, request=None, definition=None, version=None):
        request = request or ident()
        definition = rule() if definition is None else definition
        version = expected(task_id) if version is None else version
        return f"SELECT public.convert_task_to_recurring('{task_id}','{request}',{literal(version)}::timestamptz,{literal(json.dumps(definition))}::jsonb)"

    def convert(task_id, **kwargs):
        return json.loads(user.scalar(call(task_id, **kwargs)))

    def error(sql, state='22023', connection=user):
        return s.h.expect_error(connection, sql, state)

    first = task()
    denied = call(first)
    for role, connection in [('authenticated', user), ('anon', anon), ('service_role', service)]:
        assert admin.scalar(f"SELECT NOT has_function_privilege('{role}','{RPC}','EXECUTE')") == 't'
        assert admin.scalar(f"SELECT NOT pg_has_role('{role}','recurrence_converter','SET') AND NOT pg_has_role('{role}','recurrence_converter','USAGE')") == 't'
        error(denied, '42501', connection)
    assert admin.scalar("SELECT NOT rolsuper AND NOT rolcanlogin AND NOT rolbypassrls AND NOT rolcreaterole AND NOT rolcreatedb FROM pg_roles WHERE rolname='recurrence_converter'") == 't'
    assert admin.scalar("SELECT NOT pg_has_role('postgres','recurrence_converter','SET') AND NOT pg_has_role('postgres','recurrence_converter','USAGE')") == 't'
    assert admin.scalar(f"SELECT prosecdef AND proowner='recurrence_converter'::regrole AND proconfig @> ARRAY['search_path=\"\"','row_security=on'] FROM pg_proc WHERE oid='{RPC}'::regprocedure") == 't'
    for privilege in ['INSERT', 'DELETE', 'TRUNCATE', 'TRIGGER']:
        assert admin.scalar(f"SELECT NOT has_table_privilege('recurrence_converter','public.tasks','{privilege}')") == 't'
    for column in ['is_done','status','title','user_id','generated_from_task_id']:
        assert admin.scalar(f"SELECT NOT has_column_privilege('recurrence_converter','public.tasks','{column}','UPDATE')") == 't'
    assert admin.scalar("SELECT NOT has_schema_privilege('recurrence_converter','public','CREATE')") == 't'
    assert admin.scalar("SELECT NOT has_schema_privilege('recurrence_converter','recurrence_private','CREATE')") == 't'
    assert admin.scalar("SELECT NOT has_schema_privilege('recurrence_converter','auth','USAGE')") == 't'
    assert admin.scalar("SELECT prosecdef AND pronargs=0 AND proowner='postgres'::regrole AND proconfig @> ARRAY['search_path=\"\"'] FROM pg_proc WHERE oid='recurrence_private.request_owner()'::regprocedure") == 't'
    fixture_admin("CREATE SCHEMA conversion_default_probe AUTHORIZATION recurrence_converter; GRANT USAGE ON SCHEMA conversion_default_probe TO postgres; SET ROLE recurrence_converter; CREATE FUNCTION conversion_default_probe.example() RETURNS integer LANGUAGE sql AS $$ SELECT 1 $$; RESET ROLE;")
    for role in ['authenticated','anon','service_role']:
        assert admin.scalar(f"SELECT NOT has_function_privilege('{role}','conversion_default_probe.example()','EXECUTE')") == 't'
        for function in ['fixed_slot_date(date,text,integer,smallint[],bigint,date)',
                         'next_conversion_slot(public.recurring_rule_versions,timestamptz)', 'request_owner()']:
            assert admin.scalar(f"SELECT NOT has_function_privilege('{role}','recurrence_private.{function}','EXECUTE')") == 't'
    fixture_admin('DROP SCHEMA conversion_default_probe CASCADE;')
    passed('unchanged migration installs non-superuser; helper rights bounded and committed API EXECUTE closed')

    fixture_admin(f'GRANT EXECUTE ON FUNCTION {RPC} TO authenticated')
    assert admin.scalar("SELECT count(*) FROM recurrence_private.conversion_controls") == '0'
    assert admin.scalar("SELECT tgenabled='O' FROM pg_trigger WHERE tgname='recurring_series_conversion_control'") == 't'
    assert admin.scalar("SELECT has_table_privilege('recurrence_converter','recurrence_private.conversion_controls','SELECT')") == 't'
    for role in ['anon', 'authenticated', 'service_role']:
        assert admin.scalar(f"SELECT NOT has_table_privilege('{role}','recurrence_private.conversion_controls','SELECT') AND NOT has_table_privilege('{role}','recurrence_private.conversion_controls','INSERT') AND NOT has_table_privilege('{role}','recurrence_private.conversion_controls','UPDATE') AND NOT has_table_privilege('{role}','recurrence_private.conversion_controls','DELETE')") == 't'
    error(call(first), '55000')
    assert admin.scalar(f"SELECT recurring_series_id IS NULL FROM public.tasks WHERE id='{first}'") == 't'
    fixture_admin(f"INSERT INTO recurrence_private.conversion_controls(singleton,enabled) VALUES (true,true)")
    request = ident()
    version = expected(first)
    result = convert(first, request=request, version=version)
    row = json.loads(admin.scalar(f"SELECT to_jsonb(t) FROM public.tasks t WHERE id='{first}'"))
    assert row['id'] == first and row['title'] == 'Original title' and row['description'] == '**Markdown**'
    assert row['planned_date'] == '2040-01-31' and row['due_date'] == '2040-02-09'
    assert row['project_position'] == 1024 and row['planned_position'] == 2048
    assert user.scalar(f"SELECT due_at=TIMESTAMPTZ '2040-03-01T12:00Z' FROM public.tasks WHERE id='{first}'") == 't'
    assert row['recurrence_index'] == 0 and row['recurrence_revision'] == 1
    assert row['original_expires_on'] == '2040-02-29' and row['completed_at'] is None
    assert result['task_id'] == first and result['refresh_required'] and 'title' not in result
    assert admin.scalar(f"SELECT next_work_at=TIMESTAMPTZ '2040-02-29T05:00Z' AND generation_revision=1 AND last_generated_index=0 FROM public.recurring_series WHERE id='{result['series_id']}'") == 't'
    assert admin.scalar(f"SELECT count(*) FROM public.recurring_rule_versions WHERE series_id='{result['series_id']}'") == '1'
    user.execute(f"UPDATE public.tasks SET title='Newer content' WHERE id='{first}'")
    retry = convert(first, request=request, version=version)
    assert retry['series_id'] == result['series_id'] and retry['rule_id'] == result['rule_id']
    assert retry['current_task_revision'] > result['current_task_revision']
    fixture_admin('DELETE FROM recurrence_private.conversion_controls WHERE singleton=true')
    replay_while_disabled = convert(first, request=request, version=version)
    assert replay_while_disabled['series_id'] == result['series_id']
    blocked_after_stop = task()
    error(call(blocked_after_stop), '55000')
    assert user.scalar(f"SELECT recurring_series_id IS NULL FROM public.tasks WHERE id='{blocked_after_stop}'") == 't'
    assert user.scalar(f"SELECT count(*) FROM public.recurring_series WHERE id='{result['series_id']}") == '1'
    error('SELECT * FROM recurrence_private.conversion_controls', '42501')
    fixture_admin('INSERT INTO recurrence_private.conversion_controls(singleton,enabled) VALUES (true,true)')
    error(call(first, request=request, version=version, definition=rule(interval=2)))
    error(call(first), '23514')
    error(call(task(), request=request, version=version))
    passed('same UUID/content/companion/order retained; canonical retry returns current revisions, not stale content')
    passed('server conversion stop denies new authenticated calls, preserves receipt replay and keeps controls private')

    due_task = task()
    due = convert(due_task, definition=rule(date_field='due_date', anchor_date='2040-02-29', frequency='year'))
    assert user.scalar(f"SELECT due_date='2040-02-29' AND planned_date='2040-01-31' AND original_expires_on='2041-02-28' FROM public.tasks WHERE id='{due_task}'") == 't'
    for definition in [rule(unfinished_policy='keep'), rule(mode='after_completion', unfinished_policy=None)]:
        target = task()
        response = convert(target, definition=definition)
        assert user.scalar(f"SELECT original_expires_at IS NULL AND recurrence_policy IS NOT DISTINCT FROM {('NULL' if definition['unfinished_policy'] is None else literal('keep'))} FROM public.tasks WHERE id='{target}'") == 't'
        if definition['mode'] == 'after_completion':
            assert admin.scalar(f"SELECT advancing_task_id='{target}' AND next_work_at IS NULL FROM public.recurring_series WHERE id='{response['series_id']}'") == 't'
    weekly = rule(frequency='week', anchor_date='2040-01-02', weekdays=[3,1], interval=2)
    target = task()
    canonical_request, canonical_version = ident(), expected(target)
    convert(target, request=canonical_request, version=canonical_version, definition=weekly)
    convert(target, request=canonical_request, version=canonical_version, definition={**weekly,'weekdays':[1,3]})
    convert(target, request=canonical_request, version=canonical_version, definition={**weekly,'weekdays':[1.0,3.0],'interval':2.0})
    passed('Due/Planned, retained month/leap anchors, Keep/Replace, completion mode and canonical weekly selection')

    overdue = task(date='2000-01-01')
    response = convert(overdue, definition=rule(anchor_date='2000-01-01', frequency='day', interval=3))
    assert admin.scalar(f"SELECT count(*) FROM public.tasks WHERE recurring_series_id='{response['series_id']}'") == '1'
    assert admin.scalar(f"SELECT t.original_expires_at > r.generation_from AND s.next_work_at=t.original_expires_at AND s.last_generated_index=0 AND s.reconciled_through=r.generation_from FROM public.tasks t JOIN public.recurring_series s ON s.id=t.recurring_series_id JOIN public.recurring_rule_versions r ON r.id=t.recurrence_rule_id WHERE t.id='{overdue}'") == 't'
    ended = task(date='2000-01-01')
    convert(ended, definition=rule(anchor_date='2000-01-01', end_date='2000-01-01', frequency='day'))
    assert user.scalar(f"SELECT original_expires_at IS NULL FROM public.tasks WHERE id='{ended}'") == 't'
    passed('overdue bootstrap creates no historical backlog and freezes the first future boundary; inclusive final slot stays open')

    invalid = [rule(interval=0), rule(interval=1.5), rule(frequency='hour'),rule(mode='bad'),rule(date_field='due_at'),
               rule(timezone='EST'),rule(timezone='Mars/Olympus'),rule(anchor_date='2040-02-30'),rule(end_date='2039-01-01'),
               rule(frequency='week',weekdays=[2],anchor_date='2040-01-02'),rule(frequency='week',weekdays=[1,1]),
               rule(frequency='week',weekdays=[]),rule(weekdays=[1]),rule(user_id=B),rule(recurrence_index=99)]
    for definition in invalid:
        target = task()
        try:
            user.execute(call(target, definition=definition))
        except s.h.SqlError as failure:
            assert failure.state in ('22023','22008','23514'), failure
        else:
            raise AssertionError('Invalid rule accepted')
        assert user.scalar(f"SELECT recurring_series_id IS NULL FROM public.tasks WHERE id='{target}'") == 't'
    error(call(task(), definition=rule(anchor_date='2011-12-30',timezone='Pacific/Apia')), '23514')
    target = task()
    error(call(target, version='2000-01-01T00:00:00Z'), 'PT409')
    user.execute(f"UPDATE public.tasks SET is_done=true,status='done' WHERE id='{target}'")
    error(call(target), '23514')
    foreign = task(owner=B)
    error(call(foreign), '42501')
    error(call(first), '42501', other)
    anonymous_sql = call(task())
    fixture_admin(f'GRANT EXECUTE ON FUNCTION {RPC} TO anon')
    error(anonymous_sql, '42501', anon)
    fixture_admin(f'REVOKE EXECUTE ON FUNCTION {RPC} FROM anon')
    error(f"UPDATE public.tasks SET recurrence_revision=99 WHERE id='{first}'", '42501')
    user.execute("SET request.recurrence_trusted = 'true'")
    error(f"UPDATE public.tasks SET recurrence_revision=99 WHERE id='{first}'", '42501')
    error(f"UPDATE public.tasks SET is_done=true,status='done' WHERE id='{first}'", '42501')
    error(f"DELETE FROM public.tasks WHERE id='{first}'", '23514')
    error(f"UPDATE public.tasks SET original_scheduled_date='2040-01-30' WHERE id='{first}'", '23514', admin)
    passed('invalid rules/boundaries, stale token, completed task, cross-account/anonymous calls and direct forgery denied')

    def concurrent_conversion(same_request, isolation):
        target = task()
        before_series = int(admin.scalar(f"SELECT count(*) FROM public.recurring_series WHERE user_id='{A}'"))
        before_rules = int(admin.scalar(f"SELECT count(*) FROM public.recurring_rule_versions WHERE user_id='{A}'"))
        token = expected(target)
        one, two = lab.connect(role='authenticated', owner=A), lab.connect(role='authenticated', owner=A)
        request_one = ident()
        one.execute(f'BEGIN ISOLATION LEVEL {isolation}')
        two.execute(f'BEGIN ISOLATION LEVEL {isolation}')
        first_response = json.loads(one.scalar(call(target, request=request_one, version=token)))
        with concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
            pending = pool.submit(two.scalar, call(target, request=request_one if same_request else ident(), version=token))
            lab.blocked(two,one)
            one.execute('COMMIT')
            if same_request and isolation == 'READ COMMITTED':
                assert json.loads(pending.result(timeout=10))['series_id'] == first_response['series_id']
                two.execute('COMMIT')
            else:
                try: pending.result(timeout=10)
                except s.h.SqlError as failure:
                    assert failure.state == ('23514' if isolation == 'READ COMMITTED' else '40001')
                else: raise AssertionError('Second conversion succeeded')
                two.execute('ROLLBACK')
        assert admin.scalar(f"SELECT count(*) FROM public.tasks WHERE id='{target}'") == '1'
        assert admin.scalar(f"SELECT count(*) FROM recurrence_private.action_receipts WHERE task_id='{target}'") == '1'
        assert int(admin.scalar(f"SELECT count(*) FROM public.recurring_series WHERE user_id='{A}'")) == before_series + 1
        assert int(admin.scalar(f"SELECT count(*) FROM public.recurring_rule_versions WHERE user_id='{A}'")) == before_rules + 1

    for isolation in ['READ COMMITTED', 'REPEATABLE READ', 'SERIALIZABLE']:
        concurrent_conversion(True, isolation)
        concurrent_conversion(False, isolation)
    passed('simultaneous same/different request conversion at all three isolation levels produces one series and receipt')

    for operation in ['edit','complete','delete']:
        for conversion_first in [False,True]:
            target = task()
            token = expected(target)
            converter = lab.connect(role='authenticated',owner=A)
            ordinary = lab.connect(role='authenticated',owner=A)
            mutation = {'edit':f"UPDATE public.tasks SET title='Concurrent edit' WHERE id='{target}'",
                        'complete':f"UPDATE public.tasks SET is_done=true,status='done' WHERE id='{target}'",
                        'delete':f"DELETE FROM public.tasks WHERE id='{target}'"}[operation]
            first_connection, second_connection = (converter,ordinary) if conversion_first else (ordinary,converter)
            first_sql, second_sql = (call(target,version=token),mutation) if conversion_first else (mutation,call(target,version=token))
            first_connection.execute('BEGIN')
            first_connection.execute(first_sql)
            with concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
                pending = pool.submit(second_connection.execute,second_sql)
                lab.blocked(second_connection,first_connection)
                first_connection.execute('COMMIT')
                if conversion_first and operation=='edit':
                    pending.result(timeout=10)
                    assert user.scalar(f"SELECT title='Concurrent edit' AND recurring_series_id IS NOT NULL FROM public.tasks WHERE id='{target}'") == 't'
                else:
                    try: pending.result(timeout=10)
                    except s.h.SqlError as failure:
                        assert failure.state == ({'edit':'PT409','complete':'23514','delete':'42501'}[operation] if not conversion_first else {'complete':'42501','delete':'23514'}[operation]), failure
                    else: raise AssertionError('Conflicting operation unexpectedly succeeded')
    passed('ordinary edit/complete/delete interleavings in both orders preserve complete committed state')

    for conversion_first in [False, True]:
        parent = ident()
        user.execute(f"INSERT INTO public.projects(id,user_id,name) VALUES ('{parent}','{A}','Race project')")
        target = task(project_id=parent)
        token = expected(target)
        converting, deleting = lab.connect(role='authenticated',owner=A), lab.connect(role='authenticated',owner=A)
        conversion_sql = call(target,version=token)
        deletion_sql = f"SELECT public.delete_project('{parent}')"
        one, two = (converting,deleting) if conversion_first else (deleting,converting)
        first_sql, second_sql = (conversion_sql,deletion_sql) if conversion_first else (deletion_sql,conversion_sql)
        one.execute('BEGIN')
        one.execute(first_sql)
        with concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
            pending = pool.submit(two.execute,second_sql)
            lab.blocked(two,one)
            one.execute('COMMIT')
            if conversion_first:
                pending.result(timeout=10)
            else:
                try: pending.result(timeout=10)
                except s.h.SqlError as failure: assert failure.state in ('PT409','40001')
                else: raise AssertionError('Conversion accepted a stale project snapshot')
        assert user.scalar(f"SELECT project_id IS NULL FROM public.tasks WHERE id='{target}'") == 't'
    passed('conversion and existing project deletion in both committed orders retain task identity and Inbox semantics')

    # A test-only trigger injects a failure after the new series and rule exist.
    admin.execute("CREATE FUNCTION recurrence_private.test_conversion_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.recurring_series_id IS NOT NULL AND OLD.recurring_series_id IS NULL THEN RAISE EXCEPTION 'Injected failure' USING ERRCODE='P0001'; END IF; RETURN NEW; END $$")
    admin.execute('CREATE TRIGGER zz_test_conversion_failure BEFORE UPDATE ON public.tasks FOR EACH ROW EXECUTE FUNCTION recurrence_private.test_conversion_failure()')
    target = task()
    before = admin.scalar('SELECT count(*) FROM public.recurring_series')
    task_before = admin.scalar(f"SELECT to_jsonb(t) FROM public.tasks t WHERE id='{target}'")
    rules_before = admin.scalar('SELECT count(*) FROM public.recurring_rule_versions')
    error(call(target), 'P0001')
    assert admin.scalar('SELECT count(*) FROM public.recurring_series') == before
    assert admin.scalar('SELECT count(*) FROM public.recurring_rule_versions') == rules_before
    assert admin.scalar(f"SELECT to_jsonb(t) FROM public.tasks t WHERE id='{target}'") == task_before
    assert user.scalar(f"SELECT recurring_series_id IS NULL FROM public.tasks WHERE id='{target}'") == 't'
    assert admin.scalar(f"SELECT count(*) FROM recurrence_private.action_receipts WHERE task_id='{target}'") == '0'
    admin.execute('DROP TRIGGER zz_test_conversion_failure ON public.tasks')
    admin.execute('DROP FUNCTION recurrence_private.test_conversion_failure()')
    passed('injected failure after series/rule creation rolls back all conversion writes')

    javascript = """import {pathToFileURL} from 'node:url';
      const g=await import(pathToFileURL(process.cwd()+'/src/app/features/tasks/recurrence/recurrence-date.golden.ts'));
      console.log(JSON.stringify(g.fixedGoldenCases));"""
    evaluated = subprocess.run([node,'--input-type=module','-'],input=javascript,cwd=ROOT,text=True,encoding='utf-8',capture_output=True,check=True)
    for case in json.loads(evaluated.stdout):
        definition = case['rule']
        days = 'NULL' if 'weekdays' not in definition else f"ARRAY[{','.join(map(str,definition['weekdays']))}]::smallint[]"
        ending = 'NULL' if not definition.get('endDate') else literal(definition['endDate'])+'::date'
        actual = admin.scalar(f"SELECT coalesce(recurrence_private.fixed_slot_date('{definition['anchorDate']}','{definition['frequency']}',{definition['interval']},{days},{case['index']},{ending})::text,'null')")
        assert actual == (case['date'] or 'null'), case['name']
    passed('installed indexed calendar evaluator agrees with all 22 shared fixed-schedule goldens')

    for cutoff, expected_date in [('2026-11-01T04:30Z','2026-11-01'),
                                  ('2026-11-01T05:00Z','2026-11-02'),
                                  ('2026-11-01T05:30Z','2026-11-02')]:
        definition = dict(anchor_date='2026-10-31',frequency='day',interval=1,timezone='America/Havana')
        record = f"jsonb_populate_record(NULL::public.recurring_rule_versions,{literal(json.dumps(definition))}::jsonb)"
        assert admin.scalar(f"SELECT scheduled_date FROM recurrence_private.next_conversion_slot({record},'{cutoff}')") == expected_date
    passed('bootstrap compares actual folded-midnight instants and advances at the exact boundary')

    project, child = ident(), ident()
    user.execute(f"INSERT INTO public.projects(id,user_id,name) VALUES ('{project}','{A}','Parent')")
    user.execute(f"INSERT INTO public.projects(id,user_id,name,parent_project_id) VALUES ('{child}','{A}','Child','{project}')")
    target = task(project_id=project)
    converted = convert(target)
    error(f"SELECT public.delete_project('{project}')",'P0001',other)
    user.execute(f"SELECT public.delete_project('{project}')")
    assert user.scalar(f"SELECT project_id IS NULL FROM public.tasks WHERE id='{target}'") == 't'
    assert user.scalar(f"SELECT template_project_id IS NULL FROM public.recurring_series WHERE id='{converted['series_id']}'") == 't'
    assert user.scalar(f"SELECT parent_project_id IS NULL FROM public.projects WHERE id='{child}'") == 't'
    ordinary = task()
    user.execute(f"UPDATE public.tasks SET is_done=true,status='done' WHERE id='{ordinary}'")
    assert user.scalar(f"SELECT completed_at IS NOT NULL FROM public.tasks WHERE id='{ordinary}'") == 't'
    user.execute(f"UPDATE public.tasks SET is_done=false,status='todo' WHERE id='{ordinary}'")
    user.execute(f"DELETE FROM public.tasks WHERE id='{ordinary}'")
    lab.docker('exec','-i',lab.container,'psql','-XqAt','-v','ON_ERROR_STOP=1','-U','fixture_admin','-d','hierarchy',input=f"DELETE FROM auth.users WHERE id='{A}'")
    for table in ['public.tasks','public.recurring_series','public.recurring_rule_versions','recurrence_private.action_receipts']:
        assert admin.scalar(f"SELECT count(*) FROM {table} WHERE user_id='{A}'") == '0'
    fixture_admin(f'REVOKE EXECUTE ON FUNCTION {RPC} FROM authenticated')
    assert admin.scalar(f"SELECT NOT has_function_privilege('authenticated','{RPC}','EXECUTE')") == 't'
    passed('project deletion/account cleanup and one-off completion/restoration/delete retained; activation grant removed')
    return {'postgres':lab.version,'phase2_groups':len(baseline['checks']),'checks':checks,
            'limits':['Role/Auth-table fixture; separate local Supabase smoke covers native services',
                      'No hosted installation, UI, lifecycle API or worker activated']}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--node',default='node')
    parser.add_argument('--image',default='public.ecr.aws/supabase/postgres:17.11.0.004')
    parser.add_argument('--report',type=pathlib.Path)
    args = parser.parse_args()
    lab = s.SchemaLab(args.image)
    try:
        lab.start()
        report = run(lab,args.node)
        if args.report:
            args.report.parent.mkdir(parents=True,exist_ok=True)
            args.report.write_text(json.dumps(report,indent=2)+'\n',encoding='utf-8')
        print(f"PASS: {len(report['checks'])} conversion groups plus {report['phase2_groups']} Phase 2 groups",flush=True)
    finally:
        lab.stop()


if __name__ == '__main__':
    main()
