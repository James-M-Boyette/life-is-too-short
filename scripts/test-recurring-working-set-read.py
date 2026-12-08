"""Focused disposable PostgreSQL acceptance for the coherent recurrence read."""
import importlib.util
import json
import pathlib
import sys
import time
import uuid

ROOT = pathlib.Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('resume', ROOT / 'scripts/test-recurring-completion-resume.py')
resume = importlib.util.module_from_spec(spec)
spec.loader.exec_module(resume)
h = resume.e.b.s
A, B = resume.A, resume.B
MIGRATION = ROOT / 'supabase/migrations/20261207010000_add_recurring_working_set_read.sql'
RPC = 'public.read_recurring_task_working_set(date,date,uuid,integer)'


def run(image='public.ecr.aws/supabase/postgres:17.11.0.004', report=None):
    lab = h.SchemaLab(image)
    results = []

    def passed(name):
        results.append(name)
        print('PASS: ' + name, flush=True)

    try:
        lab.start()
        resume.install_final(lab)
        installed = lab.raw('hierarchy', MIGRATION.read_text(encoding='utf-8'), check=False)
        assert installed.returncode == 0, installed.stdout
        for connection in lab.connections:
            if connection is not lab.admin:
                connection.close()
        admin = lab.connect()
        fixture = lambda sql: lab.docker('exec', '-i', lab.container, 'psql', '-XqAt', '-v',
            'ON_ERROR_STOP=1', '-U', 'fixture_admin', '-d', 'hierarchy', input=sql, check=True).stdout.strip()
        fixture(f"INSERT INTO auth.users VALUES ('{A}'),('{B}') ON CONFLICT DO NOTHING")

        assert admin.scalar(f"SELECT prosecdef='f' AND provolatile='s' AND proconfig @> ARRAY['search_path=\"\"','row_security=on'] FROM pg_proc WHERE oid='{RPC}'::regprocedure") == 't'
        for role in ('PUBLIC', 'anon', 'authenticated', 'service_role'):
            if role == 'PUBLIC':
                assert admin.scalar(f"SELECT NOT has_function_privilege('public','{RPC}','EXECUTE')") == 't'
            else:
                assert admin.scalar(f"SELECT NOT has_function_privilege('{role}','{RPC}','EXECUTE')") == 't'
        passed('SECURITY INVOKER, stable snapshot, locked search path/RLS, and all default execution grants closed')

        fixture(f"GRANT EXECUTE ON FUNCTION {RPC} TO authenticated")
        owner = lab.connect(role='authenticated', owner=A)
        other = lab.connect(role='authenticated', owner=B)
        anonymous = lab.connect(role='anon')
        anonymous.execute("SET request.jwt.claim.sub=''")
        owner.execute(f"INSERT INTO public.tasks(user_id,title,planned_date) VALUES ('{A}','ordinary A','2040-01-10')")
        other.execute(f"INSERT INTO public.tasks(user_id,title,planned_date) VALUES ('{B}','ordinary B','2040-01-10')")
        payload = lambda connection, after='NULL', size=50: json.loads(connection.scalar(
            f"SELECT public.read_recurring_task_working_set('2040-01-01','2040-03-30',{after},{size})"))
        first = payload(owner)
        assert first['complete'] is True and first['task_count'] == 1
        assert first['tasks'][0]['title'] == 'ordinary A' and first['owner_id'] == A
        assert payload(other)['tasks'][0]['title'] == 'ordinary B'
        try:
            payload(anonymous)
            raise AssertionError('anonymous read unexpectedly succeeded')
        except Exception as error:
            assert error.state == '42501'
        for args, state in [("'2040-01-01','2040-04-01',NULL,50", '22023'),
                            ("'infinity','infinity',NULL,50", '22023'),
                            ("'2040-01-01','2040-01-01',NULL,101", '22023')]:
            try:
                owner.scalar(f"SELECT public.read_recurring_task_working_set({args})")
                raise AssertionError('invalid input unexpectedly succeeded')
            except Exception as error:
                assert error.state == state
        assert admin.scalar(f"SELECT count(*) FROM public.tasks WHERE user_id='{A}'") == '1'
        passed('ordinary working set is complete and owner-scoped; anonymous and invalid horizon/page inputs fail; read is non-mutating')

        # Stress complete-response behavior with increasing series, rule-history,
        # and archived-slot volume. Fixtures are synthetic and disposable.
        measurements = []
        for task_count, series_count, versions_per_series, archived_count in (
            (100, 1, 2, 0), (1000, 10, 5, 100), (5000, 60, 10, 1200)
        ):
            owner_id = str(uuid.uuid5(uuid.NAMESPACE_URL, f'working-set-{task_count}'))
            archived_per_series = archived_count // series_count
            seed = f"""
                INSERT INTO auth.users VALUES ('{owner_id}') ON CONFLICT DO NOTHING;
                INSERT INTO public.tasks(user_id,title,planned_date)
                    SELECT '{owner_id}', 'benchmark '||g, '2040-01-01' FROM generate_series(1,{task_count}) g;
                ALTER TABLE public.tasks DISABLE TRIGGER ALL;
                BEGIN;
                SET CONSTRAINTS ALL DEFERRED;
                DO $seed$
                DECLARE sid uuid; rid uuid; rule_ids uuid[]; i integer; j integer; k integer;
                BEGIN
                    FOR i IN 1..{series_count} LOOP
                        sid := gen_random_uuid();
                        rule_ids := array_fill(NULL::uuid, ARRAY[{versions_per_series}]);
                        FOR j IN 1..{versions_per_series} LOOP rule_ids[j] := gen_random_uuid(); END LOOP;
                        INSERT INTO public.recurring_series(id,user_id,state,mode,template_title,current_rule_id)
                            VALUES(sid,'{owner_id}','active','fixed','Synthetic read benchmark',rule_ids[{versions_per_series}]);
                        FOR j IN 1..{versions_per_series} LOOP
                            INSERT INTO public.recurring_rule_versions(id,user_id,series_id,mode,version_no,frequency,interval,
                                anchor_date,date_field,timezone,unfinished_policy,generation_from,generation_until)
                            VALUES(rule_ids[j],'{owner_id}',sid,'fixed',j,'day',1,'2040-01-01','planned_date','UTC','replace',
                                timestamptz '2030-01-01' + j * interval '1 year',
                                CASE WHEN j < {versions_per_series} THEN timestamptz '2030-01-01' + (j+1) * interval '1 year' - interval '1 millisecond' ELSE NULL END);
                        END LOOP;
                        FOR k IN 1..{archived_per_series} LOOP
                            INSERT INTO public.tasks(id,user_id,title,status,recurring_series_id,recurrence_rule_id,recurrence_index,
                                original_scheduled_date,original_available_at,keep_outstanding_override,recurrence_outcome,
                                outcome_effective_at,outcome_recorded_at,recurrence_revision,recurrence_calendar_anchor_date)
                            VALUES(gen_random_uuid(),'{owner_id}','Synthetic archived slot','cancelled',sid,rule_ids[1],k,
                                date '2040-01-01' + (k % 90),(date '2040-01-01' + (k % 90))::timestamp AT TIME ZONE 'UTC',false,'skipped',
                                clock_timestamp(),clock_timestamp(),1,'2040-01-01');
                        END LOOP;
                    END LOOP;
                END $seed$;
                COMMIT;
                ALTER TABLE public.tasks ENABLE TRIGGER ALL;
            """
            fixture(seed)
            admin.execute('ANALYZE public.tasks; ANALYZE public.recurring_series; ANALYZE public.recurring_rule_versions')
            admin.execute(f"SELECT set_config('request.jwt.claim.sub','{owner_id}',false)")
            started = time.perf_counter()
            result = admin.scalar("SELECT public.read_recurring_task_working_set('2040-01-01','2040-03-30',NULL,50)")
            elapsed_ms = round((time.perf_counter() - started) * 1000, 2)
            decoded = json.loads(result)
            assert decoded['task_count'] == task_count, f"truncated tasks for {task_count}"
            assert decoded['materialized_slot_count'] == archived_count
            returned_rule_ids = {rule['id'] for rule in decoded['rule_versions']}
            assert all(slot['rule_id'] in returned_rule_ids for slot in decoded['materialized_slots'])
            if series_count > 50:
                page = decoded['management_page']
                assert page['has_more'] and page['next_cursor']
                remainder = json.loads(admin.scalar(
                    f"SELECT public.read_recurring_task_working_set('2040-01-01','2040-03-30','{page['next_cursor']}',50)"))['management_page']
                assert len(page['series']) == 50 and len(remainder['series']) == series_count - 50
                assert remainder['has_more'] is False and remainder['next_cursor'] is None
                assert not ({row['id'] for row in page['series']} & {row['id'] for row in remainder['series']})
            measurements.append({'working_set_tasks': task_count, 'series': series_count,
                'historical_rules_per_series': versions_per_series,
                'horizon_archived_slots': archived_count,
                'response_json_characters': len(result), 'elapsed_ms': elapsed_ms})
            def plan_observation(query):
                lines = admin.execute('EXPLAIN (FORMAT TEXT) ' + query)
                return [line.strip() for line in lines if any(
                    marker in line for marker in ('Scan', 'Index Cond', 'Filter', 'Join'))]
            measurements[-1]['task_scan_plan'] = plan_observation(
                f"SELECT id FROM public.tasks WHERE user_id='{owner_id}' AND (recurrence_outcome IS NULL OR recurrence_outcome NOT IN ('missed','skipped')) ORDER BY id")
            measurements[-1]['archive_scan_plan'] = plan_observation(
                f"SELECT id FROM public.tasks WHERE user_id='{owner_id}' AND recurrence_outcome IN ('missed','skipped') AND original_scheduled_date BETWEEN '2040-01-01' AND '2040-03-30'")
            measurements[-1]['rule_window_plan'] = plan_observation(
                f"SELECT rule_row.id FROM public.recurring_series series_row JOIN public.recurring_rule_versions rule_row ON rule_row.series_id=series_row.id AND rule_row.user_id=series_row.user_id WHERE series_row.user_id='{owner_id}' AND series_row.state='active' AND series_row.mode='fixed' AND rule_row.mode='fixed' AND rule_row.generation_from<='2040-04-01' AND (rule_row.generation_until IS NULL OR rule_row.generation_until>='2039-12-31')")
            print('MEASURE: ' + json.dumps(measurements[-1]), flush=True)
        passed('100/1,000/5,000 complete working sets returned without task truncation; response size and task-scan plans measured')

        oversize_owner = str(uuid.uuid5(uuid.NAMESPACE_URL, 'working-set-response-limit'))
        fixture(f"INSERT INTO auth.users VALUES ('{oversize_owner}'); INSERT INTO public.tasks(user_id,title,planned_date) SELECT '{oversize_owner}', 'response cap fixture '||g, '2040-01-01' FROM generate_series(1,45000) g")
        admin.execute(f"SELECT set_config('request.jwt.claim.sub','{oversize_owner}',false)")
        try:
            admin.scalar("SELECT public.read_recurring_task_working_set('2040-01-01','2040-03-30',NULL,50)")
            raise AssertionError('oversize working set unexpectedly returned')
        except Exception as error:
            assert getattr(error, 'state', None) == '54000', f"Expected explicit response-size error, got {error}"
        passed('response beyond 32 MiB fails explicitly with SQLSTATE 54000; no truncated success is returned')

        if report:
            pathlib.Path(report).write_text(json.dumps({'postgres': lab.version, 'checks': results, 'measurements': measurements}, indent=2) + '\n', encoding='utf-8')
    finally:
        lab.stop()


if __name__ == '__main__':
    run(report=sys.argv[1] if len(sys.argv) > 1 else None)
