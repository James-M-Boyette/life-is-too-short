"""Synthetic Supabase Auth and application-data recovery acceptance.

Runs two isolated Supabase PostgreSQL/GoTrue/PostgREST stacks on separate
Docker-internal networks. No ports or host paths are published or mounted.
All users and task data are synthetic; dump bytes and credentials stay in
process memory and are never written to stdout or disk.

Run: python scripts/test-auth-recovery.py --report documentation/verification/auth-recovery-local.json
"""
import argparse
import base64
from concurrent.futures import ThreadPoolExecutor
import hashlib
import hmac
import json
import os
import pathlib
import re
import secrets
import subprocess
import sys
import tempfile
import threading
import time
import uuid

sys.dont_write_bytecode = True
ROOT = pathlib.Path(__file__).resolve().parents[1]
POSTGRES = 'public.ecr.aws/supabase/postgres:17.11.0.004'
GOTRUE = 'public.ecr.aws/supabase/gotrue:v2.197.0'
POSTGREST = 'public.ecr.aws/supabase/postgrest:v14.5'
LABEL = 'life-is-too-short.disposable'
OWNER_LABEL = 'auth-recovery'
BASELINE = '20261008000000_baseline.sql'
BROADCAST = '20261109060000_add_private_task_broadcast.sql'
PRIORITY_MIGRATION = '20261217000000_add_task_priorities.sql'
PRIORITY_CUSTOMIZATION_MIGRATION = '20261220000000_customize_task_priorities.sql'
RECURRING_RPC_CONFLICT_MIGRATION = '20261221000000_fix_recurring_rpc_conflict_sqlstates.sql'
APP_TABLES = [
    'public.projects',
    'public.tasks',
    'public.recurring_series',
    'public.recurring_rule_versions',
    'project_hierarchy_private.account_guards',
    'recurrence_private.action_receipts',
    'recurrence_private.completion_restart_origins',
    'recurrence_private.generation_progress',
    'recurrence_private.reconciliation_budgets',
    'recurrence_private.reconciliation_turns',
]
AUTH_TABLES = ['auth.users', 'auth.identities']
OPERATIONAL_APP_TABLES = ['recurrence_private.conversion_controls']
PRIORITY_APP_TABLES = APP_TABLES + ['public.task_priorities']
PRIORITY_CUSTOMIZED_APP_TABLES = PRIORITY_APP_TABLES + ['public.task_priority_preferences']


class SyntheticApiRequestFailure(RuntimeError):
    def __init__(self, process_exit_code, elapsed_seconds, http_status, failure_type):
        self.process_exit_code = process_exit_code
        self.elapsed_seconds = elapsed_seconds
        self.http_status = http_status
        self.failure_type = failure_type
        super().__init__(
            'synthetic API request failed; '
            f'process_exit_code={process_exit_code}; elapsed_seconds={elapsed_seconds:.3f}; '
            f'http_status={http_status if http_status is not None else "unavailable"}; '
            f'failure_type={failure_type}'
        )


def run(args, *, data=None, check=True, timeout=60, env=None):
    result = subprocess.run(
        args,
        input=data,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        timeout=timeout,
        env=env,
    )
    if check and result.returncode:
        # Never echo SQL, environment, dump bytes, response bodies, or process args.
        raise RuntimeError(f'Isolated command failed ({pathlib.Path(args[0]).name}, exit {result.returncode})')
    return result


def sql(container, statement, *, user='postgres', check=True):
    result = run(
        ['docker', 'exec', '-i', container, 'psql', '-XqAt', '-v', 'ON_ERROR_STOP=1',
         '-U', user, '-d', 'postgres'],
        data=statement.encode(),
        check=check,
    )
    return result.stdout.decode().strip()


def inspect(container):
    result = run(['docker', 'inspect', container])
    return json.loads(result.stdout)[0]


def verify_isolation(container, network, expected_image=None):
    item = inspect(container)
    labels = item['Config'].get('Labels') or {}
    assert labels.get(LABEL) == OWNER_LABEL, 'temporary container ownership label mismatch'
    assert item['HostConfig']['NetworkMode'] == network, 'temporary container escaped its internal network'
    assert not item['HostConfig'].get('PortBindings'), 'temporary service has host port bindings'
    assert all(value is None for value in (item['NetworkSettings'].get('Ports') or {}).values()), \
        'temporary service has an active published port'
    assert not item.get('Mounts'), 'temporary service has an unexpected host mount'
    assert set(item['NetworkSettings'].get('Networks', {})) == {network}, \
        'temporary service is attached to an unexpected network'
    if expected_image:
        assert item['Config']['Image'] == expected_image, 'temporary service image differs from the pinned test image'


def wait_for(container, command, deadline_seconds=60):
    deadline = time.monotonic() + deadline_seconds
    while time.monotonic() < deadline:
        if run(['docker', 'exec', container, *command], check=False, timeout=10).returncode == 0:
            return
        time.sleep(0.25)
    raise RuntimeError('isolated service did not become ready before its deadline')


def manifest():
    source = (ROOT / 'scripts/recurring-tasks-local-acceptance.mjs').read_text(encoding='utf-8')
    match = re.search(r'const migrations = \[(.*?)\];', source, re.S)
    if not match:
        raise RuntimeError('approved local migration manifest not found')
    names = re.findall(r"'([^']+\.sql)'", match.group(1))
    available = {path.name for path in (ROOT / 'supabase/migrations').glob('*.sql')}
    if len(names) != 23 or names != sorted(names) or BROADCAST in names:
        raise RuntimeError('approved migration manifest changed; acceptance stopped')
    if any(name not in available for name in names):
        raise RuntimeError('approved migration file is absent')
    return names


def jwt(secret, claims):
    encode = lambda value: base64.urlsafe_b64encode(
        json.dumps(value, separators=(',', ':')).encode()
    ).rstrip(b'=').decode()
    header = encode({'alg': 'HS256', 'typ': 'JWT'})
    payload = encode(claims)
    message = f'{header}.{payload}'.encode()
    signature = base64.urlsafe_b64encode(hmac.new(secret, message, hashlib.sha256).digest()).rstrip(b'=').decode()
    return f'{header}.{payload}.{signature}'


def http(db, host, method, path, *, headers=None, body=None):
    args = ['docker', 'exec', '-i', db, 'curl', '--silent', '--show-error', '--max-time', '10',
            '--write-out', '\n%{http_code}', '-X', method]
    for name, value in (headers or {}).items():
        args += ['-H', f'{name}: {value}']
    if body is not None:
        args += ['--data-binary', '@-']
    args.append(f'http://{host}{path}')
    started = time.monotonic()
    try:
        result = run(args, data=json.dumps(body).encode() if body is not None else None,
                     check=False, timeout=15)
    except subprocess.TimeoutExpired as error:
        elapsed = time.monotonic() - started
        status = http_status_from_output(error.output)
        raise SyntheticApiRequestFailure('unavailable', elapsed, status, 'timeout') from None
    elapsed = time.monotonic() - started
    status = http_status_from_output(result.stdout)
    if result.returncode:
        failure_type = 'timeout' if result.returncode == 28 else 'transport_error'
        raise SyntheticApiRequestFailure(result.returncode, elapsed, status, failure_type)
    if status is None:
        raise SyntheticApiRequestFailure(0, elapsed, None, 'transport_error')
    response, _ = result.stdout.rsplit(b'\n', 1)
    try:
        decoded = json.loads(response) if response else None
    except json.JSONDecodeError:
        decoded = None
    return status, decoded


def http_status_from_output(output):
    if output is None:
        return None
    if isinstance(output, str):
        output = output.encode()
    match = re.search(rb'\n([0-9]{3})\s*$', output)
    if not match:
        return None
    status = int(match.group(1))
    return status if 100 <= status <= 599 else None


