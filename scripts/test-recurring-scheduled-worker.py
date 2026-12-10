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
                "initdb -D /tmp/hierarchy-data -A trust -U postgres "
                "&& exec postgres -D /tmp/hierarchy-data -c listen_addresses='' "
                "-c unix_socket_directories=/tmp -c deadlock_timeout=100ms "
                "-c shared_preload_libraries=pg_cron -c cron.database_name=hierarchy "
                "-c cron.use_background_workers=on -c max_worker_processes=32 "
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
            "mkdir -p /tmp/hierarchy-data; initdb -D /tmp/hierarchy-data -A trust -U postgres "
            "&& exec postgres -D /tmp/hierarchy-data -c listen_addresses='' "
            "-c unix_socket_directories=/tmp -c deadlock_timeout=100ms "
            "-c shared_preload_libraries=pg_cron -c cron.database_name=hierarchy "
            "-c cron.use_background_workers=on -c max_worker_processes=32 -c cron.log_run=on"
        )
        self.docker(
            'run', '--detach', '--rm', '--network', 'none', '--name', self.container,
            '--label', 'life-is-too-short.disposable=scheduled-worker', '--env', 'PGHOST=/tmp',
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
        if manifest != sorted(manifest) or BROADCAST_MIGRATION in manifest or len(manifest) != 21:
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
    assert lab.admin.scalar("SELECT current_setting('listen_addresses') = ''") == 't'
    assert lab.admin.scalar("SELECT current_setting('cron.use_background_workers') = 'on'") == 't'
    lab.raw('hierarchy', 'CREATE EXTENSION pg_cron')
    extension = lab.admin.scalar("SELECT extversion FROM pg_extension WHERE extname='pg_cron'")
    lab.results.append({'check': 'local pg_cron', 'version': extension, **lab.port_inspection})
    lab.install_approved_migrations()

    admin = lab.connect()
    admin.execute("CREATE ROLE recurrence_cron_test LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS")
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
    assert admin.scalar(
        "SELECT bool_and(NOT has_function_privilege(rolname,'recurrence_private.run_reconciliation_batch(integer,integer)','EXECUTE') "
        "AND NOT pg_has_role(rolname,'recurrence_test_job','SET')) "
        "FROM pg_roles WHERE rolname IN ('anon','authenticated','service_role')"
    ) == 't'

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
    deadline = started + 40

    def schedule_one_shot(job_name):
        command = (
            "SET statement_timeout='10s'; SET lock_timeout='2s'; SET ROLE recurrence_test_job; "
            "SELECT recurrence_private.run_reconciliation_batch(10,4); RESET ROLE; "
            f"SELECT cron.unschedule(jobid) FROM cron.job WHERE jobname='{job_name}';"
        )
        command_literal = "'" + command.replace("'", "''") + "'"
        return int(scheduler.scalar(
            f"SELECT cron.schedule('{job_name}', '10 seconds', {command_literal})"
        ))

    def await_one_scheduled_success(job_id):
        while time.monotonic() < deadline:
            lab.admin.execute('SELECT pg_sleep(0.5)')
            run_rows = json.loads(admin.scalar(
                f"SELECT coalesce(json_agg(json_build_object('run_id',runid,'status',status,"
                f"'duration_seconds',extract(epoch FROM (end_time-start_time)),'return_message',return_message) ORDER BY runid),'[]') "
                f"FROM cron.job_run_details WHERE jobid={job_id}"
            ))
            if any(row['status'] == 'failed' for row in run_rows):
                raise RuntimeError(f'pg_cron one-shot job failed: {run_rows}')
            if run_rows:
                if len(run_rows) != 1:
                    raise RuntimeError(f'Expected exactly one successful run for job {job_id}; got {run_rows}')
                if run_rows[0]['status'] == 'running':
                    continue
                if run_rows[0]['status'] != 'succeeded':
                    raise RuntimeError(f'Unexpected pg_cron run state for job {job_id}: {run_rows}')
                if run_rows[0]['duration_seconds'] is None or run_rows[0]['duration_seconds'] > 10:
                    raise RuntimeError(f'Scheduled worker exceeded its 10 second timeout: {run_rows}')
                if admin.scalar(f'SELECT count(*) FROM cron.job WHERE jobid={job_id}') != '0':
                    raise RuntimeError(f'One-shot job {job_id} did not disarm itself')
                return run_rows[0]
        raise TimeoutError(f'Scheduled job {job_id} did not complete before the 40 second deadline')

    first_job_name = 'recurrence-worker-first-' + uuid.uuid4().hex
    first_job = schedule_one_shot(first_job_name)
    first_run = await_one_scheduled_success(first_job)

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
    second_job = schedule_one_shot(second_job_name)
    second_run = await_one_scheduled_success(second_job)
    after = database_snapshot()
    if before != after:
        raise AssertionError('The second committed scheduled worker execution changed task, series, or progress state')
    assert admin.scalar(f"SELECT count(*) FROM public.tasks WHERE recurring_series_id='{fixed_series}' AND recurrence_rule_id='{fixed_rule}' AND recurrence_index=0") == '1'
    elapsed = round(time.monotonic() - started, 2)
    lab.results.append({
        'check': 'scheduled fixed generation, expired Replace reconciliation, repeat-run idempotency',
        'scheduled_runs': [first_run, second_run],
        'first_snapshot_taken_before_second_job_was_scheduled': True,
        'generated_slot_count': len(generated),
        'generated_today_index_1': True,
        'expired_replace_outcome': expired,
        'database_state_unchanged_after_second_run': before == after,
        'jobs_self_unscheduled_after_success': True,
        'scheduler_role_direct_task_access': False,
        'worker_execution_limit': '10s statement_timeout; worker slot/series limits 10/4; SQL worker internal 5s deadline',
        'external_deadline_seconds': 40,
        'elapsed_seconds': elapsed,
    })
    lab.results.append({
        'check': 'scheduled job cleanup',
        'job_ids': [first_job, second_job],
        'unscheduled_after_success': True,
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
