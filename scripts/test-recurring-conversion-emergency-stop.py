"""Focused PostgreSQL acceptance for the private conversion stop and receipt replay.

Uses a uniquely owned Docker network-none container, no published ports, and
synthetic account/task rows only. It does not contact Supabase Cloud.
Run: python -B scripts/test-recurring-conversion-emergency-stop.py
"""
import importlib.util
import json
import pathlib
import uuid

ROOT = pathlib.Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('conversion_tests', ROOT / 'scripts/test-recurring-conversion.py')
tests = importlib.util.module_from_spec(spec)
spec.loader.exec_module(tests)
s = tests.s
A, B = tests.A, tests.B


def literal(value):
    return "'" + str(value).replace("'", "''") + "'"


def run():
    lab = s.SchemaLab('public.ecr.aws/supabase/postgres:17.11.0.004')
    try:
        lab.start()
        s.run(lab, 'node')
        admin = lab.connect()

        def fixture_admin(statement):
            return lab.docker(
                'exec', '-i', lab.container, 'psql', '-XqAt', '-v', 'ON_ERROR_STOP=1',
                '-U', 'fixture_admin', '-d', 'hierarchy', input=statement,
            )

        migrations = [
            ROOT / 'supabase/migrations/20261203010000_add_recurring_task_conversion.sql',
            ROOT / 'supabase/migrations/20261203020000_add_recurring_task_outcomes.sql',
            ROOT / 'supabase/migrations/20261216000000_add_recurring_conversion_emergency_stop.sql',
        ]
        for migration in migrations:
            result = lab.raw('hierarchy', migration.read_text(encoding='utf-8'), check=False)
            assert result.returncode == 0, result.stdout

        admin.execute(f"INSERT INTO auth.users VALUES ('{A}')")
        user = lab.connect(role='authenticated', owner=A)
        other = lab.connect(role='authenticated', owner=B)
        counter = 54000

        def ident():
            nonlocal counter
            counter += 1
            return str(uuid.UUID(int=counter))

        def task(owner=A):
            task_id = ident()
            admin.execute(
                f"INSERT INTO public.tasks(id,user_id,title,planned_date,due_date) "
                f"VALUES ('{task_id}','{owner}','Synthetic stop test','2040-01-31','2040-02-02')"
            )
            return task_id

        def request(task_id, request_id=None):
            return {
                'task': task_id,
                'request': request_id or ident(),
                'updated': admin.scalar(f"SELECT updated_at::text FROM public.tasks WHERE id='{task_id}'"),
                'rule': {
                    'mode': 'fixed', 'frequency': 'week', 'interval': 1,
                    'weekdays': [2], 'anchor_date': '2040-01-31', 'end_date': None,
                    'date_field': 'planned_date', 'timezone': 'UTC', 'unfinished_policy': 'keep',
                },
            }

        def call(value):
            return (
                f"SELECT public.convert_task_to_recurring('{value['task']}','{value['request']}',"
                f"{literal(value['updated'])}::timestamptz,{literal(json.dumps(value['rule']))}::jsonb)"
            )

        def api_error(statement, state):
            return s.h.expect_error(user, statement, state)

        rpc = 'public.convert_task_to_recurring(uuid,uuid,timestamptz,jsonb)'
        fixture_admin(f'GRANT EXECUTE ON FUNCTION {rpc} TO authenticated')
        target = task()
        original = request(target)
        original_row = admin.scalar(f"SELECT to_jsonb(t) FROM public.tasks t WHERE id='{target}'")
        api_error(call(original), '55000')
        assert admin.scalar('SELECT count(*) FROM recurrence_private.conversion_controls') == '0'
        assert admin.scalar(f"SELECT count(*) FROM public.recurring_series WHERE user_id='{A}'") == '0'
        assert admin.scalar(f"SELECT to_jsonb(t) FROM public.tasks t WHERE id='{target}'") == original_row
        print('PASS: empty control denies an authenticated direct RPC and rolls back all conversion writes', flush=True)

        fixture_admin('INSERT INTO recurrence_private.conversion_controls(singleton,enabled) VALUES (true,true)')
        receipt = json.loads(user.scalar(call(original)))
        replay = json.loads(user.scalar(call(original)))
        assert replay['series_id'] == receipt['series_id']
        assert admin.scalar(f"SELECT count(*) FROM recurrence_private.action_receipts WHERE request_id='{original['request']}'") == '1'
        fixture_admin('DELETE FROM recurrence_private.conversion_controls WHERE singleton=true')

        replay_while_stopped = json.loads(user.scalar(call(original)))
        assert replay_while_stopped['series_id'] == receipt['series_id']
        blocked_task = task()
        api_error(call(request(blocked_task)), '55000')
        assert user.scalar(f"SELECT recurring_series_id IS NULL FROM public.tasks WHERE id='{blocked_task}'") == 't'
        assert user.scalar(f"SELECT id FROM public.recurring_series WHERE id='{receipt['series_id']}'") == receipt['series_id']
        assert user.scalar(f"SELECT count(*) FROM public.tasks WHERE user_id='{B}'") == '0'
        assert other.scalar(f"SELECT count(*) FROM public.tasks WHERE id='{target}'") == '0'
        api_error('SELECT * FROM recurrence_private.conversion_controls', '42501')
        print('PASS: stop blocks new and stale-client conversions while exact committed receipt replay and owner reads remain available', flush=True)

        fixture_admin("""GRANT recurrence_outcome_executor TO postgres WITH SET TRUE,INHERIT FALSE;
            SET ROLE recurrence_outcome_executor;
            GRANT EXECUTE ON FUNCTION public.complete_recurring_occurrence(uuid,uuid,bigint,bigint) TO authenticated;
            RESET ROLE; REVOKE recurrence_outcome_executor FROM postgres;""")
        complete_request = ident()
        completed = json.loads(user.scalar(
            f"SELECT public.complete_recurring_occurrence('{target}','{complete_request}',1,1)"
        ))
        assert completed['task_id'] == target
        assert user.scalar(f"SELECT recurrence_outcome FROM public.tasks WHERE id='{target}'") == 'completed'
        assert admin.scalar(f"SELECT count(*) FROM public.recurring_series WHERE id='{receipt['series_id']}'") == '1'
        ordinary = task()
        user.execute(f"UPDATE public.tasks SET title='Ordinary edit during stop' WHERE id='{ordinary}'")
        user.execute(f"DELETE FROM public.tasks WHERE id='{ordinary}'")
        assert admin.scalar(f"SELECT count(*) FROM public.tasks WHERE id='{ordinary}'") == '0'
        print('PASS: existing occurrence action and ordinary task edit/delete remain available during stop', flush=True)

        api_access = admin.scalar("""SELECT
            NOT has_table_privilege('anon','recurrence_private.conversion_controls','SELECT')
            AND NOT has_table_privilege('authenticated','recurrence_private.conversion_controls','SELECT')
            AND NOT has_table_privilege('service_role','recurrence_private.conversion_controls','SELECT')
            AND NOT has_table_privilege('authenticated','recurrence_private.conversion_controls','INSERT')
            AND NOT has_table_privilege('authenticated','recurrence_private.conversion_controls','UPDATE')
            AND NOT has_table_privilege('authenticated','recurrence_private.conversion_controls','DELETE')
            AND NOT pg_has_role('authenticated','recurrence_converter','SET')
            AND NOT pg_has_role('authenticated','recurrence_converter','USAGE')""")
        assert api_access == 't'
        fixture_admin('INSERT INTO recurrence_private.conversion_controls(singleton,enabled) VALUES (true,true)')
        after_reenable = task()
        reenabled_receipt = json.loads(user.scalar(call(request(after_reenable))))
        assert reenabled_receipt['task_id'] == after_reenable
        assert admin.scalar(f"SELECT count(*) FROM public.recurring_series WHERE id='{receipt['series_id']}'") == '1'
        print('PASS: API roles cannot control the stop; explicit re-enable permits a new conversion without duplicating history', flush=True)
    finally:
        lab.stop()


if __name__ == '__main__':
    run()