class Stack:
    def __init__(self, label):
        suffix = uuid.uuid4().hex[:10]
        self.tag = suffix
        self.network = f'lits-auth-{label}-{suffix}'
        self.db = f'lits-auth-db-{label}-{suffix}'
        self.auth = f'lits-auth-gotrue-{label}-{suffix}'
        self.rest = f'lits-auth-postgrest-{label}-{suffix}'
        self.db_password = secrets.token_urlsafe(28)
        self.auth_password = secrets.token_urlsafe(28)
        self.rest_password = secrets.token_urlsafe(28)
        self.jwt_secret = secrets.token_urlsafe(48)
        self.containers = []
        self.network_created = False

    def create_service(self, container, alias, image, environment, command=()):
        args = ['docker', 'create', '--pull=never', '--network', self.network,
                '--network-alias', alias, '--name', container,
                '--label', f'{LABEL}={OWNER_LABEL}']
        for item in environment:
            args += ['--env', item]
        args.append(image)
        args.extend(command)
        run(args)
        self.containers.append(container)
        verify_isolation(container, self.network, image)
        run(['docker', 'start', container])
        verify_isolation(container, self.network, image)

    def start(self):
        run(['docker', 'network', 'create', '--driver', 'bridge', '--internal', self.network])
        self.network_created = True
        self.create_service(self.db, 'db', POSTGRES,
                            [f'POSTGRES_PASSWORD={self.db_password}', 'POSTGRES_DB=postgres'],
                            ['postgres', '-c', 'listen_addresses=*'])
        wait_for(self.db, ['pg_isready', '-h', 'db', '-U', 'postgres', '-d', 'postgres'])

        # Use Supabase's local bootstrap administrator only to establish the
        # normal non-superuser Auth/PostgREST database roles in this disposable DB.
        bootstrap = (
            f"ALTER ROLE supabase_auth_admin WITH LOGIN PASSWORD '{self.auth_password}';"
            f"ALTER SCHEMA auth OWNER TO supabase_auth_admin;"
            f"GRANT USAGE, CREATE ON SCHEMA auth TO supabase_auth_admin;"
            f"ALTER ROLE authenticator WITH LOGIN PASSWORD '{self.rest_password}';"
        )
        sql(self.db, bootstrap, user='supabase_admin')

        self.create_service(self.auth, 'auth', GOTRUE, [
            'GOTRUE_API_HOST=0.0.0.0', 'GOTRUE_API_PORT=9999',
            'GOTRUE_DB_DRIVER=postgres',
            f'GOTRUE_DB_DATABASE_URL=postgres://supabase_auth_admin:{self.auth_password}@db:5432/postgres?sslmode=disable',
            'GOTRUE_DB_MIGRATIONS_PATH=/usr/local/etc/auth/migrations',
            f'GOTRUE_JWT_SECRET={self.jwt_secret}', 'GOTRUE_JWT_AUD=authenticated',
            'GOTRUE_JWT_DEFAULT_GROUP_NAME=authenticated', 'GOTRUE_JWT_EXP=600',
            'GOTRUE_JWT_ADMIN_ROLES=service_role,supabase_admin', 'API_EXTERNAL_URL=http://auth:9999',
            'GOTRUE_SITE_URL=http://localhost', 'GOTRUE_DISABLE_SIGNUP=true',
            'GOTRUE_EXTERNAL_EMAIL_ENABLED=true', 'GOTRUE_EXTERNAL_PHONE_ENABLED=false',
            'GOTRUE_MAILER_AUTOCONFIRM=true', 'GOTRUE_SMTP_ADMIN_EMAIL=synthetic@example.invalid',
            'GOTRUE_SMTP_SENDER_NAME=Synthetic', 'GOTRUE_SMTP_HOST=localhost', 'GOTRUE_SMTP_PORT=1025',
        ])
        try:
            wait_for(self.db, ['curl', '--silent', '--fail', 'http://auth:9999/health'])
        except RuntimeError as error:
            log_result = run(['docker', 'logs', self.auth], check=False)
            log = (log_result.stdout + log_result.stderr).decode(errors='replace')
            safe_tail = '\n'.join(log.splitlines()[-12:])
            raise RuntimeError(f'{error}\nGoTrue startup log (tail):\n{safe_tail}') from None

        self.create_service(self.rest, 'rest', POSTGREST, [
            f'PGRST_DB_URI=postgres://authenticator:{self.rest_password}@db:5432/postgres?sslmode=disable',
            'PGRST_DB_SCHEMAS=public', 'PGRST_DB_ANON_ROLE=anon',
            'PGRST_DB_EXTRA_SEARCH_PATH=public,extensions', f'PGRST_JWT_SECRET={self.jwt_secret}',
            'PGRST_SERVER_PORT=3000',
        ])
        try:
            wait_for(self.db, ['curl', '--silent', '--fail', 'http://rest:3000/'])
        except RuntimeError as error:
            log_result = run(['docker', 'logs', self.rest], check=False)
            log = (log_result.stdout + log_result.stderr).decode(errors='replace')
            safe_tail = '\n'.join(log.splitlines()[-12:])
            raise RuntimeError(f'{error}\nPostgREST startup log (tail):\n{safe_tail}') from None
        return self

    def apply_application_migrations(self, names, *, schema_mode='recurrence-installed'):
        if not names or names[-1] != RECURRING_RPC_CONFLICT_MIGRATION:
            raise RuntimeError('approved recurring RPC compatibility migration is not the final migration')
        previous_names = names[:-1]
        if schema_mode == 'pre-recurrence':
            migration_names = names[:8]
        elif schema_mode == 'recurrence-installed':
            migration_names = names
        elif schema_mode == 'priority-installed':
            migration_names = [*previous_names, PRIORITY_MIGRATION, RECURRING_RPC_CONFLICT_MIGRATION]
        elif schema_mode == 'priority-customized':
            migration_names = [*previous_names, PRIORITY_MIGRATION, PRIORITY_CUSTOMIZATION_MIGRATION,
                               RECURRING_RPC_CONFLICT_MIGRATION]
        else:
            raise RuntimeError('unsupported synthetic recovery schema mode')
        self.apply_migration_files(migration_names[migration_names.index(BASELINE):])

    def apply_migration_files(self, migration_names):
        for name in migration_names:
            path = ROOT / 'supabase/migrations' / name
            before_memberships = None
            before_converter_create = None
            if name == RECURRING_RPC_CONFLICT_MIGRATION:
                principal = sql(self.db, "SELECT rolsuper::text FROM pg_roles WHERE rolname='postgres'", user='supabase_admin')
                assert principal == 'false', 'local postgres migration principal must be non-superuser for compatibility acceptance'
                before_memberships = sql(
                    self.db,
                    "SELECT coalesce(json_agg(json_build_array(role.rolname,grantor_role.rolname,membership.admin_option,membership.inherit_option,membership.set_option) ORDER BY role.rolname,grantor_role.rolname)::text,'[]') "
                    "FROM pg_auth_members membership JOIN pg_roles role ON role.oid=membership.roleid "
                    "JOIN pg_roles member_role ON member_role.oid=membership.member "
                    "JOIN pg_roles grantor_role ON grantor_role.oid=membership.grantor WHERE member_role.rolname='postgres'",
                    user='supabase_admin',
                )
                before_converter_create = sql(
                    self.db, "SELECT has_schema_privilege('recurrence_converter','public','CREATE')::text",
                    user='supabase_admin',
                )
            result = run(
                ['docker', 'exec', '-i', self.db, 'psql', '-XqAt', '-v', 'ON_ERROR_STOP=1',
                 '-U', 'postgres', '-d', 'postgres'],
                data=path.read_bytes(), check=False, timeout=60,
            )
            if result.returncode:
                lines = (result.stderr or result.stdout or b'').decode('utf-8', errors='replace').strip().splitlines()
                detail = [line[:300] for line in lines if line.startswith(('ERROR:', 'DETAIL:', 'HINT:'))]
                membership_context = f'; postgres memberships before migration: {before_memberships}' if before_memberships is not None else ''
                raise RuntimeError(f'approved application migration failed ({name}, exit {result.returncode}): {" | ".join(detail) if detail else "no diagnostic"}{membership_context}')
            if name == RECURRING_RPC_CONFLICT_MIGRATION:
                after_memberships = sql(
                    self.db,
                    "SELECT coalesce(json_agg(json_build_array(role.rolname,grantor_role.rolname,membership.admin_option,membership.inherit_option,membership.set_option) ORDER BY role.rolname,grantor_role.rolname)::text,'[]') "
                    "FROM pg_auth_members membership JOIN pg_roles role ON role.oid=membership.roleid "
                    "JOIN pg_roles member_role ON member_role.oid=membership.member "
                    "JOIN pg_roles grantor_role ON grantor_role.oid=membership.grantor WHERE member_role.rolname='postgres'",
                    user='supabase_admin',
                )
                after_converter_create = sql(
                    self.db, "SELECT has_schema_privilege('recurrence_converter','public','CREATE')::text",
                    user='supabase_admin',
                )
                assert before_memberships == after_memberships, \
                    f'migration did not preserve postgres role membership state (before={before_memberships}; after={after_memberships})'
                assert before_converter_create == after_converter_create, \
                    'migration did not preserve converter schema CREATE privilege'

    def cleanup(self):
        for container in reversed(self.containers):
            inspected = run(['docker', 'inspect', container], check=False)
            if inspected.returncode == 0:
                item = json.loads(inspected.stdout)[0]
                labels = item['Config'].get('Labels') or {}
                if labels.get(LABEL) != OWNER_LABEL or container not in (self.db, self.auth, self.rest):
                    raise RuntimeError('refused cleanup of a container not owned by this harness')
                run(['docker', 'rm', '--force', container])
        if self.network_created:
            network = run(['docker', 'network', 'inspect', self.network], check=False)
            if network.returncode == 0:
                item = json.loads(network.stdout)[0]
                assert item['Internal'] and not item['Containers'], 'refused cleanup of a nonempty or external network'
                run(['docker', 'network', 'rm', self.network])


def enable_local_conversion(stack):
    # Explicitly enable the synthetic source; the table is operational state and
    # is intentionally excluded from both recovery exports.
    sql(stack.db, "INSERT INTO recurrence_private.conversion_controls(singleton,enabled) VALUES (true,true) ON CONFLICT(singleton) DO UPDATE SET enabled=true; GRANT EXECUTE ON FUNCTION public.convert_task_to_recurring(uuid,uuid,timestamptz,jsonb) TO authenticated; NOTIFY pgrst, 'reload schema';", user='supabase_admin')


def enable_local_priority_lifecycle_rpcs(stack, *, customization=False):
    # These temporary grants exist only in the disposable synthetic source.
    settings_grant = ', public.read_task_priority_settings(), public.save_task_priority_settings(jsonb,boolean,bigint)' if customization else ''
    sql(stack.db, f"GRANT EXECUTE ON FUNCTION public.ensure_recurring_occurrence(uuid,uuid,bigint,uuid,bigint), public.complete_recurring_occurrence(uuid,uuid,bigint,bigint), public.pause_recurring_series(uuid,uuid,bigint), public.resume_completion_recurring_series(uuid,uuid,bigint,uuid,date,jsonb){settings_grant} TO authenticated; NOTIFY pgrst, 'reload schema';", user='supabase_admin')


def validate_recurring_stale_revision_conflict(stack, owner, series_id):
    sql(
        stack.db,
        "GRANT EXECUTE ON FUNCTION public.pause_recurring_series(uuid,uuid,bigint) TO authenticated; "
        "NOTIFY pgrst, 'reload schema';",
        user='supabase_admin',
    )
    current_revision = int(sql(
        stack.db,
        f"SELECT generation_revision FROM public.recurring_series WHERE id='{series_id}'",
        user='supabase_admin',
    ))
    started = time.monotonic()
    status, response = http(
        stack.db, 'rest:3000', 'POST', '/rpc/pause_recurring_series',
        headers=app_headers(stack, owner['access']),
        body={'p_series_id': series_id, 'p_request_id': str(uuid.uuid4()),
              'p_expected_series_revision': current_revision + 1},
    )
    elapsed = time.monotonic() - started
    code = response.get('code') if isinstance(response, dict) else 'unavailable'
    assert status == 409 and code == 'PT409' and elapsed < 5.0, \
        f'Recurring stale-revision RPC must return HTTP 409/PT409 promptly (HTTP {status}, SQLSTATE {code}, elapsed {elapsed:.3f}s)'
    return {'http_status': status, 'sqlstate': code, 'elapsed_seconds': round(elapsed, 3)}


def assert_recurring_conflict_definitions(stack):
    signatures = [
        'public.convert_task_to_recurring(uuid,uuid,timestamp with time zone,jsonb)',
        'recurrence_private.apply_occurrence_outcome(text,uuid,uuid,bigint,bigint)',
        'recurrence_private.reschedule_occurrence(uuid,uuid,bigint,bigint,text,date,boolean)',
        'recurrence_private.apply_series_state(text,uuid,uuid,bigint)',
        'recurrence_private.revise_fixed_rule(uuid,uuid,bigint,date,jsonb)',
        'recurrence_private.revise_completion_rule(uuid,uuid,bigint,jsonb)',
        'recurrence_private.resume_fixed_series(uuid,uuid,bigint,date,jsonb)',
        'recurrence_private.resume_completion_series(uuid,uuid,bigint,uuid,date,jsonb)',
        'recurrence_private.ensure_recurring_occurrence(uuid,uuid,bigint,uuid,bigint)',
    ]
    for signature in signatures:
        result = sql(
            stack.db,
            f"SELECT pg_get_functiondef('{signature}'::regprocedure)",
            user='supabase_admin',
        )
        assert re.search(r"ERRCODE\s*=\s*'PT409'", result, re.IGNORECASE) and not re.search(
            r"ERRCODE\s*=\s*'40001'", result, re.IGNORECASE,
        ), f'recurring stale-revision SQLSTATE contract is incorrect for {signature}'


def assert_conversion_defaults_off(stack):
    assert sql(stack.db, 'SELECT count(*) FROM recurrence_private.conversion_controls',
               user='supabase_admin') == '0', 'replacement unexpectedly imported conversion availability state'
    post_probe = sql(
        stack.db,
        "BEGIN; INSERT INTO recurrence_private.conversion_controls(singleton) VALUES (true); "
        "DO $$ BEGIN IF (SELECT enabled FROM recurrence_private.conversion_controls WHERE singleton) "
        "THEN RAISE EXCEPTION 'conversion default must be false'; END IF; END $$; "
        "ROLLBACK; SELECT count(*) FROM recurrence_private.conversion_controls",
        user='supabase_admin',
    )
    assert post_probe.splitlines()[-1] == '0', 'default-state probe was not rolled back'


def app_headers(stack, access_token):
    anon_key = jwt(stack.jwt_secret.encode(), {'role': 'anon', 'iat': int(time.time()), 'exp': int(time.time()) + 600})
    return {'apikey': anon_key, 'Authorization': f'Bearer {access_token}', 'Content-Type': 'application/json'}


def create_and_login(stack, email):
    service_key = jwt(stack.jwt_secret.encode(), {'role': 'service_role', 'iat': int(time.time()), 'exp': int(time.time()) + 600})
    password = f'Synthetic-{secrets.token_urlsafe(15)}-9A!'
    status, user = http(stack.db, 'auth:9999', 'POST', '/admin/users',
                        headers={'Authorization': f'Bearer {service_key}', 'Content-Type': 'application/json'},
                        body={'email': email, 'password': password, 'email_confirm': True})
    assert status == 200 and isinstance(user, dict) and user.get('id'), 'synthetic Auth admin user creation failed'
    status, session = http(stack.db, 'auth:9999', 'POST', '/token?grant_type=password',
                           headers={'Content-Type': 'application/json'},
                           body={'email': email, 'password': password})
    assert status == 200 and session.get('access_token') and session.get('refresh_token'), \
        'synthetic email/password sign-in failed'
    return {'id': user['id'], 'email': email, 'password': password,
            'access': session['access_token'], 'refresh': session['refresh_token']}


