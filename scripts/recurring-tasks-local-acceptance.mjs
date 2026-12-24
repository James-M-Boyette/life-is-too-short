/**
 * Owns a retained local Supabase stack for real recurrence acceptance and reports
 * actual Docker-published port scope (the API URL alone is not an isolation check).
 * Usage: node scripts/recurring-tasks-local-acceptance.mjs start|status|test|worker|stop
 * It never reads .env, links a project, or contacts a hosted Supabase endpoint.
 */
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createClient } from '@supabase/supabase-js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cli = path.join(root, 'node_modules/supabase/dist/supabase.js');
const node = process.execPath;
const metadataPath = path.join(root, 'tmp', 'recurring-local-acceptance.json');
const generatedEnvironment = path.join(
    root,
    'src/environments/environment.local-acceptance.generated.ts',
);
const action = process.argv[2];
const excludedServices =
    'studio,postgres-meta,storage-api,imgproxy,edge-runtime,logflare,vector,supavisor,realtime';
const migrations = [
    '20261008000000_baseline.sql',
    '20261008015654_add_delete_project_function.sql',
    '20261024000602_add_task_dates.sql',
    '20261029010526_add_task_ordering.sql',
    '20261109020000_enforce_project_hierarchy_integrity.sql',
    '20261109040000_restrict_application_privileges.sql',
    '20261109050000_remove_raw_task_publication.sql',
    '20261202000000_add_task_completed_at.sql',
    '20261203000000_add_recurring_task_schema.sql',
    '20261203010000_add_recurring_task_conversion.sql',
    '20261203020000_add_recurring_task_outcomes.sql',
    '20261203030000_add_recurring_task_rescheduling.sql',
    '20261203040000_add_recurring_task_reconciliation.sql',
    '20261203050000_add_recurring_series_state.sql',
    '20261203060000_add_fixed_recurring_rule_revision.sql',
    '20261203070000_reconcile_closed_recurring_windows.sql',
    '20261203080000_add_fixed_recurring_series_resume.sql',
    '20261203090000_add_completion_recurring_rule_revision.sql',
    '20261207000000_add_completion_recurring_series_resume.sql',
    '20261207010000_add_recurring_working_set_read.sql',
    '20261208000000_add_exact_recurring_occurrence_materialization.sql',
    '20261216000000_add_recurring_conversion_emergency_stop.sql',
    '20261221000000_fix_recurring_rpc_conflict_sqlstates.sql',
];

function child(executable, args, options = {}) {
    const safeEnvironment = {
        ...Object.fromEntries(
            Object.entries(process.env).filter(
                ([key]) => !/^(SUPABASE_|PG|DATABASE_URL$|DB_URL$)/i.test(key),
            ),
        ),
        SUPABASE_HOME: path.join(root, 'tmp', 'recurring-acceptance-cli-home'),
        SUPABASE_TELEMETRY_DISABLED: '1',
    };
    const result = spawnSync(executable, args, {
        cwd: root,
        env: safeEnvironment,
        encoding: 'utf8',
        timeout: 600_000,
        maxBuffer: 16 * 1024 * 1024,
        ...options,
    });
    if (result.status !== 0) {
        const detail = `${result.stderr ?? ''}\n${result.stdout ?? ''}`
            .replace(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, '[redacted-jwt]')
            .replace(/(postgres(?:ql)?:\/\/)[^\s:@]+:[^\s@]+@/gi, '$1[redacted]@')
            .split(/\r?\n/)
            .filter((line) => line.trim())
            .slice(-18)
            .join('\n');
        if (args[0] === 'start') {
            fs.mkdirSync(path.join(root, 'tmp'), { recursive: true });
            fs.writeFileSync(
                path.join(root, 'tmp', 'recurrence-local-acceptance-start-failure.log'),
                detail,
            );
        }
        throw new Error(
            `${path.basename(executable)} ${args[0]} failed${detail ? `:\n${detail}` : ''}`,
        );
    }
    return result.stdout;
}

