"""Isolated pg_cron acceptance for the bounded recurrence worker.

Uses a uniquely named Supabase PostgreSQL container with Docker network mode
`none`, no published ports, and SQL over `docker exec`/Unix sockets only.
It never reads local Supabase project metadata or contacts a hosted service.
Run: python scripts/test-recurring-scheduled-worker.py [--report PATH]
"""
import argparse
import importlib.util
import json
import pathlib
import re
import secrets
import subprocess
import sys
import time
import tomllib
import uuid

sys.dont_write_bytecode = True
ROOT = pathlib.Path(__file__).resolve().parents[1]
IMAGE = 'public.ecr.aws/supabase/postgres:17.11.0.004'
BASE_MIGRATION = '20261109020000_enforce_project_hierarchy_integrity.sql'
BROADCAST_MIGRATION = '20261109060000_add_private_task_broadcast.sql'
ACCEPTANCE_RUNNER = ROOT / 'scripts/recurring-tasks-local-acceptance.mjs'
OWNER = str(uuid.UUID(int=7_001))

spec = importlib.util.spec_from_file_location('hierarchy_fixture', ROOT / 'scripts/test-project-hierarchy-db.py')
h = importlib.util.module_from_spec(spec)
spec.loader.exec_module(h)


class ScheduledLab(h.Lab):
    def __init__(self, image):
        super().__init__(image)
        self.container = 'litssched-' + uuid.uuid4().hex[:12]
        self.results = []
        self.port_inspection = None

    def docker(self, *args, **kwargs):
        input_data = kwargs.pop('input', None)
        check = kwargs.pop('check', True)
        if args[:2] == ('run', '--detach'):
            args = list(args)
            args[args.index('--label') + 1] = 'life-is-too-short.disposable=scheduled-worker'
            args[args.index('--entrypoint'):args.index('--entrypoint')] = ['--user', 'postgres']
            args[-1] = (
                "mkdir -p /tmp/hierarchy-data; "
                "mkdir -p /tmp/cron-home && chmod 700 /tmp/cron-home; "
                "initdb -D /tmp/hierarchy-data --auth-local=trust --auth-host=reject -U postgres "
                "&& printf 'local all all trust\\nhost hierarchy recurrence_cron_test 127.0.0.1/32 scram-sha-256\\nhost hierarchy recurrence_cron_test ::1/128 scram-sha-256\\nhost all all 127.0.0.1/32 reject\\nhost all all ::1/128 reject\\n' "
                "> /tmp/hierarchy-data/pg_hba.conf "
                "&& exec postgres -D /tmp/hierarchy-data -c listen_addresses=localhost "
                "-c unix_socket_directories=/tmp -c deadlock_timeout=100ms "
                "-c shared_preload_libraries=pg_cron -c cron.database_name=hierarchy "
                "-c cron.host=localhost -c cron.use_background_workers=off "
                "-c cron.log_run=on"
            )
            result = self._docker(*args, input=input_data, check=check, **kwargs)
            inspected = self._docker(
                'inspect', '--format',
                '{{json .HostConfig}}|{{json .NetworkSettings.Ports}}|{{index .Config.Labels "life-is-too-short.disposable"}}',
                self.container,
            ).stdout.strip()
            host_config, published_ports, label = inspected.split('|', 2)
            host_config = json.loads(host_config)
            published_ports = json.loads(published_ports)
            if host_config.get('NetworkMode') != 'none' or host_config.get('PortBindings') or published_ports or label != 'scheduled-worker':
                self._docker('rm', '--force', self.container, check=False)
                raise RuntimeError(f'Unsafe scheduled-test container configuration: {inspected}')
            self.port_inspection = {
                'network_mode': host_config['NetworkMode'],
                'host_port_bindings': host_config.get('PortBindings') or {},
                'published_ports': published_ports,
                'owner_label': label,
            }
            return result
        return self._docker(*args, input=input_data, check=check, **kwargs)

    @staticmethod
    def _docker(*args, input=None, check=True, **kwargs):
        return subprocess.run(
            ['docker', *args], input=input, text=True, encoding='utf-8',
            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, check=check,
            timeout=30, **kwargs,
        )

    def start(self):
        if not self.image:
            raise RuntimeError('PostgreSQL image is required')
        command = (
            "mkdir -p /tmp/hierarchy-data /tmp/cron-home; chmod 700 /tmp/cron-home; "
            "initdb -D /tmp/hierarchy-data --auth-local=trust --auth-host=reject -U postgres "
            "&& printf 'local all all trust\\nhost hierarchy recurrence_cron_test 127.0.0.1/32 scram-sha-256\\nhost hierarchy recurrence_cron_test ::1/128 scram-sha-256\\nhost all all 127.0.0.1/32 reject\\nhost all all ::1/128 reject\\n' "
            "> /tmp/hierarchy-data/pg_hba.conf "
            "&& exec postgres -D /tmp/hierarchy-data -c listen_addresses=localhost "
            "-c unix_socket_directories=/tmp -c deadlock_timeout=100ms "
            "-c shared_preload_libraries=pg_cron -c cron.database_name=hierarchy "
            "-c cron.host=localhost -c cron.use_background_workers=off -c cron.log_run=on"
        )
        self.docker(
            'run', '--detach', '--rm', '--network', 'none', '--name', self.container,
            '--label', 'life-is-too-short.disposable=scheduled-worker', '--env', 'PGHOST=/tmp',
            '--env', 'HOME=/tmp/cron-home',
            '--entrypoint', '/bin/sh', self.image, '-c', command,
        )
        deadline = time.monotonic() + 30
        while time.monotonic() < deadline:
            if self.docker('exec', self.container, 'pg_isready', '-h', '/tmp', '-U', 'postgres', check=False).returncode == 0:
                break
            time.sleep(0.2)
        else:
            raise RuntimeError('Isolated PostgreSQL did not become ready')
        self.raw(
            'postgres',
            "CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; "
            "CREATE ROLE service_role NOLOGIN BYPASSRLS; CREATE ROLE authenticator LOGIN NOINHERIT; "
            "GRANT anon, authenticated, service_role TO authenticator; CREATE DATABASE hierarchy; "
            "CREATE DATABASE invalid_hierarchy; CREATE DATABASE locked_hierarchy;",
        )
        config = tomllib.loads((ROOT / 'supabase/config.toml').read_text(encoding='utf-8'))
        assert 'project_hierarchy_private' not in config['api']['schemas']
        self.bootstrap('hierarchy')
        self.bootstrap('invalid_hierarchy')
        self.bootstrap('locked_hierarchy')
        self.admin = self.connect()
        self.version = self.admin.scalar('SHOW server_version')
        assert self.version.startswith('17.'), self.version

    def bootstrap(self, database):
        self.raw(
            database,
            "CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY); "
            "CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS "
            "$$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$; "
            "GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;",
        )
        source = ACCEPTANCE_RUNNER.read_text(encoding='utf-8')
        match = re.search(r'const migrations = \[(.*?)\];', source, re.S)
        if not match:
            raise RuntimeError('Could not read the approved migration manifest')
        manifest = re.findall(r"'([^']+\.sql)'", match.group(1))
        for name in manifest[:manifest.index(BASE_MIGRATION)]:
            result = self.raw(database, (ROOT / 'supabase/migrations' / name).read_text(encoding='utf-8'), check=False)
            if result.returncode:
                raise RuntimeError(f'Predecessor migration {name} failed in {database}:\n{result.stdout}')

    def install_approved_migrations(self):
        source = ACCEPTANCE_RUNNER.read_text(encoding='utf-8')
        match = re.search(r'const migrations = \[(.*?)\];', source, re.S)
        if not match:
            raise RuntimeError('Could not read the approved migration manifest')
        manifest = re.findall(r"'([^']+\.sql)'", match.group(1))
        if manifest != sorted(manifest) or BROADCAST_MIGRATION in manifest or len(manifest) != 22:
            raise RuntimeError('Approved migration manifest changed; review before worker acceptance')
        filenames = sorted(path.name for path in (ROOT / 'supabase/migrations').glob('*.sql'))
        if any(name not in filenames for name in manifest):
            raise RuntimeError('An approved migration file is missing')
        first = manifest.index(BASE_MIGRATION)
        for name in manifest[first:]:
            result = self.raw('hierarchy', (ROOT / 'supabase/migrations' / name).read_text(encoding='utf-8'), check=False)
            if result.returncode:
                raise RuntimeError(f'Migration {name} failed:\n{result.stdout}')
        self.results.append({'check': 'approved migration manifest', 'files': len(manifest), 'broadcast_excluded': True})

    def stop(self):
        for connection in self.connections:
            connection.close()
        inspected = super().docker(
            'inspect', '--format', '{{index .Config.Labels "life-is-too-short.disposable"}}',
            self.container, check=False,
        )
        if inspected.returncode == 0:
            if inspected.stdout.strip() != 'scheduled-worker' or not self.container.startswith('litssched-'):
                raise RuntimeError('Refusing to remove a container not owned by this scheduled-worker harness')
            super().docker('rm', '--force', self.container)