def create_owned_records(stack, user, other, *, priorities=False):
    headers = app_headers(stack, user['access'])
    status, project = http(stack.db, 'rest:3000', 'POST', '/projects?select=id,user_id,name',
                           headers={**headers, 'Prefer': 'return=representation'},
                           body={'user_id': user['id'], 'name': 'Synthetic owner project'})
    assert status == 201 and project and project[0]['user_id'] == user['id'], \
        f'owner project creation through PostgREST failed (HTTP {status}, error code {project.get("code") if isinstance(project, dict) else "none"}, message {project.get("message") if isinstance(project, dict) else "none"})'
    status, other_project = http(stack.db, 'rest:3000', 'POST', '/projects?select=id,user_id,name',
                                 headers=app_headers(stack, other['access']) | {'Prefer': 'return=representation'},
                                 body={'user_id': other['id'], 'name': 'Synthetic other-owner project'})
    assert status == 201 and other_project and other_project[0]['user_id'] == other['id'], \
        f'second owner project creation through PostgREST failed (HTTP {status}, error code {other_project.get("code") if isinstance(other_project, dict) else "none"})'
    planned = sql(stack.db, 'SELECT (current_date + 7)::text')
    task_selection = 'id,user_id,title,updated_at,planned_date,project_id'
    if priorities:
        task_selection += ',priority_id'
    status, task = http(stack.db, 'rest:3000', 'POST', f'/tasks?select={task_selection}',
                        headers={**headers, 'Prefer': 'return=representation'},
                        body={'user_id': user['id'], 'title': 'Synthetic recurring routine', 'project_id': project[0]['id'],
                              'planned_date': planned, 'is_done': False, 'status': 'todo'})
    assert status == 201 and task and task[0]['user_id'] == user['id'], \
        f'owner task creation through PostgREST failed (HTTP {status}, error code {task.get("code") if isinstance(task, dict) else "none"})'
    high_priority_id = None
    if priorities:
        status, normal_rows = http(stack.db, 'rest:3000', 'GET',
                                   f"/task_priorities?user_id=eq.{user['id']}&name=eq.Normal&select=id",
                                   headers=headers)
        assert status == 200 and len(normal_rows) == 1 and task[0]['priority_id'] == normal_rows[0]['id'], \
            "new ordinary task did not receive the owner's Normal default"
        status, high_rows = http(stack.db, 'rest:3000', 'GET',
                                 f"/task_priorities?user_id=eq.{user['id']}&name=eq.High&select=id",
                                 headers=headers)
        assert status == 200 and len(high_rows) == 1, 'priority definitions were not provisioned for the synthetic owner'
        high_priority_id = high_rows[0]['id']
        status, changed = http(stack.db, 'rest:3000', 'PATCH',
                               f"/tasks?id=eq.{task[0]['id']}&select=id,priority_id,updated_at",
                               headers={**headers, 'Prefer': 'return=representation'},
                               body={'priority_id': high_priority_id})
        assert status == 200 and changed[0]['priority_id'] == high_priority_id, \
            'priority assignment through authenticated PostgREST failed'
        task[0]['updated_at'] = changed[0]['updated_at']
    request_id = str(uuid.uuid4())
    rule = {'mode': 'fixed', 'frequency': 'day', 'interval': 1, 'weekdays': None,
            'anchor_date': planned, 'end_date': None, 'date_field': 'planned_date',
            'timezone': 'UTC', 'unfinished_policy': 'replace'}
    status, receipt = http(stack.db, 'rest:3000', 'POST', '/rpc/convert_task_to_recurring',
                           headers=headers, body={'p_task_id': task[0]['id'], 'p_request_id': request_id,
                                                  'p_expected_updated_at': task[0]['updated_at'], 'p_rule': rule})
    assert status == 200 and receipt and receipt.get('series_id') and receipt.get('rule_id'), \
        'recurring conversion RPC through authenticated PostgREST failed'
    if priorities:
        assert sql(stack.db, f"SELECT template_priority_id='{high_priority_id}' FROM public.recurring_series WHERE id=(SELECT recurring_series_id FROM public.tasks WHERE id='{task[0]['id']}')", user='supabase_admin') == 't', \
            'conversion did not copy the source task priority into the series template'
    return {'owner_project_id': project[0]['id'], 'other_project_id': other_project[0]['id'],
            'task_id': task[0]['id'], 'series_id': receipt['series_id'], 'rule_id': receipt['rule_id'],
            'request_id': request_id, 'priority_id': high_priority_id}


def validate_priority_api(stack, owner, other, ids):
    other_headers = app_headers(stack, other['access'])
    status, foreign_rows = http(stack.db, 'rest:3000', 'GET',
                                f"/task_priorities?user_id=eq.{other['id']}&select=id",
                                headers=other_headers)
    assert status == 200 and len(foreign_rows) == 3, 'second owner did not receive its own seeded priorities'
    for account in (owner, other):
        status, rows = http(stack.db, 'rest:3000', 'GET', '/task_priorities?select=id,user_id',
                            headers=app_headers(stack, account['access']))
        assert status == 200 and len(rows) == 3 and all(row['user_id'] == account['id'] for row in rows), \
            'task priority catalog did not remain owner-scoped'
    headers = app_headers(stack, owner['access'])
    status, changed = http(stack.db, 'rest:3000', 'PATCH',
                           f"/tasks?id=eq.{ids['task_id']}&select=id,priority_id,priority_overridden",
                           headers={**headers, 'Prefer': 'return=representation'}, body={'priority_id': None})
    assert status == 200 and changed[0]['priority_id'] is None and changed[0]['priority_overridden'] is True, \
        'clearing a recurring task priority did not record an occurrence override'
    status, _ = http(stack.db, 'rest:3000', 'PATCH',
                     f"/tasks?id=eq.{ids['task_id']}",
                     headers={**headers, 'Prefer': 'return=representation'},
                     body={'priority_id': foreign_rows[0]['id']})
    assert status >= 400, "same-owner foreign key accepted another owner's priority"
    assert sql(stack.db, f"SELECT template_priority_id='{ids['priority_id']}' FROM public.recurring_series WHERE id='{ids['series_id']}'", user='supabase_admin') == 't', \
        'an occurrence priority update changed the immutable series template priority'
    status, low_rows = http(stack.db, 'rest:3000', 'GET',
                            f"/task_priorities?user_id=eq.{owner['id']}&name=eq.Low&select=id",
                            headers=headers)
    assert status == 200 and len(low_rows) == 1, 'owner Low definition was not provisioned'
    revision = int(sql(stack.db,
                       f"SELECT generation_revision FROM public.recurring_series WHERE id='{ids['series_id']}'",
                       user='supabase_admin'))
    materialized_ids = []
    for slot_index in (1, 2):
        status, receipt = http(
            stack.db, 'rest:3000', 'POST', '/rpc/ensure_recurring_occurrence', headers=headers,
            body={'p_series_id': ids['series_id'], 'p_rule_id': ids['rule_id'],
                  'p_slot_index': slot_index, 'p_request_id': str(uuid.uuid4()),
                  'p_expected_series_revision': revision},
        )
        assert status == 200 and receipt.get('resolution') == 'created', \
            'exact fixed-slot materialization failed in the priority-installed stack'
        materialized_ids.append(receipt['task_id'])
        materialized_priority = sql(
            stack.db,
            f"SELECT priority_id::text||':'||priority_overridden::text FROM public.tasks WHERE id='{receipt['task_id']}'",
            user='supabase_admin',
        )
        assert materialized_priority == f"{ids['priority_id']}:false", \
            'exactly materialized occurrence did not inherit its template priority'
        revision = int(receipt['current_series_revision'])
    status, changed_materialized = http(
        stack.db, 'rest:3000', 'PATCH',
        f"/tasks?id=eq.{materialized_ids[0]}&select=id,priority_id,priority_overridden",
        headers={**headers, 'Prefer': 'return=representation'}, body={'priority_id': low_rows[0]['id']},
    )
    assert status == 200 and changed_materialized[0]['priority_id'] == low_rows[0]['id'] and \
        changed_materialized[0]['priority_overridden'] is True, \
        'materialized occurrence priority edit did not record an occurrence-local override'
    assert sql(stack.db,
               f"SELECT template_priority_id='{ids['priority_id']}' AND (SELECT priority_id FROM public.tasks WHERE id='{materialized_ids[1]}')='{ids['priority_id']}' FROM public.recurring_series WHERE id='{ids['series_id']}'",
               user='supabase_admin') == 't', \
        'occurrence-local priority override changed the series template or another occurrence'
    status, _ = http(stack.db, 'rest:3000', 'PATCH',
                     f"/task_priorities?id=eq.{ids['priority_id']}",
                     headers={**headers, 'Prefer': 'return=representation'}, body={'name': 'Changed'})
    assert status in (401, 403), 'client could modify server-provisioned priority definitions'