function localCli(meta, args) {
    assert.match(meta.project, /^lits-recurrence-[a-f0-9]{8}$/);
    assert(path.resolve(meta.work).startsWith(path.join(root, 'tmp') + path.sep));
    assert(
        fs
            .readFileSync(path.join(meta.work, 'supabase/config.toml'), 'utf8')
            .includes(`project_id = "${meta.project}"`),
    );
    return child(node, [cli, ...args, '--workdir', meta.work]);
}

function readMetadata() {
    assert(
        fs.existsSync(metadataPath),
        'No owned recurrence acceptance stack is recorded. Run start first.',
    );
    const meta = JSON.parse(fs.readFileSync(metadataPath, 'utf8'));
    assert.match(meta.project, /^lits-recurrence-[a-f0-9]{8}$/);
    assert(path.resolve(meta.work).startsWith(path.join(root, 'tmp') + path.sep));
    assert.equal(new URL(meta.url).hostname, '127.0.0.1');
    assert.equal(new URL(meta.url).port, String(meta.apiPort));
    return meta;
}

function sql(meta, statement) {
    assert.match(meta.project, /^lits-recurrence-[a-f0-9]{8}$/);
    const result = spawnSync(
        'docker',
        [
            'exec',
            '-i',
            `supabase_db_${meta.project}`,
            'psql',
            '-XqAt',
            '-v',
            'ON_ERROR_STOP=1',
            '-U',
            'postgres',
            '-d',
            'postgres',
        ],
        { cwd: root, input: statement, encoding: 'utf8', timeout: 60_000 },
    );
    assert.equal(
        result.status,
        0,
        `Owned local database query failed: ${(result.stderr ?? result.stdout ?? '').trim()}`,
    );
    return result.stdout.trim();
}

function publishedPortScope(meta) {
    const names = [
        `supabase_kong_${meta.project}`,
        `supabase_db_${meta.project}`,
        `supabase_inbucket_${meta.project}`,
    ];
    const result = spawnSync(
        'docker',
        ['inspect', '--format', '{{json .HostConfig.PortBindings}}', ...names],
        { cwd: root, encoding: 'utf8', timeout: 30_000 },
    );
    assert.equal(result.status, 0, 'Could not inspect owned local Docker port bindings.');
    const bindings = (result.stdout ?? '')
        .split(/\r?\n/)
        .filter(Boolean)
        .map((line) => JSON.parse(line));
    const hosts = bindings.flatMap((container) =>
        Object.values(container ?? {}).flatMap((entries) =>
            (entries ?? []).map((entry) => entry.HostIp || '0.0.0.0'),
        ),
    );
    const loopbackOnly =
        hosts.length > 0 && hosts.every((host) => host === '127.0.0.1' || host === '::1');
    return { loopbackOnly, hosts: [...new Set(hosts)] };
}

function writeGeneratedEnvironment(meta) {
    assert.equal(new URL(meta.url).hostname, '127.0.0.1');
    assert.match(meta.anonKey, /^[A-Za-z0-9._-]+$/);
    const source = `export const environment = {
    taskSyncMode: 'api-only' as const,
    recurrenceReadEnabled: true as const,
    production: false,
    supabaseUrl: ${JSON.stringify(meta.url)},
    supabaseAnonKey: ${JSON.stringify(meta.anonKey)},
};
`;
    fs.writeFileSync(generatedEnvironment, source);
}

function generatedEnvironmentMatches(meta) {
    if (!fs.existsSync(generatedEnvironment)) return false;
    const source = fs.readFileSync(generatedEnvironment, 'utf8');
    return (
        source.includes(`supabaseUrl: ${JSON.stringify(meta.url)}`) &&
        source.includes(`supabaseAnonKey: ${JSON.stringify(meta.anonKey)}`) &&
        source.includes("taskSyncMode: 'api-only' as const") &&
        source.includes('recurrenceReadEnabled: true as const') &&
        source.includes('production: false')
    );
}

async function freePort(port) {
    await new Promise((resolve, reject) => {
        const server = net.createServer();
        server.once('error', reject);
        server.listen(port, '127.0.0.1', () => server.close(resolve));
    });
}