def run(lab):
    if lab.port_inspection is None or lab.port_inspection['network_mode'] != 'none' or lab.port_inspection['published_ports']:
        raise RuntimeError('Worker setup cannot proceed before isolated port bindings are verified')
    assert lab.admin.scalar("SELECT current_setting('listen_addresses') = 'localhost'") == 't'
    assert lab.admin.scalar("SELECT current_setting('cron.host') = 'localhost'") == 't'
    assert lab.admin.scalar("SELECT current_setting('cron.use_background_workers') = 'off'") == 't'
    lab.raw('hierarchy', 'CREATE EXTENSION pg_cron')
    extension = lab.admin.scalar("SELECT extversion FROM pg_extension WHERE extname='pg_cron'")
    lab.results.append({
        'check': 'connection-based local pg_cron configuration',
        'version': extension,
        'cron_host': 'localhost',
        'background_workers': False,
        'listen_addresses': 'localhost',
        **lab.port_inspection,
    })
    lab.install_approved_migrations()

    admin = lab.connect()
    scheduler_password = secrets.token_urlsafe(32)
    admin.execute(
        "CREATE ROLE recurrence_cron_test LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE "
        "NOINHERIT NOREPLICATION NOBYPASSRLS PASSWORD '" + scheduler_password + "'"
    )
    admin.execute("CREATE ROLE recurrence_test_job NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS")
    admin.execute("GRANT USAGE ON SCHEMA recurrence_private TO recurrence_test_job")
    admin.execute("GRANT EXECUTE ON FUNCTION recurrence_private.run_reconciliation_batch(integer,integer) TO recurrence_test_job")
    admin.execute("GRANT recurrence_test_job TO recurrence_cron_test WITH SET TRUE, INHERIT FALSE")
    admin.execute("GRANT USAGE ON SCHEMA cron TO recurrence_cron_test")
    admin.execute("GRANT EXECUTE ON FUNCTION cron.schedule(text,text,text) TO recurrence_cron_test")
    admin.execute("GRANT EXECUTE ON FUNCTION cron.unschedule(bigint) TO recurrence_cron_test")
    assert admin.scalar("SELECT NOT rolsuper AND rolcanlogin AND NOT rolbypassrls FROM pg_roles WHERE rolname='recurrence_cron_test'") == 't'
    assert admin.scalar("SELECT NOT rolcanlogin AND NOT rolsuper AND NOT rolbypassrls FROM pg_roles WHERE rolname='recurrence_test_job'") == 't'
    assert admin.scalar("SELECT NOT has_function_privilege('recurrence_cron_test','recurrence_private.run_reconciliation_batch(integer,integer)','EXECUTE')") == 't'
    assert admin.scalar("SELECT NOT has_table_privilege('recurrence_cron_test','public.tasks','SELECT') AND NOT has_table_privilege('recurrence_cron_test','public.tasks','UPDATE')") == 't'
    assert admin.scalar("SELECT pg_has_role('recurrence_cron_test','recurrence_test_job','SET')") == 't'
    assert admin.scalar("SELECT pg_get_userbyid(proowner)='recurrence_reconciler' FROM pg_proc WHERE oid='recurrence_private.run_reconciliation_batch(integer,integer)'::regprocedure") == 't'
    assert admin.scalar(
        "SELECT bool_and(NOT has_function_privilege(rolname,'recurrence_private.run_reconciliation_batch(integer,integer)','EXECUTE') "
        "AND NOT pg_has_role(rolname,'recurrence_test_job','SET')) "
        "FROM pg_roles WHERE rolname IN ('anon','authenticated','service_role')"
    ) == 't'

    assert admin.scalar("SELECT rolpassword LIKE 'SCRAM-SHA-256$%' FROM pg_authid WHERE rolname='recurrence_cron_test'") == 't'
    assert admin.scalar("SELECT bool_and(auth_method='scram-sha-256') FROM pg_hba_file_rules WHERE database @> ARRAY['hierarchy'] AND user_name @> ARRAY['recurrence_cron_test']") == 't'
    admin.execute("CREATE SCHEMA worker_acceptance")
    admin.execute(
        "CREATE TABLE worker_acceptance.execution_identity (job_label text PRIMARY KEY, "
        "session_role name NOT NULL, effective_role name NOT NULL, client_address inet, "
        "statement_timeout text NOT NULL, lock_timeout text NOT NULL)"
    )
    admin.execute(
        "CREATE FUNCTION worker_acceptance.record_identity(p_label text) RETURNS void "
        "LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path='' AS $$ BEGIN "
        "INSERT INTO worker_acceptance.execution_identity VALUES "
        "(p_label,session_user,current_user,inet_client_addr(),current_setting('statement_timeout'),current_setting('lock_timeout')); "
        "END $$"
    )
    admin.execute("CREATE TABLE worker_acceptance.lock_probe (id integer PRIMARY KEY, value integer NOT NULL)")
    admin.execute("INSERT INTO worker_acceptance.lock_probe VALUES (1,0)")
    admin.execute("GRANT USAGE ON SCHEMA worker_acceptance TO recurrence_test_job")
    admin.execute("GRANT INSERT ON worker_acceptance.execution_identity TO recurrence_test_job")
    admin.execute("GRANT EXECUTE ON FUNCTION worker_acceptance.record_identity(text) TO recurrence_test_job")
    admin.execute("GRANT SELECT,UPDATE ON worker_acceptance.lock_probe TO recurrence_test_job")
    assert admin.scalar("SELECT has_schema_privilege('recurrence_test_job','worker_acceptance','USAGE') AND has_table_privilege('recurrence_test_job','worker_acceptance.lock_probe','UPDATE') AND has_table_privilege('recurrence_test_job','worker_acceptance.lock_probe','SELECT')") == 't'

    today = admin.scalar('SELECT current_date::text')
    fixed_series, fixed_rule, fixed_task = [str(uuid.uuid4()) for _ in range(3)]
    replace_series, replace_rule, replace_task = [str(uuid.uuid4()) for _ in range(3)]
    fixture = f"""
        BEGIN;
        INSERT INTO auth.users(id) VALUES ('{OWNER}');
        INSERT INTO public.recurring_series(id,user_id,state,mode,template_title,template_description,current_rule_id,generation_revision)
            VALUES ('{fixed_series}','{OWNER}','active','fixed','Scheduled generated occurrence','From isolated pg_cron','{fixed_rule}',1),
                   ('{replace_series}','{OWNER}','active','fixed','Scheduled expired occurrence','From isolated pg_cron','{replace_rule}',1);
        INSERT INTO public.recurring_rule_versions(id,user_id,series_id,version_no,mode,frequency,interval,anchor_date,date_field,timezone,unfinished_policy,generation_from)
            VALUES ('{fixed_rule}','{OWNER}','{fixed_series}',1,'fixed','day',1,DATE '{today}'-1,'planned_date','UTC','replace',((DATE '{today}'-1)::text||'T00:00:00Z')::timestamptz),
                   ('{replace_rule}','{OWNER}','{replace_series}',1,'fixed','day',1,DATE '{today}'-2,'planned_date','UTC','replace',((DATE '{today}'-2)::text||'T00:00:00Z')::timestamptz);
        INSERT INTO public.tasks(id,user_id,title,recurring_series_id,recurrence_rule_id,recurrence_index,original_scheduled_date,
            original_available_at,original_expires_on,original_expires_at,recurrence_policy,keep_outstanding_override,recurrence_outcome,
            recurrence_revision,recurrence_calendar_anchor_date,planned_date,status,is_done)
        VALUES ('{fixed_task}','{OWNER}','Retained predecessor','{fixed_series}','{fixed_rule}',0,DATE '{today}'-1,
            recurrence_private.resolve_boundary(DATE '{today}'-1,'UTC'),DATE '{today}',recurrence_private.resolve_boundary(DATE '{today}','UTC'),
            'replace',true,'pending',1,DATE '{today}'-1,DATE '{today}'-1,'todo',false);
        INSERT INTO public.tasks(id,user_id,title,recurring_series_id,recurrence_rule_id,recurrence_index,original_scheduled_date,
            original_available_at,original_expires_on,original_expires_at,recurrence_policy,recurrence_outcome,recurrence_revision,
            recurrence_calendar_anchor_date,planned_date,status,is_done,keep_outstanding_override)
        VALUES ('{replace_task}','{OWNER}','Expired Replace occurrence','{replace_series}','{replace_rule}',0,DATE '{today}'-2,
            recurrence_private.resolve_boundary(DATE '{today}'-2,'UTC'),DATE '{today}'-1,
            recurrence_private.resolve_boundary(DATE '{today}'-1,'UTC'),'replace','pending',1,DATE '{today}'-2,DATE '{today}'-2,'todo',false,false);
        COMMIT;
    """
    fixture_result = lab.raw('hierarchy', fixture, check=False)
    if fixture_result.returncode:
        raise RuntimeError(f'Synthetic worker fixture failed:\n{fixture_result.stdout}')

    scheduler = lab.connect()
    scheduler.execute('SET ROLE recurrence_cron_test')
    started = time.monotonic()
    external_deadline = started + 150

    def schedule(job_name, command):
        if scheduler_password in command:
            raise AssertionError('A scheduler secret must never be stored in a pg_cron command')
        command_literal = "'" + command.replace("'", "''") + "'"
        return int(scheduler.scalar(
            f"SELECT cron.schedule('{job_name}', '10 seconds', {command_literal})"
        ))

    def run_rows(job_id):
        return json.loads(admin.scalar(
            f"SELECT coalesce(json_agg(json_build_object('run_id',runid,'status',status,"
            f"'duration_seconds',extract(epoch FROM (end_time-start_time)),'return_message',return_message) ORDER BY runid),'[]') "
            f"FROM cron.job_run_details WHERE jobid={job_id}"
        ))

    def await_scheduled_status(job_id, expected, max_wait=40):
        deadline = min(external_deadline, time.monotonic() + max_wait)
        while time.monotonic() < deadline:
            lab.admin.execute('SELECT pg_sleep(0.5)')
            rows = run_rows(job_id)
            if rows:
                if len(rows) != 1:
                    raise RuntimeError(f'Expected one observed run for scheduled job {job_id}; got {rows}')
                if rows[0]['status'] in ('starting', 'running'):
                    continue
                if rows[0]['status'] != expected:
                    raise RuntimeError(f'Unexpected pg_cron run state for job {job_id}: {rows}')
                return rows[0]
        raise TimeoutError(f'Scheduled job {job_id} did not reach {expected} before its bounded deadline')

    def unschedule(job_id):
        admin.scalar(f'SELECT cron.unschedule({job_id})')

    def worker_command(job_name, identity_label=None, fail_after_worker=False):
        identity_sql = f"SELECT worker_acceptance.record_identity('{identity_label}'); " if identity_label else ''
        failure_sql = 'SELECT 1/0; ' if fail_after_worker else ''
        return (
            "BEGIN; SET LOCAL statement_timeout='10s'; SET LOCAL lock_timeout='2s'; "
            "SET LOCAL ROLE recurrence_test_job; " + identity_sql +
            "SELECT recurrence_private.run_reconciliation_batch(10,4); " + failure_sql +
            "RESET ROLE; "
            f"SELECT cron.unschedule(jobid) FROM cron.job WHERE jobname='{job_name}'; COMMIT;"
        )

    def database_snapshot():
        return admin.scalar(
            "SELECT jsonb_build_object("
            f"'tasks',(SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY t.id),'[]') FROM public.tasks t WHERE t.recurring_series_id IN ('{fixed_series}','{replace_series}')) ,"
            f"'series',(SELECT coalesce(jsonb_agg(to_jsonb(s) ORDER BY s.id),'[]') FROM public.recurring_series s WHERE s.id IN ('{fixed_series}','{replace_series}')) ,"
            f"'progress',(SELECT coalesce(jsonb_agg(to_jsonb(p) ORDER BY p.rule_id),'[]') FROM recurrence_private.generation_progress p WHERE p.series_id IN ('{fixed_series}','{replace_series}'))"
            ")::text"
        )

    initial_snapshot = database_snapshot()
    auth_job = schedule('recurrence-worker-auth-negative-' + uuid.uuid4().hex, 'SELECT 1')
    auth_failure = await_scheduled_status(auth_job, 'failed')
    assert any(value in (auth_failure['return_message'] or '').lower() for value in ('password', 'auth', 'connection')), auth_failure
    unschedule(auth_job)
    assert database_snapshot() == initial_snapshot
    assert admin.scalar('SELECT count(*) FROM worker_acceptance.execution_identity') == '0'

    pgpass_entry = f'localhost:5432:hierarchy:recurrence_cron_test:{scheduler_password}\n'
    lab.docker(
        'exec', '-i', '--user', 'postgres', lab.container, 'sh', '-c',
        'umask 077; cat > "$HOME/.pgpass"; chmod 600 "$HOME/.pgpass"', input=pgpass_entry,
    )
    pgpass_metadata = lab.docker(
        'exec', '--user', 'postgres', lab.container, 'sh', '-c',
        'stat -c "%a:%U" "$HOME/.pgpass"',
    ).stdout.strip()
    assert pgpass_metadata == '600:postgres', pgpass_metadata

    interrupted_name = 'recurrence-worker-interrupted-' + uuid.uuid4().hex
    interrupted_job = schedule(interrupted_name, worker_command(interrupted_name, fail_after_worker=True))
    interrupted_run = await_scheduled_status(interrupted_job, 'failed')
    unschedule(interrupted_job)
    after_interruption = database_snapshot()
    if after_interruption != initial_snapshot:
        raise AssertionError('Interrupted scheduled worker transaction left recurrence changes committed')

    first_job_name = 'recurrence-worker-first-' + uuid.uuid4().hex
    first_job = schedule(first_job_name, worker_command(first_job_name, identity_label='first-worker-run'))
    first_run = await_scheduled_status(first_job, 'succeeded')
    if admin.scalar(f'SELECT count(*) FROM cron.job WHERE jobid={first_job}') != '0':
        raise RuntimeError(f'One-shot job {first_job} did not disarm itself')

    generated = json.loads(admin.scalar(
        f"SELECT coalesce(json_agg(json_build_object('date',original_scheduled_date,'index',recurrence_index) ORDER BY recurrence_index),'[]') "
        f"FROM public.tasks WHERE recurring_series_id='{fixed_series}'"
    ))
    expired = admin.scalar(f"SELECT recurrence_outcome FROM public.tasks WHERE id='{replace_task}'")
    assert generated and any(
        row['date'] == today and row['index'] == 1 for row in generated
    ), generated
    assert expired == 'missed', expired
    def database_snapshot():
        return admin.scalar(
            "SELECT jsonb_build_object("
            f"'tasks',(SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY t.id),'[]') FROM public.tasks t WHERE t.recurring_series_id IN ('{fixed_series}','{replace_series}')),"
            f"'series',(SELECT coalesce(jsonb_agg(to_jsonb(s) ORDER BY s.id),'[]') FROM public.recurring_series s WHERE s.id IN ('{fixed_series}','{replace_series}')),"
            f"'progress',(SELECT coalesce(jsonb_agg(to_jsonb(p) ORDER BY p.rule_id),'[]') FROM recurrence_private.generation_progress p WHERE p.series_id IN ('{fixed_series}','{replace_series}'))"
            ")::text"
        )

    before = database_snapshot()
    second_job_name = 'recurrence-worker-second-' + uuid.uuid4().hex
    second_job = schedule(second_job_name, worker_command(second_job_name))
    second_run = await_scheduled_status(second_job, 'succeeded')
    if admin.scalar(f'SELECT count(*) FROM cron.job WHERE jobid={second_job}') != '0':
        raise RuntimeError(f'One-shot job {second_job} did not disarm itself')
    after = database_snapshot()
    if before != after:
        raise AssertionError('The second committed scheduled worker execution changed task, series, or progress state')
    assert admin.scalar(f"SELECT count(*) FROM public.tasks WHERE recurring_series_id='{fixed_series}' AND recurrence_rule_id='{fixed_rule}' AND recurrence_index=0") == '1'

    identity = json.loads(admin.scalar(
        "SELECT to_jsonb(i)::text FROM worker_acceptance.execution_identity i WHERE job_label='first-worker-run'"
    ))
    assert identity['session_role'] == 'recurrence_cron_test', identity
    assert identity['effective_role'] == 'recurrence_test_job', identity
    assert identity['client_address'] in ('127.0.0.1', '::1'), identity
    assert identity['statement_timeout'] == '10s' and identity['lock_timeout'] == '2s', identity

    admin.execute('BEGIN; UPDATE worker_acceptance.lock_probe SET value=1 WHERE id=1')
    lock_job = schedule(
        'recurrence-worker-lock-timeout-' + uuid.uuid4().hex,
        "BEGIN; SET LOCAL statement_timeout='10s'; SET LOCAL lock_timeout='2s'; "
        "SET LOCAL ROLE recurrence_test_job; "
        "UPDATE worker_acceptance.lock_probe SET value=value+1 WHERE id=1; COMMIT;"
    )
    lock_failure = await_scheduled_status(lock_job, 'failed')
    unschedule(lock_job)
    admin.execute('ROLLBACK')
    assert 1.5 <= lock_failure['duration_seconds'] <= 5, lock_failure
    assert 'lock timeout' in (lock_failure['return_message'] or '').lower(), lock_failure
    assert admin.scalar('SELECT value FROM worker_acceptance.lock_probe WHERE id=1') == '0'

    timeout_job = schedule(
        'recurrence-worker-statement-timeout-' + uuid.uuid4().hex,
        "BEGIN; SET LOCAL statement_timeout='1s'; SET LOCAL lock_timeout='2s'; "
        "SET LOCAL ROLE recurrence_test_job; SELECT pg_sleep(2); COMMIT;"
    )
    statement_timeout_run = await_scheduled_status(timeout_job, 'failed', max_wait=35)
    unschedule(timeout_job)
    assert 0.8 <= statement_timeout_run['duration_seconds'] <= 2.5, statement_timeout_run

    elapsed = round(time.monotonic() - started, 2)
    lab.results.append({
        'check': 'connection-authenticated scheduled worker, fixed generation, expired Replace reconciliation and idempotency',
        'authentication_negative_control': {
            'credential_file_absent': 'scheduled SCRAM connection failed',
            'observed_status': auth_failure['status'],
            'credential_in_job_sql': False,
        },
        'credential_handling': {
            'source': 'ephemeral random synthetic password streamed into disposable container',
            'pgpass_mode_owner': pgpass_metadata,
            'secret_in_job_sql_or_report': False,
        },
        'execution_identity': identity,
        'interrupted_execution': {
            'status': interrupted_run['status'],
            'induced_error': 'post-worker SQL error inside explicit transaction',
            'recurrence_snapshot_unchanged': after_interruption == initial_snapshot,
            'subsequent_retry_succeeded': first_run['status'] == 'succeeded',
        },
        'scheduled_runs': [first_run, second_run],
        'first_snapshot_taken_before_second_job_was_scheduled': True,
        'generated_slot_count': len(generated),
        'generated_today_index_1': True,
        'expired_replace_outcome': expired,
        'database_state_unchanged_after_second_run': before == after,
        'jobs_self_unscheduled_after_success': True,
        'scheduler_role_direct_task_access': False,
        'worker_execution_limit': '10s statement_timeout; 2s lock_timeout; worker slot/series limits 10/4; SQL worker internal 5s deadline',
        'statement_timeout_positive_control': {
            'test_timeout': '1s',
            'scheduled_pg_sleep': '2s',
            'run': statement_timeout_run,
        },
        'lock_timeout_positive_control': lock_failure,
        'job_monitoring': 'cron.job_run_details recorded successful, failed-auth, rollback, lock-timeout and statement-timeout runs',
        'external_deadline_seconds': 150,
        'elapsed_seconds': elapsed,
    })
    lab.results.append({
        'check': 'scheduled job cleanup',
        'job_ids': [auth_job, interrupted_job, first_job, second_job, lock_job, timeout_job],
        'successful_jobs_self_unscheduled': True,
        'failed_jobs_explicitly_unscheduled': True,
    })
    return {'postgres': lab.version, 'pg_cron': extension, 'image': lab.image, 'results': lab.results}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--image', default=IMAGE)
    parser.add_argument('--report', type=pathlib.Path)
    args = parser.parse_args()
    lab = ScheduledLab(args.image)
    try:
        lab.start()
        report = run(lab)
        if args.report:
            args.report.parent.mkdir(parents=True, exist_ok=True)
            args.report.write_text(json.dumps(report, indent=2, default=str) + '\n', encoding='utf-8')
        print(json.dumps(report, indent=2, default=str), flush=True)
    finally:
        lab.stop()


if __name__ == '__main__':
    main()