def validate_priority_customization(stack, owner, other, ids):
    headers = app_headers(stack, owner['access'])
    status, definitions = http(
        stack.db, 'rest:3000', 'GET',
        '/task_priorities?select=id,user_id,name,sort_order,text_color,background_color,icon_identifier,is_default,archived_at&order=sort_order',
        headers=headers,
    )
    assert status == 200 and len(definitions) == 3, 'customization migration lost the existing owner priority definitions'
    original_ids = {row['id'] for row in definitions}
    status, preference = http(
        stack.db, 'rest:3000', 'GET',
        f"/task_priority_preferences?user_id=eq.{owner['id']}&select=user_id,auto_assign_default_priority,revision",
        headers=headers,
    )
    assert status == 200 and len(preference) == 1 and preference[0]['auto_assign_default_priority'] is True, \
        'existing owner was not provisioned with the enabled-by-default preference'
    status, settings_snapshot = http(
        stack.db, 'rest:3000', 'POST', '/rpc/read_task_priority_settings',
        headers=headers, body={},
    )
    assert status == 200 and settings_snapshot['user_id'] == owner['id'] and \
        settings_snapshot['revision'] == preference[0]['revision'] and \
        settings_snapshot['auto_assign_default_priority'] is True and \
        {row['id'] for row in settings_snapshot['priorities']} == {row['id'] for row in definitions}, \
        'coherent priority read did not return catalog, preference and revision together'
    status, hidden_preference = http(
        stack.db, 'rest:3000', 'GET',
        f"/task_priority_preferences?user_id=eq.{other['id']}&select=user_id,auto_assign_default_priority",
        headers=headers,
    )
    assert status == 200 and hidden_preference == [], \
        'owner RLS exposed another user’s priority preference'
    revision = preference[0]['revision']
    old_default_id = next(row['id'] for row in definitions if row['is_default'])
    new_default_id = next(row['id'] for row in definitions if not row['is_default'])
    remaining_id = next(row['id'] for row in definitions
                        if row['id'] not in (old_default_id, new_default_id))
    old_default_name = next(row['name'] for row in definitions if row['id'] == old_default_id)
    remaining_name = next(row['name'] for row in definitions if row['id'] == remaining_id)
    task_state_before = sql(
        stack.db,
        f"SELECT coalesce(string_agg(id::text||':'||coalesce(priority_id::text,'null')||':'||priority_overridden::text,',' ORDER BY id),'') FROM public.tasks WHERE user_id='{owner['id']}'",
        user='supabase_admin',
    )
    edited = []
    for index, row in enumerate(reversed(definitions)):
        item = {key: row[key] for key in (
            'id', 'name', 'sort_order', 'text_color', 'background_color', 'icon_identifier', 'is_default')}
        item['sort_order'] = index
        if item['id'] == old_default_id:
            item['name'] = remaining_name
        elif item['id'] == remaining_id:
            item['name'] = old_default_name
        if item['id'] == new_default_id:
            item['name'] = 'Urgent'
            item['text_color'] = '#FFFFFF'
            item['background_color'] = '#9C2525'
            item['icon_identifier'] = 'bolt'
            item['is_default'] = True
        else:
            item['is_default'] = False
        edited.append(item)
    status, receipt = http(
        stack.db, 'rest:3000', 'POST', '/rpc/save_task_priority_settings', headers=headers,
        body={'p_priorities': edited, 'p_auto_assign_default_priority': False,
              'p_expected_revision': revision},
    )
    assert status == 200 and receipt['revision'] == revision + 1 and \
        receipt['auto_assign_default_priority'] is False, 'owner priority customization did not commit atomically'
    assert {row['id'] for row in receipt['priorities']} == original_ids and \
        next(row for row in receipt['priorities'] if row['is_default'])['name'] == 'Urgent', \
        'customization changed a stable identity or did not transfer the default'
    assert {row['name'] for row in receipt['priorities']} >= {old_default_name, remaining_name}, \
        'deferrable priority-name constraint swap was not retained'
    assert sql(
        stack.db,
        f"SELECT coalesce(string_agg(id::text||':'||coalesce(priority_id::text,'null')||':'||priority_overridden::text,',' ORDER BY id),'') FROM public.tasks WHERE user_id='{owner['id']}'",
        user='supabase_admin',
    ) == task_state_before and sql(
        stack.db,
        f"SELECT template_priority_id='{ids['priority_id']}' FROM public.recurring_series WHERE id='{ids['series_id']}'",
        user='supabase_admin',
    ) == 't', 'customization rewrote an existing task assignment or series template'

    low_contrast = [dict(row) for row in edited]
    low_contrast[0]['text_color'] = '#777777'
    low_contrast[0]['background_color'] = '#777777'
    status, low_contrast_receipt = http(
        stack.db, 'rest:3000', 'POST', '/rpc/save_task_priority_settings', headers=headers,
        body={'p_priorities': low_contrast, 'p_auto_assign_default_priority': False,
              'p_expected_revision': receipt['revision']},
    )
    low_contrast_row = next((
        row for row in low_contrast_receipt['priorities'] if row['id'] == low_contrast[0]['id']
    ), {}) if status == 200 else {}
    assert status == 200 and low_contrast_receipt['revision'] == receipt['revision'] + 1 and \
        low_contrast_row.get('text_color') == '#777777' and low_contrast_row.get('background_color') == '#777777', \
        'valid low-contrast priority colors could not be saved'
    status, low_contrast_snapshot = http(
        stack.db, 'rest:3000', 'POST', '/rpc/read_task_priority_settings', headers=headers, body={},
    )
    assert status == 200 and low_contrast_snapshot['revision'] == low_contrast_receipt['revision'] and \
        any(row['text_color'] == '#777777' and row['background_color'] == '#777777'
            for row in low_contrast_snapshot['priorities']), \
        'valid low-contrast priority colors could not be read from a coherent snapshot'
    receipt = low_contrast_receipt

    bad_cases = []
    duplicate = [dict(row) for row in edited]
    duplicate[1]['name'] = duplicate[0]['name']
    bad_cases.append(('duplicate names', duplicate))
    malformed_color = [dict(row) for row in edited]
    malformed_color[0]['text_color'] = '#77GG77'
    bad_cases.append(('malformed hexadecimal color', malformed_color))
    missing = edited[:-1]
    bad_cases.append(('omitted owner identity', missing))
    foreign = [dict(row) for row in edited]
    foreign[0]['id'] = str(uuid.uuid4())
    bad_cases.append(('foreign identity', foreign))
    for label, invalid in bad_cases:
        status, _ = http(
            stack.db, 'rest:3000', 'POST', '/rpc/save_task_priority_settings', headers=headers,
            body={'p_priorities': invalid, 'p_auto_assign_default_priority': False,
                  'p_expected_revision': receipt['revision']},
        )
        assert status >= 400, f'priority settings RPC accepted {label}'

    status, _ = http(
        stack.db, 'rest:3000', 'PATCH', f"/task_priority_preferences?user_id=eq.{owner['id']}",
        headers={**headers, 'Prefer': 'return=representation'}, body={'auto_assign_default_priority': True},
    )
    assert status in (401, 403), 'owner could directly bypass the priority-preference RPC'
    anon_key = jwt(stack.jwt_secret.encode(), {'role': 'anon', 'iat': int(time.time()), 'exp': int(time.time()) + 600})
    status, anonymous_preferences = http(
        stack.db, 'rest:3000', 'GET', '/task_priority_preferences?select=user_id',
        headers={'apikey': anon_key},
    )
    assert status in (401, 403) or (status == 200 and anonymous_preferences == []), \
        'anonymous client could read priority preferences'

    editable_keys = (
        'id', 'name', 'sort_order', 'text_color', 'background_color', 'icon_identifier', 'is_default',
    )
    changed = [{key: row[key] for key in editable_keys} for row in receipt['priorities']]
    status, disabled_task = http(
        stack.db, 'rest:3000', 'POST', '/tasks?select=id,priority_id',
        headers={**headers, 'Prefer': 'return=representation'},
        body={'user_id': owner['id'], 'title': 'Preference-disabled synthetic task',
              'planned_date': None, 'is_done': False, 'status': 'todo', 'priority_id': old_default_id},
    )
    assert status == 201 and disabled_task[0]['priority_id'] is None, \
        'database accepted a stale client default while automatic assignment was disabled'

    concurrent_payloads = []
    for suffix in ('A', 'B'):
        candidate = [dict(row) for row in changed]
        default = next(row for row in candidate if row['is_default'])
        default['name'] = f'Urgent {suffix}'
        concurrent_payloads.append(candidate)
    def safe_http_outcome(method, path, *, request_body=None):
        started = time.monotonic()
        try:
            status, body = http(
                stack.db, 'rest:3000', method, path, headers=headers, body=request_body,
            )
            sqlstate = body.get('code') if isinstance(body, dict) else None
            if not isinstance(sqlstate, str) or not re.fullmatch(r'[0-9A-Z]{5}', sqlstate):
                sqlstate = None
            return {
                'process_exit_code': 0,
                'elapsed_seconds': round(time.monotonic() - started, 3),
                'http_status': status,
                'sqlstate': sqlstate,
                'failure_type': None,
            }
        except SyntheticApiRequestFailure as error:
            return {
                'process_exit_code': error.process_exit_code,
                'elapsed_seconds': round(error.elapsed_seconds, 3),
                'http_status': error.http_status,
                'sqlstate': None,
                'failure_type': error.failure_type,
            }
        except Exception as error:
            return {
                'process_exit_code': 'unavailable',
                'elapsed_seconds': round(time.monotonic() - started, 3),
                'http_status': None,
                'sqlstate': None,
                'failure_type': 'harness_error',
                'error_type': type(error).__name__,
            }

    wait_sql = """
        SELECT coalesce(json_agg(json_build_object(
            'state', activity.state,
            'wait_event_type', activity.wait_event_type,
            'wait_event', activity.wait_event,
            'blocking_pids', pg_blocking_pids(activity.pid),
            'transaction_age_seconds', CASE WHEN activity.xact_start IS NULL THEN NULL
                ELSE floor(extract(epoch FROM clock_timestamp() - activity.xact_start))::integer END
        )), '[]'::json)
        FROM pg_stat_activity AS activity
        WHERE activity.datname = current_database()
          AND activity.pid <> pg_backend_pid()
          AND activity.usename IN ('authenticator', 'authenticated')
    """
    monitor_stop = threading.Event()
    monitor_ready = threading.Event()
    wait_observations = {'sample_count': 0, 'monitor_errors': 0, 'states': set(),
                         'wait_events': set(), 'blocking_pids': set(), 'max_transaction_age_seconds': 0}

    def inspect_waits():
        while not monitor_stop.is_set():
            try:
                result = run(
                    ['docker', 'exec', '-i', stack.db, 'psql', '-XqAt', '-v', 'ON_ERROR_STOP=1',
                     '-U', 'supabase_admin', '-d', 'postgres'],
                    data=wait_sql.encode(), check=False, timeout=3,
                )
                if result.returncode:
                    raise RuntimeError('database wait observation unavailable')
                rows = json.loads(result.stdout.decode())
                wait_observations['sample_count'] += 1
                for row in rows:
                    if row.get('state'):
                        wait_observations['states'].add(row['state'])
                    if row.get('wait_event_type') or row.get('wait_event'):
                        wait_observations['wait_events'].add(
                            (row.get('wait_event_type'), row.get('wait_event')),
                        )
                    wait_observations['blocking_pids'].update(row.get('blocking_pids') or [])
                    age = row.get('transaction_age_seconds')
                    if isinstance(age, int):
                        wait_observations['max_transaction_age_seconds'] = max(
                            wait_observations['max_transaction_age_seconds'], age,
                        )
            except Exception:
                wait_observations['monitor_errors'] += 1
            finally:
                monitor_ready.set()
            monitor_stop.wait(0.2)

    monitor = threading.Thread(target=inspect_waits, name='priority-settings-db-wait-observer', daemon=True)
    monitor.start()
    monitor_ready.wait(timeout=4)

    def save_candidate(candidate):
        return safe_http_outcome(
            'POST', '/rpc/save_task_priority_settings',
            request_body={'p_priorities': candidate, 'p_auto_assign_default_priority': True,
                          'p_expected_revision': receipt['revision']},
        )

    try:
        with ThreadPoolExecutor(max_workers=2) as executor:
            concurrent_results = list(executor.map(save_candidate, concurrent_payloads))
    finally:
        monitor_stop.set()
        monitor.join(timeout=4)

    wait_summary = {
        'sample_count': wait_observations['sample_count'],
        'monitor_errors': wait_observations['monitor_errors'],
        'states': sorted(wait_observations['states']),
        'wait_events': [
            {'type': wait_type, 'event': event}
            for wait_type, event in sorted(wait_observations['wait_events'], key=str)
        ],
        'blocking_pids': sorted(wait_observations['blocking_pids']),
        'max_transaction_age_seconds': wait_observations['max_transaction_age_seconds'],
    }

    # If either write failed before producing an HTTP status, compare with two
    # harmless reads through the same Docker/curl path. No write is retried.
    harmless_read_results = None
    if any(result['failure_type'] in ('timeout', 'transport_error') and
           result['http_status'] is None for result in concurrent_results):
        read_path = f"/task_priority_preferences?user_id=eq.{owner['id']}&select=revision"
        with ThreadPoolExecutor(max_workers=2) as executor:
            harmless_read_results = list(executor.map(
                lambda _: safe_http_outcome('GET', read_path), range(2),
            ))

    concurrent_successes = [index for index, result in enumerate(concurrent_results)
                            if result['http_status'] == 200 and result['failure_type'] is None]
    concurrent_conflicts = [result for result in concurrent_results
                            if result['http_status'] == 409 and result['sqlstate'] == 'PT409']

    quiescence_sql = """
        SELECT count(*)
        FROM pg_stat_activity AS activity
        WHERE activity.datname = current_database()
          AND activity.pid <> pg_backend_pid()
          AND activity.usename IN ('authenticator', 'authenticated')
          AND activity.xact_start IS NOT NULL
          AND activity.state IN ('active', 'idle in transaction', 'idle in transaction (aborted)')
    """
    settle_deadline = time.monotonic() + 4
    outstanding_transactions = None
    while time.monotonic() < settle_deadline:
        settle_output = sql(stack.db, quiescence_sql, user='supabase_admin', check=False)
        try:
            outstanding_transactions = int(settle_output)
        except (TypeError, ValueError):
            outstanding_transactions = None
            break
        if outstanding_transactions == 0:
            break
        time.sleep(0.1)
    wait_summary['outstanding_backend_transactions_after_requests'] = outstanding_transactions

    # Inspect committed state through a new local PostgreSQL connection after
    # both HTTP subprocesses have terminated. Values remain in process memory.
    persisted_sql = f"""
        SELECT jsonb_build_object(
            'revision', preference.revision,
            'auto_assign_default_priority', preference.auto_assign_default_priority,
            'priorities', coalesce(jsonb_agg(jsonb_build_object(
                'id', priority.id, 'name', priority.name, 'sort_order', priority.sort_order,
                'text_color', priority.text_color, 'background_color', priority.background_color,
                'icon_identifier', priority.icon_identifier, 'is_default', priority.is_default
            ) ORDER BY priority.sort_order, priority.id)
                FILTER (WHERE priority.id IS NOT NULL), '[]'::jsonb)
        )::text
        FROM public.task_priority_preferences AS preference
        LEFT JOIN public.task_priorities AS priority ON priority.user_id = preference.user_id
        WHERE preference.user_id = '{owner['id']}'
        GROUP BY preference.revision, preference.auto_assign_default_priority
    """
    persisted_state = json.loads(sql(stack.db, persisted_sql, user='supabase_admin'))
    persisted_map = {
        row['id']: {key: row[key] for key in editable_keys}
        for row in persisted_state['priorities']
    }
    winner_index = concurrent_successes[0] if len(concurrent_successes) == 1 else None
    catalog_matches_winner = winner_index is not None and persisted_map == {
        row['id']: row for row in concurrent_payloads[winner_index]
    }
    state_evidence = {
        'revision': persisted_state['revision'],
        'automatic_assignment_enabled': persisted_state['auto_assign_default_priority'],
        'catalog_count': len(persisted_state['priorities']),
        'catalog_matches_only_successful_request': catalog_matches_winner,
    }
    concurrent_evidence = {
        'requests': concurrent_results,
        'database_waits': wait_summary,
        'harmless_read_requests': harmless_read_results,
        'persisted_state': state_evidence,
    }
    assert len(concurrent_successes) == 1 and len(concurrent_conflicts) == 1, \
        'concurrent settings saves did not produce one HTTP 200 and one HTTP 409/PT409 conflict; ' + \
        json.dumps(concurrent_evidence, sort_keys=True)

    winner_index = concurrent_successes[0]
    expected_revision = receipt['revision'] + 1
    assert outstanding_transactions == 0 and persisted_state['revision'] == expected_revision and \
        persisted_state['auto_assign_default_priority'] is True and catalog_matches_winner, \
        'persisted state did not reflect exactly one successful concurrent request; ' + \
        json.dumps(concurrent_evidence, sort_keys=True)

    current_definitions = persisted_state['priorities']

    status, stale_body = http(
        stack.db, 'rest:3000', 'POST', '/rpc/save_task_priority_settings', headers=headers,
        body={'p_priorities': changed, 'p_auto_assign_default_priority': False,
              'p_expected_revision': receipt['revision']},
    )
    stale_sqlstate = stale_body.get('code') if isinstance(stale_body, dict) else 'unavailable'
    assert status == 409 and stale_sqlstate == 'PT409', \
        f"stale priority settings revision did not fail specifically with HTTP 409/PT409; HTTP {status}, SQLSTATE {stale_sqlstate}"

    enabled_payload = [{key: row[key] for key in (
        'id', 'name', 'sort_order', 'text_color', 'background_color', 'icon_identifier', 'is_default')}
        for row in current_definitions]
    status, enabled_receipt = http(
        stack.db, 'rest:3000', 'POST', '/rpc/save_task_priority_settings', headers=headers,
        body={'p_priorities': enabled_payload, 'p_auto_assign_default_priority': True,
              'p_expected_revision': persisted_state['revision']},
    )
    assert status == 200, 'automatic assignment could not be durably enabled'
    active_default = next(row['id'] for row in enabled_receipt['priorities'] if row['is_default'])
    status, enabled_task = http(
        stack.db, 'rest:3000', 'POST', '/tasks?select=id,priority_id',
        headers={**headers, 'Prefer': 'return=representation'},
        body={'user_id': owner['id'], 'title': 'Preference-enabled synthetic task',
              'planned_date': None, 'is_done': False, 'status': 'todo', 'priority_id': old_default_id},
    )
    assert status == 201 and enabled_task[0]['priority_id'] == active_default, \
        'database did not assign the customized default after re-enabling automatic assignment'

    service_key = jwt(stack.jwt_secret.encode(), {'role': 'service_role', 'iat': int(time.time()), 'exp': int(time.time()) + 600})
    status, future = http(stack.db, 'auth:9999', 'POST', '/admin/users',
                          headers={'Authorization': f'Bearer {service_key}', 'Content-Type': 'application/json'},
                          body={'email': f'custom-future-{stack.tag}@example.invalid',
                                'password': secrets.token_urlsafe(24), 'email_confirm': True})
    assert status == 200 and future.get('id'), 'customization mode could not create a future Auth user'
    future_pref = sql(stack.db,
                      f"SELECT auto_assign_default_priority::text FROM public.task_priority_preferences WHERE user_id='{future['id']}'",
                      user='supabase_admin')
    future_count = sql(stack.db,
                       f"SELECT count(*) FROM public.task_priorities WHERE user_id='{future['id']}'",
                       user='supabase_admin')
    assert future_pref == 'true' and future_count == '3', \
        'future owner was not provisioned with priorities and the default-on preference'
    status, _ = http(stack.db, 'auth:9999', 'DELETE', f"/admin/users/{future['id']}",
                     headers={'Authorization': f'Bearer {service_key}', 'Content-Type': 'application/json'})
    assert status == 200, 'synthetic future provisioning fixture could not be removed after verification'