async function availableBlock() {
    for (const prefix of [584, 585, 586, 587, 588, 589]) {
        const ports = [20, 21, 22, 23, 24, 25, 29].map((suffix) => Number(`${prefix}${suffix}`));
        try {
            for (const port of ports) await freePort(port);
            return { prefix, ports };
        } catch {
            /* Try another reserved loopback block without adopting a listener. */
        }
    }
    throw new Error('No free local Supabase port block was found in 58420–58929.');
}

function exactManifest() {
    const directory = path.join(root, 'supabase/migrations');
    const current = fs
        .readdirSync(directory)
        .filter((name) => name.endsWith('.sql'))
        .sort();
    assert.deepEqual(migrations, [...migrations].sort());
    assert(current.includes('20261109060000_add_private_task_broadcast.sql'));
    assert(!migrations.includes('20261109060000_add_private_task_broadcast.sql'));
    for (const name of migrations)
        assert(current.includes(name), `Approved migration missing from checkout: ${name}`);
    return migrations.map((name) => ({
        name,
        sha256: createHash('sha256')
            .update(fs.readFileSync(path.join(directory, name)))
            .digest('hex'),
    }));
}

function grantLocalRecurrence(meta) {
    sql(
        meta,
        `
        BEGIN;
        -- Explicit local-only enablement; the migration's empty control table is fail-closed.
        INSERT INTO recurrence_private.conversion_controls(singleton,enabled)
            VALUES (true,true) ON CONFLICT (singleton) DO UPDATE SET enabled=true,updated_at=clock_timestamp();
        GRANT recurrence_converter TO postgres WITH SET TRUE, INHERIT FALSE;
        SET LOCAL ROLE recurrence_converter;
        GRANT EXECUTE ON FUNCTION public.convert_task_to_recurring(uuid,uuid,timestamptz,jsonb) TO authenticated;
        RESET ROLE;
        REVOKE recurrence_converter FROM postgres;

        GRANT recurrence_outcome_executor TO postgres WITH SET TRUE, INHERIT FALSE;
        SET LOCAL ROLE recurrence_outcome_executor;
        GRANT EXECUTE ON FUNCTION public.complete_recurring_occurrence(uuid,uuid,bigint,bigint),
            public.skip_recurring_occurrence(uuid,uuid,bigint,bigint),
            public.restore_recurring_occurrence(uuid,uuid,bigint,bigint),
            public.reschedule_recurring_occurrence(uuid,uuid,bigint,bigint,text,date,boolean),
            public.pause_recurring_series(uuid,uuid,bigint),
            public.end_recurring_series(uuid,uuid,bigint) TO authenticated;
        RESET ROLE;
        REVOKE recurrence_outcome_executor FROM postgres;

        GRANT recurrence_rule_editor TO postgres WITH SET TRUE, INHERIT FALSE;
        SET LOCAL ROLE recurrence_rule_editor;
        GRANT EXECUTE ON FUNCTION public.revise_recurring_rule(uuid,uuid,bigint,date,jsonb),
            public.resume_recurring_series(uuid,uuid,bigint,date,jsonb),
            public.revise_completion_recurring_rule(uuid,uuid,bigint,jsonb) TO authenticated;
        RESET ROLE;
        REVOKE recurrence_rule_editor FROM postgres;

        GRANT recurrence_completion_resumer TO postgres WITH SET TRUE, INHERIT FALSE;
        SET LOCAL ROLE recurrence_completion_resumer;
        GRANT EXECUTE ON FUNCTION public.resume_completion_recurring_series(uuid,uuid,bigint,uuid,date,jsonb) TO authenticated;
        RESET ROLE;
        REVOKE recurrence_completion_resumer FROM postgres;

        GRANT recurrence_materializer TO postgres WITH SET TRUE, INHERIT FALSE;
        SET LOCAL ROLE recurrence_materializer;
        GRANT EXECUTE ON FUNCTION public.ensure_recurring_occurrence(uuid,uuid,bigint,uuid,bigint) TO authenticated;
        RESET ROLE;
        REVOKE recurrence_materializer FROM postgres;

        GRANT EXECUTE ON FUNCTION public.read_recurring_task_working_set(date,date,uuid,integer) TO authenticated;
        NOTIFY pgrst, 'reload schema';
        COMMIT;
    `,
    );
}

