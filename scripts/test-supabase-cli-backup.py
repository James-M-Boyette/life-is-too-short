"""Exercise the pinned Supabase CLI against an isolated synthetic PostgreSQL target.

The database and pg_dump helper share a uniquely owned Docker internal network.
No ports are published, the network has no external route, and all data is synthetic.
Run: python -B scripts/test-supabase-cli-backup.py
"""
import json
import hashlib
import os
import pathlib
import re
import subprocess
import tempfile
import time
import uuid

ROOT = pathlib.Path(__file__).resolve().parents[1]
IMAGE = 'public.ecr.aws/supabase/postgres:17.11.0.004'
LABEL = 'life-is-too-short.disposable'
OWNER = str(uuid.UUID(int=88001))


def run(args, *, input=None, check=True, timeout=90, env=None):
    result = subprocess.run(args, input=input, text=True, encoding='utf-8',
                            stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                            check=False, timeout=timeout, env=env)
    if check and result.returncode:
        raise RuntimeError(f"Command failed ({result.returncode}): {args[0]} {args[1:]}\n{result.stdout[-2000:]}")
    return result


def main():
    network = 'litsbackupcli-' + uuid.uuid4().hex[:12]
    container = 'litsbackupdb-' + uuid.uuid4().hex[:12]
    owned = False
    result = {'cli_version': None, 'target': 'synthetic local PostgreSQL only'}
    try:
        network_id = run(['docker', 'network', 'create', '--internal', '--label', f'{LABEL}=supabase-cli-backup', network]).stdout.strip()
        owned = True
        network_info = json.loads(run(['docker', 'network', 'inspect', network_id]).stdout)[0]
        if not network_info.get('Internal') or network_info['Name'] != network:
            raise RuntimeError('Docker network is not the expected isolated internal network')

        command = "mkdir -p /tmp/lits-db; initdb -D /tmp/lits-db --auth-local=trust --auth-host=trust -U postgres >/tmp/init.log && printf 'host all all 0.0.0.0/0 trust\\nhost all all ::/0 trust\\n' >> /tmp/lits-db/pg_hba.conf && exec postgres -D /tmp/lits-db -c hba_file=/tmp/lits-db/pg_hba.conf -c listen_addresses='*' -c unix_socket_directories=/tmp"
        run(['docker', 'run', '--detach', '--rm', '--network', network_id, '--name', container,
             '--label', f'{LABEL}=supabase-cli-backup', '--env', 'PGHOST=/tmp', '--user', 'postgres',
             '--entrypoint', '/bin/sh', IMAGE, '-c', command])
        deadline = time.monotonic() + 45
        while time.monotonic() < deadline:
            ready = run(['docker', 'exec', container, 'pg_isready', '-U', 'postgres'], check=False)
            if ready.returncode == 0:
                break
            time.sleep(0.25)
        else:
            logs = run(['docker', 'logs', container], check=False).stdout[-1500:]
            raise RuntimeError('Synthetic PostgreSQL did not become ready: ' + logs)

        inspected = run(['docker', 'inspect', '--format', '{{json .HostConfig}}|{{json .NetworkSettings.Ports}}|{{json .NetworkSettings.Networks}}|{{index .Config.Labels "life-is-too-short.disposable"}}', container]).stdout.strip()
        host_text, ports_text, networks_text, label = inspected.split('|', 3)
        host, ports, attached = json.loads(host_text), json.loads(ports_text), json.loads(networks_text)
        if host.get('NetworkMode') != network_id or host.get('PortBindings') or any(ports.values()) or label != 'supabase-cli-backup' or set(attached) != {network}:
            raise RuntimeError('Database container published a port or escaped its owned internal network: ' + json.dumps({'host': host.get('NetworkMode'), 'ports': ports, 'attached': list(attached), 'label': label}))

        roles = "CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS; CREATE ROLE authenticator LOGIN NOINHERIT; GRANT anon,authenticated,service_role TO authenticator; CREATE DATABASE hierarchy;"
        run(['docker', 'exec', '-i', container, 'psql', '-XqAt', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', 'postgres'], input=roles)
        run(['docker', 'exec', '-i', container, 'psql', '-XqAt', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', 'hierarchy'], input="CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY); CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$; GRANT USAGE ON SCHEMA auth TO anon,authenticated,service_role;")

        approved_manifest = json.loads((ROOT / 'scripts/backup-migration-manifest.json').read_text(encoding='utf-8'))
        entries = approved_manifest.get('approvedMigrationFiles', [])
        if approved_manifest.get('manifestVersion') != 1 or len(entries) != 22:
            raise RuntimeError('Exact approved migration source set is not present')
        migrations = []
        for entry in entries:
            migration = ROOT / 'supabase/migrations' / entry['name']
            if not migration.is_file():
                raise RuntimeError('A migration differs from the exact approved source manifest')
            canonical_source = migration.read_bytes().replace(b'\r\n', b'\n').replace(b'\r', b'\n')
            if hashlib.sha256(canonical_source).hexdigest() != entry['sha256']:
                raise RuntimeError('A migration differs from the exact approved source manifest')
            migrations.append(migration)
        for migration in migrations:
            if migration.name < '20261109020000_enforce_project_hierarchy_integrity.sql':
                sql = migration.read_text(encoding='utf-8')
                run(['docker', 'exec', '-i', container, 'psql', '-XqAt', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', 'hierarchy'], input=sql)
        for migration in migrations[4:]:
            sql = migration.read_text(encoding='utf-8')
            run(['docker', 'exec', '-i', container, 'psql', '-XqAt', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', 'hierarchy'], input=sql)
        run(['docker', 'exec', container, 'psql', '-XqAt', '-U', 'postgres', '-d', 'hierarchy', '-c', f"INSERT INTO auth.users(id) VALUES ('{OWNER}'); INSERT INTO public.projects(user_id,name) VALUES ('{OWNER}','Synthetic CLI backup project'); INSERT INTO public.tasks(user_id,title) VALUES ('{OWNER}','Synthetic CLI backup task');"])

        cli = ROOT / 'node_modules/.pnpm/@supabase+cli-windows-x64@2.120.0/node_modules/@supabase/cli-windows-x64/bin/supabase.exe'
        if not cli.exists():
            raise RuntimeError('Pinned Windows Supabase CLI binary is unavailable in node_modules')
        expected = {
            ('public', 'projects'), ('public', 'tasks'), ('project_hierarchy_private', 'account_guards'),
            ('public', 'recurring_series'), ('public', 'recurring_rule_versions'),
            ('recurrence_private', 'action_receipts'), ('recurrence_private', 'completion_restart_origins'),
            ('recurrence_private', 'generation_progress'), ('recurrence_private', 'reconciliation_budgets'),
            ('recurrence_private', 'reconciliation_turns'),
        }
        operational_exclusions = {('recurrence_private', 'conversion_controls')}
        run([
            'docker', 'exec', container, 'psql', '-XqAt', '-U', 'postgres', '-d', 'hierarchy',
            '-c', "INSERT INTO recurrence_private.conversion_controls(singleton,enabled) "
                 "VALUES (true,true) ON CONFLICT (singleton) DO UPDATE SET enabled=true",
        ])
        enabled_control = run([
            'docker', 'exec', container, 'psql', '-XqAt', '-U', 'postgres', '-d', 'hierarchy',
            '-c', 'SELECT enabled FROM recurrence_private.conversion_controls WHERE singleton',
        ]).stdout.strip()
        if enabled_control != 't':
            raise RuntimeError('Synthetic source conversion control was not explicitly enabled')
        with tempfile.TemporaryDirectory(prefix='lits-supabase-cli-') as temp:
            isolated_env = {key: value for key, value in os.environ.items() if not key.upper().startswith('SUPABASE_')}
            isolated_env.update({'USERPROFILE': temp, 'APPDATA': str(pathlib.Path(temp) / 'AppData'), 'LOCALAPPDATA': str(pathlib.Path(temp) / 'LocalAppData')})
            isolated_env['SUPABASE_TELEMETRY_DISABLED'] = 'true'
            dump_path = pathlib.Path(temp) / 'application-data.sql'
            seed_dump_path = pathlib.Path(temp) / 'validator-seed.sql'
            version_path = pathlib.Path(temp) / 'cli-version.txt'
            db_url = f'postgresql://postgres:synthetic-only@{container}:5432/hierarchy'
            seed_lines = ['-- PostgreSQL database dump']
            for schema, table in sorted(expected):
                seed_lines.extend([f'COPY {schema}.{table} (id) FROM stdin;', r'\.'])
            seed_lines.extend(['-- PostgreSQL database dump complete', r'\unrestrict synthetic-token'])
            seed_dump_path.write_text('\n'.join(seed_lines) + '\n', encoding='utf-8')
            isolated_env.update({
                'LITS_TEST_REPO': str(ROOT),
                'LITS_SUPABASE_CLI': str(cli),
                'LITS_SUPABASE_DB_URL': db_url,
                'LITS_SUPABASE_NETWORK_ID': network_id,
                'LITS_SUPABASE_DUMP_PATH': str(dump_path),
                'LITS_SUPABASE_SEED_DUMP': str(seed_dump_path),
                'LITS_SUPABASE_VERSION_PATH': str(version_path),
            })
            powershell_script = pathlib.Path(temp) / 'invoke-cli-through-backup.ps1'
            powershell_script.write_text(r"""$ErrorActionPreference = 'Stop'
$backupScript = Join-Path $env:LITS_TEST_REPO 'scripts\backup-prod.ps1'
. $backupScript -ExpectedProjectRef 'aaaaaaaaaaaaaaaaaaaa' -ExpectedSchemaMode 'recurrence-installed' -ValidateDumpPath $env:LITS_SUPABASE_SEED_DUMP | Out-Null
$version = Invoke-BackupCli -Arguments @('--version') -Executable $env:LITS_SUPABASE_CLI
if ($version.Trim() -cne '2.120.0') { throw 'The native PowerShell boundary did not return pinned Supabase CLI 2.120.0 stdout.' }
[System.IO.File]::WriteAllText($env:LITS_SUPABASE_VERSION_PATH, $version.Trim(), [System.Text.UTF8Encoding]::new($false))
$dumpArguments = @(
    'db', 'dump', '--db-url', $env:LITS_SUPABASE_DB_URL,
    '--data-only', '--schema', 'public,project_hierarchy_private,recurrence_private',
    '--use-copy', '--file', $env:LITS_SUPABASE_DUMP_PATH,
    '--network-id', $env:LITS_SUPABASE_NETWORK_ID,
    '--exclude', 'recurrence_private.conversion_controls',
    '--workdir', $env:LITS_TEST_REPO
)
[void](Invoke-BackupCli -Arguments $dumpArguments -Executable $env:LITS_SUPABASE_CLI)
""", encoding='utf-8')
            run(['powershell.exe', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', str(powershell_script)], env=isolated_env, timeout=150)
            version = version_path.read_text(encoding='utf-8')
            dump = dump_path.read_text(encoding='utf-8')
            headers = re.findall(r'^COPY\s+"?([\w]+)"?\."?([\w]+)"?\s*\(', dump, re.M)
            if set(headers) != expected or len(headers) != len(expected) or '-- PostgreSQL database dump complete' not in dump:
                raise RuntimeError('Actual pinned CLI output did not include exactly the ten required COPY sections and footer')
            validator = run(['powershell', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File',
                             str(ROOT / 'scripts/backup-prod.ps1'), '-ExpectedProjectRef', 'a' * 20,
                             '-ExpectedSchemaMode', 'recurrence-installed', '-ValidateDumpPath', str(dump_path)],
                            timeout=60, check=False)
            if validator.returncode:
                raise RuntimeError('Repository validator rejected actual CLI header/footer. Last lines: ' + repr(dump.splitlines()[-14:]) + '; validator: ' + validator.stdout[-500:])
            validator_result = json.loads(validator.stdout)
            observed_tables = {(schema, table) for schema, table in headers}
            if observed_tables & operational_exclusions:
                raise RuntimeError('Actual pinned CLI dump included excluded operational control data')
            source_control = run([
                'docker', 'exec', container, 'psql', '-XqAt', '-U', 'postgres', '-d', 'hierarchy',
                '-c', 'SELECT enabled FROM recurrence_private.conversion_controls WHERE singleton',
            ]).stdout.strip()
            if source_control != 't':
                raise RuntimeError('Synthetic source conversion control was not enabled during export')
            result.update({
                'cli_version': version,
                'actual_cli_db_dump': 'passed through Windows PowerShell 5.1 Invoke-BackupCli against synthetic internal-network PostgreSQL',
                'application_copy_sections': len(headers),
                'durable_application_copy_tables': [
                    f'{schema}.{table}' for schema, table in sorted(observed_tables)
                ],
                'operational_tables_excluded': [
                    f'{schema}.{table}' for schema, table in sorted(operational_exclusions)
                ],
                'source_conversion_control_enabled': True,
                'dump_bytes': dump_path.stat().st_size,
                'container_isolation': {
                    'network_internal': True,
                    'network_id_verified': True,
                    'container_exposed_ports_without_host_bindings': ports or {},
                    'host_port_bindings': host.get('PortBindings') or {},
                },
            })
            if validator_result.get('observedTables') is None or len(validator_result['observedTables']) != 10:
                raise RuntimeError('Repository backup validator rejected the actual pinned CLI output')
            result['repository_validator_accepted_actual_cli_output'] = True
        report_path = ROOT / 'documentation/verification/supabase-cli-backup-local.json'
        report_path.write_text(json.dumps(result, indent=2) + '\n', encoding='utf-8')
        print(json.dumps(result, indent=2))
    finally:
        if owned:
            info = run(['docker', 'network', 'inspect', '--format', '{{index .Labels "life-is-too-short.disposable"}}', network], check=False)
            if info.returncode == 0 and info.stdout.strip() != 'supabase-cli-backup':
                raise RuntimeError('Refusing cleanup of a network not owned by this test')
            inspect = run(['docker', 'inspect', '--format', '{{index .Config.Labels "life-is-too-short.disposable"}}', container], check=False)
            if inspect.returncode == 0:
                if inspect.stdout.strip() != 'supabase-cli-backup':
                    raise RuntimeError('Refusing cleanup of a container not owned by this test')
                run(['docker', 'rm', '--force', container], check=False)
            if info.returncode == 0:
                run(['docker', 'network', 'rm', network], check=False)


if __name__ == '__main__':
    main()