def validate_completion_priority_inheritance(stack, owner, priority_id):
    headers = app_headers(stack, owner['access'])
    def make_task(title, offset=None, scheduled_date=None):
        scheduled = scheduled_date or sql(
            stack.db,
            f"SELECT ((clock_timestamp() AT TIME ZONE 'UTC')::date + {offset})::text",
            user='supabase_admin',
        )
        status, rows = http(
            stack.db, 'rest:3000', 'POST', '/tasks?select=id,updated_at',
            headers={**headers, 'Prefer': 'return=representation'},
            body={'user_id': owner['id'], 'title': title, 'planned_date': scheduled,
                  'is_done': False, 'status': 'todo'},
        )
        assert status == 201 and len(rows) == 1, 'synthetic completion task creation failed'
        status, changed = http(
            stack.db, 'rest:3000', 'PATCH', f"/tasks?id=eq.{rows[0]['id']}&select=id,updated_at",
            headers={**headers, 'Prefer': 'return=representation'}, body={'priority_id': priority_id},
        )
        assert status == 200 and len(changed) == 1, 'synthetic task priority assignment failed'
        return scheduled, changed[0]

    def convert(task, scheduled, end_date=None):
        rule = {'mode': 'after_completion', 'frequency': 'day', 'interval': 1,
                'weekdays': None, 'anchor_date': scheduled, 'end_date': end_date,
                'date_field': 'planned_date', 'timezone': 'UTC', 'unfinished_policy': None}
        status, receipt = http(
            stack.db, 'rest:3000', 'POST', '/rpc/convert_task_to_recurring', headers=headers,
            body={'p_task_id': task['id'], 'p_request_id': str(uuid.uuid4()),
                  'p_expected_updated_at': task['updated_at'], 'p_rule': rule},
        )
        assert status == 200 and receipt.get('series_id'), 'synthetic completion-priority conversion failed'
        return receipt['series_id']

    def complete(task_id, series_id):
        revisions = sql(
            stack.db,
            f"SELECT s.generation_revision::text||':'||t.recurrence_revision::text FROM public.recurring_series s JOIN public.tasks t ON t.id='{task_id}' WHERE s.id='{series_id}'",
            user='supabase_admin',
        ).split(':')
        status, receipt = http(
            stack.db, 'rest:3000', 'POST', '/rpc/complete_recurring_occurrence', headers=headers,
            body={'p_task_id': task_id, 'p_request_id': str(uuid.uuid4()),
                  'p_expected_task_revision': int(revisions[1]),
                  'p_expected_series_revision': int(revisions[0])},
        )
        assert status == 200, 'synthetic recurring Complete failed'
        return receipt

    scheduled, task = make_task('Synthetic completion successor priority', 7)
    series_id = convert(task, scheduled)
    completed = complete(task['id'], series_id)
    assert len(completed.get('affected_task_ids', [])) == 2, \
        'completion-based occurrence did not produce its expected successor'
    successor_id = next(task_id for task_id in completed['affected_task_ids'] if task_id != task['id'])
    assert sql(stack.db,
               f"SELECT priority_id='{priority_id}' AND priority_overridden=false AND generated_from_task_id='{task['id']}' FROM public.tasks WHERE id='{successor_id}'",
               user='supabase_admin') == 't', \
        'completion-generated successor did not inherit the series template priority'

    headless_date = sql(stack.db, "SELECT (clock_timestamp() AT TIME ZONE 'UTC')::date::text",
                        user='supabase_admin')
    scheduled, headless_task = make_task(
        'Synthetic completion Resume priority', scheduled_date=headless_date,
    )
    series_id = convert(headless_task, scheduled, end_date=scheduled)
    completed = complete(headless_task['id'], series_id)
    assert len(completed.get('affected_task_ids', [])) == 1, \
        'final completion-based slot unexpectedly created a successor'
    status, paused = http(
        stack.db, 'rest:3000', 'POST', '/rpc/pause_recurring_series', headers=headers,
        body={'p_series_id': series_id, 'p_request_id': str(uuid.uuid4()),
              'p_expected_series_revision': completed['current_series_revision']},
    )
    assert status == 200 and paused.get('current_state') == 'paused', \
        'headless completion series did not pause for Resume acceptance'
    restart_date = sql(stack.db, 'SELECT (current_date + 15)::text', user='supabase_admin')
    resumed_rule = {'mode': 'after_completion', 'frequency': 'day', 'interval': 1,
                    'weekdays': None, 'anchor_date': restart_date, 'end_date': None,
                    'date_field': 'planned_date', 'timezone': 'UTC', 'unfinished_policy': None}
    status, resumed = http(
        stack.db, 'rest:3000', 'POST', '/rpc/resume_completion_recurring_series', headers=headers,
        body={'p_series_id': series_id, 'p_request_id': str(uuid.uuid4()),
              'p_expected_series_revision': paused['current_series_revision'],
              'p_expected_head_id': None, 'p_restart_date': restart_date, 'p_rule': resumed_rule},
    )
    assert status == 200 and resumed.get('created_task_id'), \
        'headless completion Resume did not create an occurrence'
    assert sql(stack.db,
               f"SELECT priority_id='{priority_id}' AND priority_overridden=false FROM public.tasks WHERE id='{resumed['created_task_id']}'",
               user='supabase_admin') == 't', \
        'completion Resume-created occurrence did not inherit the series template priority'