async function start() {
    if (fs.existsSync(metadataPath)) {
        const meta = readMetadata();
        try {
            const status = JSON.parse(localCli(meta, ['status', '-o', 'json']));
            assert.equal(status.API_URL, meta.url);
            const scope = publishedPortScope(meta);
            if (!scope.loopbackOnly) {
                console.warn(
                    `Docker publishes this retained stack on all host interfaces (${scope.hosts.join(', ')}); host-firewall isolation has not been verified.`,
                );
            }
            meta.url = status.API_URL;
            meta.anonKey = status.ANON_KEY;
            if (!generatedEnvironmentMatches(meta)) writeGeneratedEnvironment(meta);
            fs.writeFileSync(metadataPath, JSON.stringify(meta, null, 2));
            console.log(`Existing owned local environment is running: ${meta.project}`);
            printInstructions(meta);
            return;
        } catch {
            const containers = child('docker', [
                'ps',
                '-a',
                '--filter',
                `name=supabase_db_${meta.project}`,
                '--format',
                '{{.Names}}',
            ]).trim();
            assert.equal(
                containers,
                '',
                `Owned project ${meta.project} has containers but its API is unavailable; inspect it before continuing.`,
            );
            const oldWork = path.resolve(meta.work);
            assert(oldWork.startsWith(path.join(root, 'tmp') + path.sep));
            assert.equal(path.basename(oldWork), meta.project);
            fs.rmSync(oldWork, { recursive: true, force: true });
            if (fs.existsSync(generatedEnvironment)) fs.rmSync(generatedEnvironment);
            fs.rmSync(metadataPath, { force: true });
        }
    }

    const { prefix } = await availableBlock();
    const project = `lits-recurrence-${randomBytes(4).toString('hex')}`;
    const work = path.join(root, 'tmp', project);
    const apiPort = Number(`${prefix}21`);
    fs.mkdirSync(path.join(work, 'supabase/migrations'), { recursive: true });
    const originalConfig = fs.readFileSync(path.join(root, 'supabase/config.toml'), 'utf8');
    const config = originalConfig
        .replace(/project_id\s*=\s*"[^"]+"/, `project_id = "${project}"`)
        .replace(/543(\d\d)/g, `${prefix}$1`)
        .replace('sql_paths = ["./seed.sql"]', 'sql_paths = []');
    assert(config.includes(`project_id = "${project}"`));
    assert(config.includes(`port = ${apiPort}`));
    fs.writeFileSync(path.join(work, 'supabase/config.toml'), config);
    for (const name of migrations) {
        const source = path.join(root, 'supabase/migrations', name);
        const target = path.join(work, 'supabase/migrations', name);
        fs.copyFileSync(source, target);
        assert.deepEqual(fs.readFileSync(source), fs.readFileSync(target));
    }

    const manifest = exactManifest();
    const meta = {
        project,
        work,
        apiPort,
        url: `http://127.0.0.1:${apiPort}`,
        manifest,
        ownerEmail: `owner-${randomUUID().slice(0, 8)}@recurrence.invalid`,
        ownerPassword: randomBytes(24).toString('base64url'),
        startedAt: new Date().toISOString(),
    };
    fs.mkdirSync(path.dirname(metadataPath), { recursive: true });
    fs.writeFileSync(metadataPath, JSON.stringify(meta, null, 2));

    try {
        child(node, [cli, 'telemetry', 'disable', '--workdir', work]);
        child(node, [cli, 'start', '--debug', '--workdir', work, '--exclude', excludedServices]);
        const status = JSON.parse(localCli(meta, ['status', '-o', 'json']));
        assert.equal(status.API_URL, meta.url);
        assert.equal(new URL(status.API_URL).hostname, '127.0.0.1');
        const scope = publishedPortScope(meta);
        if (!scope.loopbackOnly) {
            console.warn(
                `Docker publishes this stack on all host interfaces (${scope.hosts.join(', ')}); host-firewall isolation has not been verified.`,
            );
        }
        assert.equal(
            fs
                .readFileSync(path.join(work, 'supabase/config.toml'), 'utf8')
                .match(/project_id\s*=\s*"([^"]+)"/)?.[1],
            project,
        );
        const versions = sql(
            meta,
            'SELECT version FROM supabase_migrations.schema_migrations ORDER BY version;',
        )
            .split(/\r?\n/)
            .filter(Boolean);
        assert.deepEqual(
            versions,
            migrations.map((name) => name.slice(0, 14)),
        );
        grantLocalRecurrence(meta);

        const auth = createClient(meta.url, status.ANON_KEY, {
            auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
        });
        const registration = await auth.auth.signUp({
            email: meta.ownerEmail,
            password: meta.ownerPassword,
        });
        assert.equal(registration.error, null);
        assert(registration.data.user);
        assert(
            registration.data.session,
            'Local email confirmation is disabled for this synthetic account.',
        );
        await auth.auth.signOut();

        meta.url = status.API_URL;
        meta.anonKey = status.ANON_KEY;
        fs.writeFileSync(metadataPath, JSON.stringify(meta, null, 2));
        writeGeneratedEnvironment(meta);
        console.log(
            `Started isolated Supabase project ${project}; API target verified at ${meta.url}.`,
        );
        console.log(
            'Selected exact migration manifest; Broadcast migration deliberately excluded.',
        );
        printInstructions(meta);
    } catch (error) {
        try {
            localCli(meta, ['stop', '--no-backup']);
        } catch {
            /* Preserve original failure. */
        }
        if (fs.existsSync(generatedEnvironment)) fs.rmSync(generatedEnvironment);
        if (fs.existsSync(work) && path.resolve(work).startsWith(path.join(root, 'tmp') + path.sep))
            fs.rmSync(work, { recursive: true, force: true });
        if (fs.existsSync(metadataPath)) fs.rmSync(metadataPath);
        throw error;
    }
}

