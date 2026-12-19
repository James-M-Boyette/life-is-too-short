"""Focused PostgreSQL acceptance for the private conversion stop and receipt replay.

Uses a uniquely owned Docker network-none container, no published ports, and
synthetic account/task rows only. It does not contact Supabase Cloud.
Run: python -B scripts/test-recurring-conversion-emergency-stop.py
"""
import concurrent.futures
import importlib.util
import json
import pathlib
import time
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
        lock_key = '741123,20261216'

        def wait_for_blocker(waiting, blocker):
            deadline = time.monotonic() + 8
            while time.monotonic() < deadline:
                result = fixture_admin(
                    f"SELECT {blocker.pid}=ANY(pg_blocking_pids({waiting.pid}))"
                )
                if result.stdout.strip() == 't':
                    return
            raise AssertionError('Expected advisory-lock blocking relationship was not observed')

        def acquire_operator_stop(connection):
            connection.execute('BEGIN')
            connection.execute(f'SELECT pg_advisory_xact_lock({lock_key})')
            connection.execute('DELETE FROM recurrence_private.conversion_controls WHERE singleton=true')
            connection.execute('COMMIT')

        def set_control(enabled):
            connection = lab.connect()
            connection.execute('BEGIN')
            connection.execute(f'SELECT pg_advisory_xact_lock({lock_key})')
            if enabled:
                connection.execute(
                    'INSERT INTO recurrence_private.conversion_controls(singleton,enabled) '
                    'VALUES (true,true) ON CONFLICT (singleton) DO UPDATE '
                    'SET enabled=true, updated_at=clock_timestamp()'
                )
            else:
                connection.execute('DELETE FROM recurrence_private.conversion_controls WHERE singleton=true')
            connection.execute('COMMIT')

        default_probe = admin.scalar(
            "BEGIN; INSERT INTO recurrence_private.conversion_controls(singleton) VALUES (true); "
            "SELECT enabled FROM recurrence_private.conversion_controls WHERE singleton; ROLLBACK"
        )
        assert default_probe == 'f', 'the migration must default conversion availability to false'
        target = task()
        original = request(target)
        original_row = admin.scalar(f"SELECT to_jsonb(t) FROM public.tasks t WHERE id='{target}'")
        api_error(call(original), '55000')
        assert admin.scalar('SELECT count(*) FROM recurrence_private.conversion_controls') == '0'
        assert admin.scalar(f"SELECT count(*) FROM public.recurring_series WHERE user_id='{A}'") == '0'
        assert admin.scalar(f"SELECT to_jsonb(t) FROM public.tasks t WHERE id='{target}'") == original_row
        print('PASS: empty control denies an authenticated direct RPC and rolls back all conversion writes', flush=True)

        set_control(True)
        receipt = json.loads(user.scalar(call(original)))
        replay = json.loads(user.scalar(call(original)))
        assert replay['series_id'] == receipt['series_id']
        assert admin.scalar(f"SELECT count(*) FROM recurrence_private.action_receipts WHERE request_id='{original['request']}'") == '1'
        # A committed request retains receipt-first replay after the stop.
        stop_holder = lab.connect()
        stop_holder.execute('BEGIN')
        stop_holder.execute(f'SELECT pg_advisory_xact_lock({lock_key})')
        stop_holder.execute('DELETE FROM recurrence_private.conversion_controls WHERE singleton=true')
        stop_holder.execute('COMMIT')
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

        # Transactions admitted before stop retain a shared transaction lock;
        # the stop commit waits for them, giving operators a clear boundary.
        set_control(True)
        in_flight_task = task()
        in_flight = request(in_flight_task)
        in_flight_user = lab.connect(role='authenticated', owner=A)
        in_flight_user.execute('BEGIN')
        in_flight_receipt = json.loads(in_flight_user.scalar(call(in_flight)))
        assert in_flight_receipt['task_id'] == in_flight_task
        delayed_stop = lab.connect()
        with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
            stop_future = pool.submit(acquire_operator_stop, delayed_stop)
            wait_for_blocker(delayed_stop, in_flight_user)
            in_flight_user.execute('COMMIT')
            stop_future.result(timeout=10)
        assert admin.scalar(f"SELECT count(*) FROM recurrence_private.action_receipts WHERE request_id='{in_flight['request']}'") == '1'
        assert admin.scalar('SELECT count(*) FROM recurrence_private.conversion_controls') == '0'
        print('PASS: an already-admitted conversion commits before the stop transaction can commit', flush=True)

        # A conversion that reaches the shared lock during the operator stop
        # waits, then fails closed after the stop commits.
        set_control(True)
        applying_stop = lab.connect()
        applying_stop.execute('BEGIN')
        applying_stop.execute(f'SELECT pg_advisory_xact_lock({lock_key})')
        applying_stop.execute('DELETE FROM recurrence_private.conversion_controls WHERE singleton=true')
        queued_task = task()
        queued_user = lab.connect(role='authenticated', owner=A)
        queued_user.execute('BEGIN')
        with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
            conversion_future = pool.submit(queued_user.execute, call(request(queued_task)))
            wait_for_blocker(queued_user, applying_stop)
            applying_stop.execute('COMMIT')
            try:
                conversion_future.result(timeout=10)
                raise AssertionError('A conversion queued behind the committed stop unexpectedly succeeded')
            except s.h.SqlError as error:
                assert error.state == '55000', str(error)
        queued_user.execute('ROLLBACK')
        assert admin.scalar(f"SELECT recurring_series_id IS NULL FROM public.tasks WHERE id='{queued_task}'") == 't'
        assert admin.scalar('SELECT count(*) FROM recurrence_private.conversion_controls') == '0'
        print('PASS: a conversion waiting behind the stop is denied after the stop commits', flush=True)

        # Rollback after the conversion function returns discards series, task
        # linkage, and receipt together; the same request can later be retried.
        set_control(True)
        rolled_back_task = task()
        rolled_back = request(rolled_back_task)
        rollback_user = lab.connect(role='authenticated', owner=A)
        rollback_user.execute('BEGIN')
        rolled_back_receipt = json.loads(rollback_user.scalar(call(rolled_back)))
        rollback_user.execute('ROLLBACK')
        assert admin.scalar(f"SELECT count(*) FROM recurrence_private.action_receipts WHERE request_id='{rolled_back['request']}'") == '0'
        assert admin.scalar(f"SELECT recurring_series_id IS NULL FROM public.tasks WHERE id='{rolled_back_task}'") == 't'
        set_control(False)
        api_error(call(rolled_back), '55000')
        assert admin.scalar(f"SELECT count(*) FROM public.recurring_series WHERE id='{rolled_back_receipt['series_id']}'") == '0'
        print('PASS: an interrupted transaction leaves no partial receipt or conversion state', flush=True)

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
            AND NOT has_function_privilege('authenticated','recurrence_private.lock_conversion_control_shared()','EXECUTE')
            AND has_function_privilege('recurrence_converter','recurrence_private.lock_conversion_control_shared()','EXECUTE')
            AND NOT pg_has_role('authenticated','recurrence_converter','SET')
            AND NOT pg_has_role('authenticated','recurrence_converter','USAGE')""")
        assert api_access == 't'
        set_control(True)
        after_reenable = task()
        reenabled_receipt = json.loads(user.scalar(call(request(after_reenable))))
        assert reenabled_receipt['task_id'] == after_reenable
        assert admin.scalar(f"SELECT count(*) FROM public.recurring_series WHERE id='{receipt['series_id']}'") == '1'
        print('PASS: API roles cannot control the stop; explicit re-enable permits a new conversion without duplicating history', flush=True)
    finally:
        lab.stop()


if __name__ == '__main__':
    run()