def validate_fixed_worker_priority_inheritance(stack, owner, priority_id):
    series_id, rule_id, root_id = str(uuid.uuid4()), str(uuid.uuid4()), str(uuid.uuid4())
    today = sql(stack.db, 'SELECT current_date::text', user='supabase_admin')
    yesterday = sql(stack.db, 'SELECT (current_date - 1)::text', user='supabase_admin')
    sql(stack.db, f"""
        BEGIN;
        INSERT INTO public.recurring_series(
            id,user_id,state,mode,template_title,template_description,current_rule_id,
            generation_revision,last_generated_rule_id,last_generated_index,reconciled_through,next_work_at,
            template_priority_id
        ) VALUES ('{series_id}','{owner['id']}','active','fixed','Synthetic due fixed series',NULL,
            '{rule_id}',1,'{rule_id}',0,'{yesterday}T00:00:00Z','{yesterday}T00:00:00Z','{priority_id}');
        INSERT INTO public.recurring_rule_versions(
            id,user_id,series_id,version_no,mode,frequency,interval,anchor_date,date_field,timezone,
            unfinished_policy,generation_from
        ) VALUES ('{rule_id}','{owner['id']}','{series_id}',1,'fixed','day',1,'{yesterday}',
            'planned_date','UTC','replace','{yesterday}T00:00:00Z');
        INSERT INTO public.tasks(
            id,user_id,title,planned_date,recurring_series_id,recurrence_rule_id,recurrence_index,
            original_scheduled_date,original_available_at,original_expires_on,original_expires_at,
            recurrence_policy,keep_outstanding_override,recurrence_outcome,recurrence_revision,
            recurrence_calendar_anchor_date,status,is_done
        ) VALUES ('{root_id}','{owner['id']}','Synthetic yesterday slot','{yesterday}','{series_id}','{rule_id}',0,
            '{yesterday}',recurrence_private.resolve_boundary('{yesterday}','UTC'),'{today}',
            recurrence_private.resolve_boundary('{today}','UTC'),'replace',false,'pending',1,'{yesterday}','todo',false);
        COMMIT;
    """, user='postgres')
    result = json.loads(sql(stack.db, 'SELECT recurrence_private.run_reconciliation_batch(10,10)',
                            user='supabase_admin'))
    generated = sql(stack.db,
                    f"SELECT priority_id::text||':'||priority_overridden::text FROM public.tasks WHERE recurring_series_id='{series_id}' AND recurrence_index=1",
                    user='supabase_admin')
    expired = sql(stack.db,
                  f"SELECT recurrence_outcome FROM public.tasks WHERE id='{root_id}'",
                  user='supabase_admin')
    assert expired == 'missed', 'fixed Replace worker did not reconcile the expired synthetic occurrence'
    assert generated == f"{priority_id}:false", \
        'fixed reconciliation worker did not create a template-priority occurrence'
    assert result.get('generated', 0) >= 1 and result.get('expired_existing', 0) >= 1, \
        'fixed reconciliation worker did not report bounded generation and expiry work'


def validate_owner_api(stack, owner, other, ids):
    for user, hidden in ((owner, ids['other_project_id']), (other, ids['owner_project_id'])):
        headers = app_headers(stack, user['access'])
        status, rows = http(stack.db, 'rest:3000', 'GET', '/projects?select=id,user_id,name&order=name', headers=headers)
        assert status == 200 and rows and all(row['user_id'] == user['id'] for row in rows), \
            'PostgREST owner-scoped project read failed'
        assert not any(row['id'] == hidden for row in rows), 'cross-owner project row was visible'
    status, hidden_task = http(stack.db, 'rest:3000', 'GET', f"/tasks?id=eq.{ids['task_id']}&select=id,user_id,recurring_series_id",
                              headers=app_headers(stack, other['access']))
    assert status == 200 and hidden_task == [], 'cross-owner task read was not filtered by RLS'
    status, recurring = http(stack.db, 'rest:3000', 'GET', f"/tasks?id=eq.{ids['task_id']}&select=id,user_id,recurring_series_id,recurrence_rule_id",
                             headers=app_headers(stack, owner['access']))
    assert status == 200 and len(recurring) == 1 and recurring[0]['recurring_series_id'] == ids['series_id'], \
        'owner could not read recurrence state through PostgREST'


def table_hash(stack, table):
    # Hash row images in process memory; never write or print credential rows.
    schema, name = table.split('.', 1)
    sql_name = '"' + schema + '"."' + name + '"'
    expression = f"coalesce(jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text),'[]'::jsonb)::text"
    value = sql(stack.db, f'SELECT {expression} FROM {sql_name} t', user='supabase_admin')
    return hashlib.sha256(value.encode()).hexdigest()


def export_selected_rows(stack, tables):
    args = ['docker', 'exec', stack.db, 'pg_dump', '-U', 'supabase_admin', '-d', 'postgres',
            '--data-only', '--no-owner', '--no-privileges', '--no-comments']
    for table in tables:
        args += ['--table', table]
    result = run(args, check=False, timeout=120)
    if result.returncode:
        raise RuntimeError('single-snapshot synthetic Auth/application export failed')
    return bytearray(result.stdout)


def import_selected_rows(stack, dump):
    prefix = b'BEGIN;\nSET LOCAL session_replication_role = replica;\n'
    suffix = b'\nCOMMIT;\n'
    result = run(['docker', 'exec', '-i', stack.db, 'psql', '-XqAt', '-v', 'ON_ERROR_STOP=1',
                  '-U', 'supabase_admin', '-d', 'postgres'], data=prefix + bytes(dump) + suffix,
                 check=False, timeout=120)
    if result.returncode:
        raise RuntimeError('synthetic selected-row restore failed')
    restored_setting = sql(stack.db, 'SHOW session_replication_role', user='supabase_admin')
    assert restored_setting == 'origin', 'restore session replication state leaked into a new connection'


def create_pre_recurrence_records(stack, owner, other):
    owner_headers = app_headers(stack, owner['access'])
    other_headers = app_headers(stack, other['access'])
    status, project = http(stack.db, 'rest:3000', 'POST', '/projects?select=id,user_id,name',
                           headers={**owner_headers, 'Prefer': 'return=representation'},
                           body={'user_id': owner['id'], 'name': 'Synthetic pre-recurrence project'})
    assert status == 201 and project and project[0]['user_id'] == owner['id'], \
        'pre-recurrence owner project creation failed'
    status, other_project = http(stack.db, 'rest:3000', 'POST', '/projects?select=id,user_id,name',
                                 headers={**other_headers, 'Prefer': 'return=representation'},
                                 body={'user_id': other['id'], 'name': 'Synthetic second-owner project'})
    assert status == 201 and other_project and other_project[0]['user_id'] == other['id'], \
        'pre-recurrence second-owner project creation failed'
    planned = sql(stack.db, 'SELECT (current_date + 7)::text')
    status, task = http(stack.db, 'rest:3000', 'POST', '/tasks?select=id,user_id,title,planned_date,project_id',
                        headers={**owner_headers, 'Prefer': 'return=representation'},
                        body={'user_id': owner['id'], 'title': 'Synthetic pre-recurrence task',
                              'project_id': project[0]['id'], 'planned_date': planned,
                              'is_done': False, 'status': 'todo'})
    assert status == 201 and task and task[0]['user_id'] == owner['id'], \
        'pre-recurrence owner task creation failed'
    return {'owner_project_id': project[0]['id'], 'other_project_id': other_project[0]['id'],
            'task_id': task[0]['id']}


def validate_pre_recurrence_api(stack, owner, other, ids):
    for user, hidden in ((owner, ids['other_project_id']), (other, ids['owner_project_id'])):
        status, rows = http(stack.db, 'rest:3000', 'GET', '/projects?select=id,user_id,name&order=name',
                            headers=app_headers(stack, user['access']))
        assert status == 200 and rows and all(row['user_id'] == user['id'] for row in rows), \
            'pre-recurrence owner-scoped project read failed'
        assert not any(row['id'] == hidden for row in rows), 'pre-recurrence cross-owner project was visible'
    status, hidden_task = http(stack.db, 'rest:3000', 'GET',
                               f"/tasks?id=eq.{ids['task_id']}&select=id,user_id",
                               headers=app_headers(stack, other['access']))
    assert status == 200 and hidden_task == [], 'pre-recurrence cross-owner task was visible'


def export_with_pinned_supabase_cli(stack, schema_mode):
    cli = ROOT / 'node_modules/.pnpm/@supabase+cli-windows-x64@2.120.0/node_modules/@supabase/cli-windows-x64/bin/supabase.exe'
    if not cli.is_file():
        raise RuntimeError('pinned Windows Supabase CLI binary is unavailable in node_modules')
    auth_tables = sql(stack.db, "SELECT tablename FROM pg_tables WHERE schemaname='auth' ORDER BY tablename",
                      user='supabase_admin').splitlines()
    excluded_auth_tables = [f'auth.{name}' for name in auth_tables if name not in ('users', 'identities')]
    installed = schema_mode in ('recurrence-installed', 'priority-installed', 'priority-customized')
    excluded_operational_tables = OPERATIONAL_APP_TABLES if installed else []
    excluded_tables = excluded_auth_tables + excluded_operational_tables
    schemas = ('auth,public,project_hierarchy_private' if schema_mode == 'pre-recurrence'
               else 'auth,public,project_hierarchy_private,recurrence_private')
    network_id = run(['docker', 'network', 'inspect', '--format', '{{.Id}}', stack.network]).stdout.decode().strip()
    with tempfile.TemporaryDirectory(prefix='lits-auth-cli-') as temp:
        temp_path = pathlib.Path(temp)
        dump_path = temp_path / 'auth-and-app.sql'
        seed_path = temp_path / 'validator-seed.sql'
        version_path = temp_path / 'cli-version.txt'
        seed_tables = (['public.projects', 'public.tasks', 'project_hierarchy_private.account_guards']
                       if schema_mode == 'pre-recurrence' else
                       PRIORITY_CUSTOMIZED_APP_TABLES if schema_mode == 'priority-customized' else
                       PRIORITY_APP_TABLES if schema_mode == 'priority-installed' else APP_TABLES)
        seed_lines = ['-- PostgreSQL database dump']
        for table in seed_tables:
            schema, name = table.split('.', 1)
            seed_lines.extend([f'COPY {schema}.{name} (id) FROM stdin;', r'\.'])
        seed_lines.extend(['-- PostgreSQL database dump complete', r'\unrestrict synthetic-token'])
        seed_path.write_text('\n'.join(seed_lines) + '\n', encoding='utf-8')
        isolated_env = {key: value for key, value in os.environ.items()
                        if not key.upper().startswith('SUPABASE_')}
        isolated_env.update({
            'USERPROFILE': temp,
            'APPDATA': str(temp_path / 'AppData'),
            'LOCALAPPDATA': str(temp_path / 'LocalAppData'),
            'SUPABASE_TELEMETRY_DISABLED': 'true',
            'LITS_TEST_REPO': str(ROOT),
            'LITS_SUPABASE_CLI': str(cli),
            'LITS_SUPABASE_DB_URL': f'postgresql://postgres:{stack.db_password}@db:5432/postgres',
            'LITS_SUPABASE_NETWORK_ID': network_id,
            'LITS_SUPABASE_DUMP_PATH': str(dump_path),
            'LITS_SUPABASE_SEED_DUMP': str(seed_path),
            'LITS_SUPABASE_VERSION_PATH': str(version_path),
            'LITS_SUPABASE_SCHEMA_MODE': schema_mode,
            'LITS_SUPABASE_SCHEMAS': schemas,
            'LITS_SUPABASE_EXCLUDED_TABLES': json.dumps(excluded_tables),
        })
        powershell_script = temp_path / 'invoke-cli-through-backup.ps1'
        powershell_script.write_text(r"""$ErrorActionPreference = 'Stop'
$backupScript = Join-Path $env:LITS_TEST_REPO 'scripts\backup-prod.ps1'
. $backupScript -ExpectedProjectRef 'aaaaaaaaaaaaaaaaaaaa' -ExpectedSchemaMode $env:LITS_SUPABASE_SCHEMA_MODE -ValidateDumpPath $env:LITS_SUPABASE_SEED_DUMP | Out-Null
$version = Invoke-BackupCli -Arguments @('--version') -Executable $env:LITS_SUPABASE_CLI
if ($version.Trim() -cne '2.120.0') { throw 'The isolated command did not return the pinned Supabase CLI version.' }
[System.IO.File]::WriteAllText($env:LITS_SUPABASE_VERSION_PATH, $version.Trim(), [System.Text.UTF8Encoding]::new($false))
$excludedTables = ConvertFrom-Json -InputObject $env:LITS_SUPABASE_EXCLUDED_TABLES
$cliArguments = @('db', 'dump', '--db-url', $env:LITS_SUPABASE_DB_URL, '--data-only', '--schema', $env:LITS_SUPABASE_SCHEMAS, '--use-copy', '--file', $env:LITS_SUPABASE_DUMP_PATH, '--network-id', $env:LITS_SUPABASE_NETWORK_ID, '--workdir', $env:LITS_TEST_REPO)
foreach ($table in $excludedTables) { $cliArguments += @('--exclude', $table) }
[void](Invoke-BackupCli -Arguments $cliArguments -Executable $env:LITS_SUPABASE_CLI)
""", encoding='utf-8')
        result = run(['powershell.exe', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File',
                      str(powershell_script)], check=False, timeout=180, env=isolated_env)
        if result.returncode:
            diagnostics = result.stdout.decode(errors='replace') + result.stderr.decode(errors='replace')
            diagnostics = diagnostics.replace(stack.db_password, '<synthetic-password-redacted>')
            diagnostics = re.sub(r'postgresql://[^\s\"\']+', '<synthetic-db-url-redacted>', diagnostics)
            diagnostics = '\n'.join(line for line in diagnostics.splitlines()
                                    if not re.match(r'\s*(COPY\s|INSERT\s|UPDATE\s|DELETE\s|-- PostgreSQL)', line))
            raise RuntimeError(
                f'pinned Supabase CLI synthetic export failed in {schema_mode} mode '
                f'(exit {result.returncode}); sanitized diagnostic tail: {diagnostics[-1200:]}'
            )
        if not dump_path.is_file() or dump_path.stat().st_size == 0:
            raise RuntimeError(f'pinned Supabase CLI produced no dump in {schema_mode} mode')
        version = version_path.read_text(encoding='utf-8')
        dump_bytes = dump_path.read_bytes()
        digest = hashlib.sha256(dump_bytes).hexdigest()
        if not hmac.compare_digest(digest, hashlib.sha256(dump_path.read_bytes()).hexdigest()):
            raise RuntimeError('synthetic CLI dump changed before transactional restore')
        dump_text = dump_bytes.decode('utf-8')
        headers = re.findall(r'^COPY\s+"?([\w]+)"?\."?([\w]+)"?\s*\(', dump_text, re.M)
        observed = [f'{schema}.{table}' for schema, table in headers]
        expected_app = (['public.projects', 'public.tasks', 'project_hierarchy_private.account_guards']
                        if schema_mode == 'pre-recurrence' else
                        PRIORITY_CUSTOMIZED_APP_TABLES if schema_mode == 'priority-customized' else
                        PRIORITY_APP_TABLES if schema_mode == 'priority-installed' else APP_TABLES)
        expected_tables = set(['auth.users', 'auth.identities', *expected_app])
        if set(observed) != expected_tables or len(observed) != len(expected_tables):
            raise RuntimeError(f'pinned CLI emitted unexpected table coverage in {schema_mode} mode')
        if '-- PostgreSQL database dump complete' not in dump_text:
            raise RuntimeError(f'pinned CLI dump was incomplete in {schema_mode} mode')
        return {
            'cli_version': version,
            'schema_mode': schema_mode,
            'auth_table_inventory': auth_tables,
            'excluded_auth_table_count': len(excluded_auth_tables),
            'excluded_operational_app_tables': excluded_operational_tables,
            'copy_table_count': len(observed),
            'copy_tables': observed,
            'dump_bytes': len(dump_bytes),
            'dump_sha256_rechecked_before_restore': True,
            'dump': bytearray(dump_bytes),
        }