function printInstructions(meta) {
    console.log(`\nSynthetic login\nEmail: ${meta.ownerEmail}\nPassword: ${meta.ownerPassword}`);
    console.log('\nIn another PowerShell terminal:');
    console.log(
        "& 'C:\\Users\\james\\AppData\\Local\\Author Software\\nvm\\installs\\v24.22.3\\node.exe' node_modules/@angular/cli/bin/ng.js serve --configuration local-recurrence --host 127.0.0.1 --port 4202",
    );
    console.log(
        `Open http://127.0.0.1:4202/login (API ${meta.url}; owner data persists in this disposable local stack).`,
    );
    console.log(
        'Teardown after stopping Angular: node scripts/recurring-tasks-local-acceptance.mjs stop',
    );
}

function status() {
    const meta = readMetadata();
    const current = JSON.parse(localCli(meta, ['status', '-o', 'json']));
    assert.equal(current.API_URL, meta.url);
    const scope = publishedPortScope(meta);
    const generatedState = generatedEnvironmentMatches(meta)
        ? 'generated Angular configuration is present'
        : 'generated Angular configuration is missing or stale; run start to recreate it from this stack metadata';
    console.log(`Owned stack ${meta.project} is running at ${meta.url}; ${generatedState}.`);
    if (scope.loopbackOnly)
        console.log('Docker API/database/test ports are bound to loopback only.');
    else
        console.warn(
            `Docker ports are wildcard-bound to ${scope.hosts.join(', ')}; firewall isolation is not verified.`,
        );
    printInstructions(meta);
}