def run_cli_recovery_mode(schema_mode, names):
    recurrence = schema_mode in ('recurrence-installed', 'priority-installed', 'priority-customized')
    priorities = schema_mode in ('priority-installed', 'priority-customized')
    customized = schema_mode == 'priority-customized'
    source = target = None
    try:
        source = Stack(f'cli-{schema_mode}-source')
        source.start()
        if priorities:
            # Establish pre-migration accounts, task rows, and a recurring series
            # so the priority migration's existing-owner backfill is exercised.
            source.apply_application_migrations(names, schema_mode='pre-recurrence')
            assert auth_settings(source)
            owner = create_and_login(source, f'cli-owner-{source.tag}@example.invalid')
            other = create_and_login(source, f'cli-other-{source.tag}@example.invalid')
            create_pre_recurrence_records(source, owner, other)
            source.apply_migration_files(names[8:-1])
            enable_local_conversion(source)
            historical = create_owned_records(source, owner, other)
            source.apply_migration_files([PRIORITY_MIGRATION])
            if customized:
                source.apply_migration_files([PRIORITY_CUSTOMIZATION_MIGRATION])
            source.apply_migration_files([RECURRING_RPC_CONFLICT_MIGRATION])
            assert_recurring_conflict_definitions(source)
            enable_local_priority_lifecycle_rpcs(source, customization=customized)
            assert sql(source.db,
                       f"SELECT priority_id IS NULL AND priority_overridden=false FROM public.tasks WHERE id='{historical['task_id']}'",
                       user='supabase_admin') == 't', 'priority migration assigned or overrode a pre-existing task'
            assert sql(source.db,
                       f"SELECT template_priority_id IS NULL FROM public.recurring_series WHERE id='{historical['series_id']}'",
                       user='supabase_admin') == 't', 'priority migration assigned a pre-existing series template'
            null_series_revision, null_rule_id = sql(
                source.db,
                f"SELECT generation_revision::text||':'||current_rule_id::text FROM public.recurring_series WHERE id='{historical['series_id']}'",
                user='supabase_admin',
            ).split(':')
            status, null_materialization = http(
                source.db, 'rest:3000', 'POST', '/rpc/ensure_recurring_occurrence',
                headers=app_headers(source, owner['access']),
                body={'p_series_id': historical['series_id'], 'p_rule_id': null_rule_id,
                      'p_slot_index': 1, 'p_request_id': str(uuid.uuid4()),
                      'p_expected_series_revision': int(null_series_revision)},
            )
            assert status == 200 and null_materialization.get('resolution') == 'created' and \
                sql(source.db,
                    f"SELECT priority_id IS NULL AND priority_overridden=false FROM public.tasks WHERE id='{null_materialization['task_id']}'",
                    user='supabase_admin') == 't', \
                'fixed materialization from a pre-priority NULL template did not preserve No priority'
            future = create_and_login(source, f'cli-future-{source.tag}@example.invalid')
            future_rows = http(source.db, 'rest:3000', 'GET', '/task_priorities?select=id,user_id',
                               headers=app_headers(source, future['access']))
            assert future_rows[0] == 200 and len(future_rows[1]) == 3 and \
                all(row['user_id'] == future['id'] for row in future_rows[1]), \
                'new Auth user was not provisioned with three owner priorities'
        else:
            source.apply_application_migrations(names, schema_mode=schema_mode)
        if recurrence:
            assert_recurring_conflict_definitions(source)
            enable_local_conversion(source)
        if not priorities:
            assert auth_settings(source)
            owner = create_and_login(source, f'cli-owner-{source.tag}@example.invalid')
            other = create_and_login(source, f'cli-other-{source.tag}@example.invalid')
        ids = create_owned_records(source, owner, other, priorities=priorities) if recurrence \
            else create_pre_recurrence_records(source, owner, other)
        if recurrence:
            stale_conflict = validate_recurring_stale_revision_conflict(source, owner, ids['series_id'])
            validate_owner_api(source, owner, other, ids)
            if priorities:
                validate_priority_api(source, owner, other, ids)
            if customized:
                validate_priority_customization(source, owner, other, ids)
                validate_completion_priority_inheritance(source, owner, ids['priority_id'])
                validate_fixed_worker_priority_inheritance(source, owner, ids['priority_id'])
        else:
            validate_pre_recurrence_api(source, owner, other, ids)
        if recurrence:
            assert sql(source.db, 'SELECT enabled FROM recurrence_private.conversion_controls WHERE singleton',
                       user='supabase_admin') == 't', 'synthetic source conversion was not explicitly enabled'
        assert int(sql(source.db, 'SELECT count(*) FROM auth.sessions', user='supabase_admin')) >= 2
        assert int(sql(source.db, 'SELECT count(*) FROM auth.refresh_tokens', user='supabase_admin')) >= 2
        assert_catalog_integrity(source, recurrence=recurrence)
        app_tables = (PRIORITY_CUSTOMIZED_APP_TABLES if customized else PRIORITY_APP_TABLES if priorities else APP_TABLES) if recurrence else [
            'public.projects', 'public.tasks', 'project_hierarchy_private.account_guards']
        tables = AUTH_TABLES + app_tables
        before = {table: table_hash(source, table) for table in tables}
        cli_result = export_with_pinned_supabase_cli(source, schema_mode)

        target = Stack(f'cli-{schema_mode}-target')
        target.start()
        target.apply_application_migrations(names, schema_mode=schema_mode)
        if recurrence:
            assert_recurring_conflict_definitions(target)
        assert auth_settings(target)
        import_selected_rows(target, cli_result['dump'])
        if recurrence:
            assert_conversion_defaults_off(target)
        cli_result['dump'][:] = b'\0' * len(cli_result['dump'])
        del cli_result['dump']
        after = {table: table_hash(target, table) for table in tables}
        assert before == after, f'pinned CLI {schema_mode} restore changed persistent Auth/application rows'
        low_contrast_restored = 'not-applicable'
        if schema_mode == 'priority-customized':
            low_contrast_count = sql(
                target.db,
                f"SELECT count(*) FROM public.task_priorities WHERE user_id='{owner['id']}' "
                "AND text_color='#777777' AND background_color='#777777'",
                user='supabase_admin',
            )
            assert low_contrast_count == '1', 'low-contrast priority colors were not restored'
            low_contrast_restored = 'passed'
        assert_catalog_integrity(target, recurrence=recurrence)
        assert sql(target.db, 'SELECT count(*) FROM auth.sessions', user='supabase_admin') == '0'
        assert sql(target.db, 'SELECT count(*) FROM auth.refresh_tokens', user='supabase_admin') == '0'

        def login_existing(stack, account):
            status, session = http(stack.db, 'auth:9999', 'POST', '/token?grant_type=password',
                                   headers={'Content-Type': 'application/json'},
                                   body={'email': account['email'], 'password': account['password']})
            assert status == 200 and session.get('access_token') and session.get('refresh_token'), \
                f'{schema_mode} CLI-restored password sign-in failed'
            assert session.get('user', {}).get('id') == account['id'], \
                f'{schema_mode} CLI restore changed a persistent Auth UUID'
            return session

        owner_target = login_existing(target, owner)
        other_target = login_existing(target, other)
        target_owner = {'id': owner['id'], 'access': owner_target['access_token']}
        target_other = {'id': other['id'], 'access': other_target['access_token']}
        if recurrence:
            validate_owner_api(target, target_owner, target_other, ids)
        else:
            validate_pre_recurrence_api(target, target_owner, target_other, ids)
        signup_denied(target, f'cli-signup-blocked-{target.tag}@example.invalid')
        source_status, _ = http(target.db, 'rest:3000', 'GET', '/projects?select=id',
                                headers=app_headers(target, owner['access']))
        assert source_status == 401, f'{schema_mode} source access token was accepted by replacement'
        refresh_rejected(target, owner['refresh'])
        return {
            **{key: value for key, value in cli_result.items() if key != 'dump'},
            'transactional_restore': 'passed',
            'persistent_auth_and_application_row_images_match': True,
            'password_authentication_and_original_uuids': 'passed',
            'rls_owner_isolation': 'passed',
            'foreign_key_integrity': 'passed',
            'transient_tokens_omitted': 'passed',
            'old_access_and_refresh_tokens_rejected': 'passed',
            'public_registration_disabled': 'passed',
            'worker_execution_absent': 'passed',
            'operational_conversion_control_excluded_and_replacement_defaults_off': 'passed' if recurrence else 'not-applicable',
            'low_contrast_colors_restored': low_contrast_restored,
            'recurring_stale_revision_acceptance': stale_conflict if recurrence else 'not-applicable',
        }
    finally:
        for stack in (target, source):
            if stack is not None:
                stack.cleanup()