async function runStoreTests() {
    const meta = readMetadata();
    const current = JSON.parse(localCli(meta, ['status', '-o', 'json']));
    assert.equal(current.API_URL, meta.url);
    const testEmail = `integration-${randomUUID()}@recurrence.invalid`;
    const testPassword = randomBytes(24).toString('base64url');
    const secondEmail = `integration-second-${randomUUID()}@recurrence.invalid`;
    const secondPassword = randomBytes(24).toString('base64url');
    const accountClient = createClient(meta.url, current.ANON_KEY, {
        auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    });
    const created = await accountClient.auth.signUp({ email: testEmail, password: testPassword });
    assert.equal(created.error, null);
    assert(created.data.user && created.data.session);
    await accountClient.auth.signOut();
    const secondAccount = await accountClient.auth.signUp({
        email: secondEmail,
        password: secondPassword,
    });
    assert.equal(secondAccount.error, null);
    assert(secondAccount.data.user && secondAccount.data.session);
    await accountClient.auth.signOut();
    const environment = JSON.stringify({
        url: meta.url,
        key: current.ANON_KEY,
        email: testEmail,
        password: testPassword,
        secondEmail,
        secondPassword,
        project: meta.project,
    });
    try {
        const result = spawnSync(
            node,
            [
                path.join(root, 'node_modules/@angular/cli/bin/ng.js'),
                'test',
                '--watch=false',
                '--include=src/app/features/tasks/state/recurring-tasks.integration.local.spec.ts',
            ],
            {
                cwd: root,
                env: {
                    ...Object.fromEntries(
                        Object.entries(process.env).filter(
                            ([key]) => !/^(SUPABASE_|PG|DATABASE_URL$|DB_URL$)/i.test(key),
                        ),
                    ),
                    LITS_RECURRING_ACCEPTANCE_LOCAL: environment,
                },
                encoding: 'utf8',
                timeout: 600_000,
                maxBuffer: 32 * 1024 * 1024,
            },
        );
        process.stdout.write(result.stdout ?? '');
        process.stderr.write(result.stderr ?? '');
        assert.equal(result.status, 0, 'Actual TasksStore recurrence integration failed.');
        const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
        assert.match(
            output,
            /runs authenticated CRUD, recurrence lifecycle, snapshots, retries, projections, and account isolation/,
            'The opt-in real integration test did not execute; a successful skipped suite is not acceptance evidence.',
        );
        assert.match(
            output,
            /Tests\s+1 passed\s+\(1\)/,
            'The actual local integration suite must report one executed, passing test.',
        );
        assert.doesNotMatch(output, /Tests\s+\d+ skipped/);
    } finally {
        sql(meta, `DELETE FROM auth.users WHERE email IN ('${testEmail}', '${secondEmail}');`);
    }
}

async function verifyScheduledWorker() {
    throw new Error(
        'Scheduled-worker acceptance is blocked: the Supabase CLI project configuration has no supported loopback-only Docker port binding, and this command must not run a global reconciliation worker against the retained owner-test database. Use a separately isolated disposable stack after configuring its exact published ports in the active firewall, or wait for an approved loopback-binding mechanism.',
    );
}

function stop() {
    const meta = readMetadata();
    const resolvedRoot = path.resolve(root, 'tmp');
    const resolvedWork = path.resolve(meta.work);
    assert(resolvedWork.startsWith(resolvedRoot + path.sep));
    assert.equal(path.basename(resolvedWork), meta.project);
    assert.match(meta.project, /^lits-recurrence-[a-f0-9]{8}$/);
    assert.equal(new URL(meta.url).hostname, '127.0.0.1');
    localCli(meta, ['stop', '--no-backup']);
    if (fs.existsSync(generatedEnvironment)) fs.rmSync(generatedEnvironment);
    fs.rmSync(resolvedWork, { recursive: true, force: true });
    fs.rmSync(metadataPath, { force: true });
    console.log(
        `Stopped and removed only owned stack ${meta.project}, its synthetic data, credentials, and generated Angular config.`,
    );
}

try {
    if (action === 'start') await start();
    else if (action === 'status') status();
    else if (action === 'test') await runStoreTests();
    else if (action === 'worker') await verifyScheduledWorker();
    else if (action === 'stop') stop();
    else
        throw new Error(
            'Usage: node scripts/recurring-tasks-local-acceptance.mjs start|status|test|worker|stop',
        );
} catch (error) {
    console.error(
        `Local recurrence acceptance ${action ?? 'command'} failed: ${error instanceof Error ? error.message : 'unknown error'}`,
    );
    process.exitCode = 1;
}