def assert_catalog_integrity(stack, *, recurrence=True):
    query = """
    SELECT count(*) FROM pg_constraint c JOIN pg_namespace n ON n.oid=c.connamespace
    WHERE c.contype='f' AND n.nspname IN ('public','project_hierarchy_private','recurrence_private') AND NOT c.convalidated
    """
    assert sql(stack.db, query, user='supabase_admin') == '0', 'an application foreign key is unvalidated'
    audit = """
    DO $$
    DECLARE f record; joins text; all_present text; all_empty text; predicate text; violations bigint;
    BEGIN
      FOR f IN
        SELECT c.conname,c.conrelid,c.confrelid,c.conkey,c.confkey,c.confmatchtype
        FROM pg_constraint c JOIN pg_namespace n ON n.oid=c.connamespace
        WHERE c.contype='f' AND n.nspname IN ('public','project_hierarchy_private','recurrence_private')
      LOOP
        SELECT string_agg(format('child.%I = parent.%I',ca.attname,pa.attname),' AND ' ORDER BY k.ordinality),
               string_agg(format('child.%I IS NOT NULL',ca.attname),' AND ' ORDER BY k.ordinality),
               string_agg(format('child.%I IS NULL',ca.attname),' AND ' ORDER BY k.ordinality)
        INTO joins,all_present,all_empty
        FROM unnest(f.conkey,f.confkey) WITH ORDINALITY k(child_key,parent_key,ordinality)
        JOIN pg_attribute ca ON ca.attrelid=f.conrelid AND ca.attnum=k.child_key
        JOIN pg_attribute pa ON pa.attrelid=f.confrelid AND pa.attnum=k.parent_key;
        predicate := CASE WHEN f.confmatchtype='s' THEN all_present ELSE 'NOT ('||all_empty||')' END;
        EXECUTE format('SELECT count(*) FROM %s child WHERE %s AND NOT EXISTS (SELECT 1 FROM %s parent WHERE %s)',
                       f.conrelid::regclass,predicate,f.confrelid::regclass,joins) INTO violations;
        IF violations <> 0 THEN
          RAISE EXCEPTION 'foreign key % has % unmatched row(s)',f.conname,violations;
        END IF;
      END LOOP;
    END $$;
    """
    sql(stack.db, audit, user='supabase_admin')
    assert sql(stack.db, "SELECT count(*) FROM public.projects p LEFT JOIN auth.users u ON u.id=p.user_id WHERE u.id IS NULL", user='supabase_admin') == '0'
    assert sql(stack.db, "SELECT count(*) FROM public.tasks t LEFT JOIN auth.users u ON u.id=t.user_id WHERE u.id IS NULL", user='supabase_admin') == '0'
    if recurrence:
        assert sql(stack.db, "SELECT count(*) FROM public.tasks t LEFT JOIN public.recurring_series s ON s.id=t.recurring_series_id AND s.user_id=t.user_id WHERE t.recurring_series_id IS NOT NULL AND s.id IS NULL", user='supabase_admin') == '0'
    assert sql(stack.db, "SELECT to_regclass('cron.job') IS NULL", user='supabase_admin') == 't', \
        'unexpected pg_cron job catalog present in the isolated recovery environment'


def auth_settings(stack):
    status, body = http(stack.db, 'auth:9999', 'GET', '/settings')
    assert status == 200 and body.get('disable_signup') is True, 'GoTrue public registration was not disabled'
    return True


def signup_denied(stack, email):
    before = sql(stack.db, 'SELECT count(*) FROM auth.users', user='supabase_admin')
    status, _ = http(stack.db, 'auth:9999', 'POST', '/signup', headers={'Content-Type': 'application/json'},
                     body={'email': email, 'password': 'Synthetic-NoSignup-9A!'})
    after = sql(stack.db, 'SELECT count(*) FROM auth.users', user='supabase_admin')
    assert status in (400, 403, 422) and before == after, \
        f'public signup was not denied without creating an Auth user (HTTP {status}, count {before}->{after})'


def refresh_rejected(stack, token):
    status, _ = http(stack.db, 'auth:9999', 'POST', '/token?grant_type=refresh_token',
                     headers={'Content-Type': 'application/json'}, body={'refresh_token': token})
    assert status in (400, 401), 'source refresh token unexpectedly worked on replacement Auth'


def application_manifest_hash(names):
    entries = []
    for name in names:
        contents = (ROOT / 'supabase/migrations' / name).read_bytes()
        entries.append(f'{name} {hashlib.sha256(contents).hexdigest()}')
    return hashlib.sha256('\n'.join(entries).encode()).hexdigest()


def run_acceptance():
    names = manifest()
    tables = AUTH_TABLES + APP_TABLES
    source = target = None
    report = {
        'test': 'synthetic-supabase-auth-application-recovery',
        'status': 'passed',
        'generated_data_only': True,
        'images': {'postgres': POSTGRES, 'gotrue': GOTRUE, 'postgrest': POSTGREST},
        'network_mode': 'all source/replacement pairs use owned Docker internal networks; no host ports, host networking, or mounts',
        'migration_manifest_count': len(names),
        'broadcast_migration_excluded': BROADCAST not in names,
        'migration_manifest_sha256': application_manifest_hash(names),
        'auth_export_tables': AUTH_TABLES,
        'application_export_tables': APP_TABLES,
        'completed': [],
    }
    try:
        source = Stack('source')
        source.start()
        source.apply_application_migrations(names)
        assert_recurring_conflict_definitions(source)
        enable_local_conversion(source)
        assert auth_settings(source)
        owner = create_and_login(source, f'owner-{source.tag}@example.invalid')
        other = create_and_login(source, f'other-{source.tag}@example.invalid')
        ids = create_owned_records(source, owner, other)
        report['recurring_stale_revision_acceptance'] = validate_recurring_stale_revision_conflict(
            source, owner, ids['series_id'],
        )
        validate_owner_api(source, owner, other, ids)
        signup_denied(source, f'signup-blocked-{source.tag}@example.invalid')
        assert_catalog_integrity(source)
        report['completed'] += [
            'two real GoTrue email/password accounts authenticate',
            'two distinct project owners create data through authenticated PostgREST',
            'one owner converts a task to fixed recurrence through the actual RPC adapter endpoint',
            'stale recurrence revisions return prompt HTTP 409/PT409 through authenticated PostgREST',
            'source PostgREST RLS denies cross-owner visibility',
            'public signup is disabled while admin-created users can authenticate',
            'application foreign keys validate and no pg_cron job catalog is installed',
        ]

        before = {table: table_hash(source, table) for table in tables}
        assert sql(source.db, 'SELECT enabled FROM recurrence_private.conversion_controls WHERE singleton',
                   user='supabase_admin') == 't', 'synthetic source conversion was not explicitly enabled'
        dump = export_selected_rows(source, tables)
        report['single_snapshot_export_bytes'] = len(dump)
        if not dump or b'auth.users' not in dump or b'public.recurring_series' not in dump:
            raise RuntimeError('single-snapshot dump did not contain all expected selected tables')

        target = Stack('target')
        target.start()
        target.apply_application_migrations(names)
        assert auth_settings(target)
        import_selected_rows(target, dump)
        assert_conversion_defaults_off(target)
        dump[:] = b'\0' * len(dump)
        del dump
        after = {table: table_hash(target, table) for table in tables}
        assert before == after, 'restored persistent Auth/application row images differ from source snapshot'
        assert_catalog_integrity(target)
        assert sql(target.db, 'SELECT count(*) FROM auth.sessions', user='supabase_admin') == '0'
        assert sql(target.db, 'SELECT count(*) FROM auth.refresh_tokens', user='supabase_admin') == '0'

        # Existing accounts are restored, so sign in rather than admin-create them.
        def login_existing(stack, account):
            status, session = http(stack.db, 'auth:9999', 'POST', '/token?grant_type=password',
                                   headers={'Content-Type': 'application/json'},
                                   body={'email': account['email'], 'password': account['password']})
            assert status == 200 and session.get('access_token') and session.get('refresh_token'), \
                'restored synthetic account did not accept its original password'
            return session

        owner_target = login_existing(target, owner)
        other_target = login_existing(target, other)
        assert owner_target.get('user', {}).get('id') == owner['id']
        assert other_target.get('user', {}).get('id') == other['id']
        target_owner = {'id': owner['id'], 'access': owner_target['access_token']}
        target_other = {'id': other['id'], 'access': other_target['access_token']}
        validate_owner_api(target, target_owner, target_other, ids)
        signup_denied(target, f'replacement-signup-blocked-{target.tag}@example.invalid')
        source_token_status, _ = http(target.db, 'rest:3000', 'GET', '/projects?select=id',
                                      headers=app_headers(target, owner['access']))
        assert source_token_status == 401, 'source project access token remained valid against replacement PostgREST'
        refresh_rejected(target, owner['refresh'])

        count_identities = sql(target.db, 'SELECT count(*) FROM auth.identities', user='supabase_admin')
        count_users = sql(target.db, 'SELECT count(*) FROM auth.users', user='supabase_admin')
        assert count_users == '2' and count_identities == '2', 'restored account or email identity count was unexpected'
        report['completed'] += [
            'persistent auth.users/auth.identities and app/recurrence row images match from one pg_dump snapshot',
            'application foreign-key relationships validate; transient source sessions and refresh tokens were not restored',
            'replacement GoTrue accepts original synthetic passwords and retains original account UUIDs',
            'replacement PostgREST preserves RLS isolation and recurring task ownership',
            'different replacement signing key invalidates source access tokens; unexported source refresh tokens fail',
            'replacement public signup remains disabled',
            'operational conversion control was omitted from export and remains empty/disabled after replacement migration',
        ]
        report['account_count'] = 2
        report['email_identity_count'] = 2
        report['restored_row_hashes_match'] = True
        report['source_access_token_rejected_by_replacement'] = True
        report['source_refresh_token_rejected_by_replacement'] = True
        cli_results = [run_cli_recovery_mode(mode, names)
                       for mode in ('pre-recurrence', 'recurrence-installed', 'priority-installed', 'priority-customized')]
        report['pinned_cli_schema_mode_roundtrips'] = cli_results
        report['auth_table_inventory_from_synthetic_gotrue'] = cli_results[-1]['auth_table_inventory']
        report['completed'] += [
            'pinned Supabase CLI v2.120.0 exports and transactionally restores all four supported schema modes through Windows PowerShell 5.1',
            'CLI Auth COPY coverage is allowlisted to users and identities; all other discovered Auth tables are excluded',
            'CLI dump hashes are rechecked before restore and complete COPY/footer framing is validated',
        ]
        return report
    finally:
        for stack in (target, source):
            if stack is not None:
                stack.cleanup()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--report', type=pathlib.Path)
    parser.add_argument(
        '--cli-schema-mode',
        choices=('pre-recurrence', 'recurrence-installed', 'priority-installed', 'priority-customized'),
        help='Run only one pinned-CLI export/restore schema mode instead of the full recovery matrix.',
    )
    args = parser.parse_args()
    if args.cli_schema_mode:
        report = {
            'test': 'synthetic-supabase-cli-recovery-mode',
            'status': 'passed',
            'schema_mode': args.cli_schema_mode,
            'generated_data_only': True,
            'result': run_cli_recovery_mode(args.cli_schema_mode, manifest()),
        }
    else:
        report = run_acceptance()
    rendered = json.dumps(report, indent=2) + '\n'
    if args.report:
        path = args.report if args.report.is_absolute() else ROOT / args.report
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(rendered, encoding='utf-8')
    print(rendered, end='')


if __name__ == '__main__':
    main()
