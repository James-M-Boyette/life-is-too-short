// Optional real local Auth/PostgREST installation smoke. No hosted access/keys.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createClient } from '@supabase/supabase-js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const project = `lits-conversion-${randomUUID().slice(0, 8)}`;
const work = path.join(root, 'tmp', project);
const cli = path.join(root, 'node_modules/supabase/dist/supabase.js');
const signature = 'public.convert_task_to_recurring(uuid,uuid,timestamptz,jsonb)';
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !/^(SUPABASE_|PG|DATABASE_URL$|DB_URL$)/i.test(key)));
const clients = [];
let owned = false;
function command(executable, args, input) {
    return spawnSync(executable, args, { cwd: work, env, input, encoding: 'utf8',
        timeout: 600000, maxBuffer: 16 * 1024 * 1024 });
}
function localCli(args) {
    assert(['start', 'status', 'stop'].includes(args[0]) || JSON.stringify(args) === JSON.stringify(['migration', 'up', '--local']));
    const result = command(process.execPath, [cli, ...args, '--workdir', work]);
    // Never print CLI status/start output: it contains disposable local keys.
    if (result.status !== 0) {
        const diagnostic = `${result.stdout}\n${result.stderr}`.match(/ERROR:\s*(permission denied(?: for| to)? [a-z_. ]{1,100}|must be owner of [a-z_. ]{1,100}|Recurrence converter lacks required native auth access)/i);
        if (diagnostic) console.error(`Local SQL diagnostic: ${diagnostic[1]}`);
        for (const category of ['unhealthy', 'unknown flag', 'failed to pull', 'port is already allocated']) {
            if (`${result.stdout}\n${result.stderr}`.toLowerCase().includes(category)) console.error(`Local startup category: ${category}`);
        }
    }
    assert.equal(result.status, 0, `Disposable local ${args[0]} failed; raw output withheld`);
    return result.stdout;
}
function sql(statement) {
    assert(/^lits-conversion-[a-f0-9]{8}$/.test(project));
    const result = command('docker', ['exec', '-i', `supabase_db_${project}`, 'psql', '-XqAt',
        '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', 'postgres'], statement);
    assert.equal(result.status, 0, 'Owned local database assertion failed; raw output withheld');
    return result.stdout.trim();
}
function ok(result, name) {
    assert(!result.error, `${name}: ${result.error?.code ?? 'unknown'}`);
    return result.data;
}
try {
    for (const port of [58320, 58321, 58322, 58324]) {
        await new Promise((resolve, reject) => {
            const server = net.createServer();
            server.once('error', reject);
            server.listen(port, '127.0.0.1', () => server.close(resolve));
        });
    }
    fs.mkdirSync(path.join(work, 'supabase/migrations'), { recursive: true });
    const config = fs.readFileSync(path.join(root, 'supabase/config.toml'), 'utf8')
        .replace('project_id = "life-is-too-short"', `project_id = "${project}"`)
        .replace(/543(\d\d)/g, '583$1').replace('sql_paths = ["./seed.sql"]', 'sql_paths = []');
    assert(config.includes(`project_id = "${project}"`));
    fs.writeFileSync(path.join(work, 'supabase/config.toml'), config);
    const names = fs.readdirSync(path.join(root, 'supabase/migrations')).filter(name =>
        name.endsWith('.sql') && name <= '20261203000000_add_recurring_task_schema.sql'
        && name !== '20261109060000_add_private_task_broadcast.sql');
    assert.equal(names.length, 9);
    for (const name of names) {
        const bytes = fs.readFileSync(path.join(root, 'supabase/migrations', name));
        const target = path.join(work, 'supabase/migrations', name);
        fs.writeFileSync(target, bytes);
        assert(bytes.equals(fs.readFileSync(target)));
    }
    assert(!fs.existsSync(path.join(work, 'supabase/.temp/project-ref')));
    owned = true;
    localCli(['start', '--exclude', 'studio,postgres-meta,storage-api,imgproxy,edge-runtime,logflare,vector,supavisor,realtime']);
    const status = JSON.parse(localCli(['status', '-o', 'json']));
    const url = new URL(status.API_URL);
    assert.equal(url.hostname, '127.0.0.1');
    assert.equal(url.port, '58321');
    assert.equal(sql("SELECT NOT rolsuper FROM pg_roles WHERE rolname=current_user"), 't');
    console.log('Native Auth ACLs:', sql(`SELECT jsonb_build_object(
        'schema_owner',(SELECT pg_get_userbyid(nspowner) FROM pg_namespace WHERE nspname='auth'),
        'function_owner',(SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE oid='auth.uid()'::regprocedure),
        'postgres_usage_grant',has_schema_privilege('postgres','auth','USAGE WITH GRANT OPTION'),
        'postgres_execute_grant',has_function_privilege('postgres','auth.uid()','EXECUTE WITH GRANT OPTION'),
        'public_execute',EXISTS(SELECT FROM pg_proc p,LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
            WHERE p.oid='auth.uid()'::regprocedure AND a.grantee=0 AND a.privilege_type='EXECUTE'))`));
    const candidate = '20261203010000_add_recurring_task_conversion.sql';
    fs.copyFileSync(path.join(root, 'supabase/migrations', candidate), path.join(work, 'supabase/migrations', candidate));
    assert(fs.readFileSync(path.join(root, 'supabase/migrations', candidate)).equals(fs.readFileSync(path.join(work, 'supabase/migrations', candidate))));
    localCli(['migration', 'up', '--local']);
    assert.equal(sql(`SELECT NOT has_function_privilege('authenticated','${signature}','EXECUTE')`), 't');
    console.log(`PASS: actual local Supabase migration chain on PostgreSQL ${sql('SHOW server_version')}, native Auth restrictions and closed RPC`);
    const client = () => {
        const value = createClient(url.href, status.ANON_KEY, { auth: {
            persistSession: false, autoRefreshToken: false, detectSessionInUrl: false,
        }, global: { fetch: (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(10000) }) }});
        clients.push(value);
        return value;
    };
    const a = client(), b = client(), anon = client();
    const signup = async (c) => ok(await c.auth.signUp({
        email: `conversion-${randomUUID()}@integration.invalid`, password: `Local-${randomUUID()}!`,
    }), 'synthetic signup');
    const authA = await signup(a), authB = await signup(b);
    assert(authA.session && authB.session, 'Disposable Auth must issue local sessions');
    const task = ok(await a.from('tasks').insert({ user_id: authA.user.id,
        title: 'Conversion smoke', planned_date: '2040-01-31', due_date: '2040-02-09',
    }).select().single(), 'ordinary insert');
    const args = { p_task_id: task.id, p_request_id: randomUUID(), p_expected_updated_at: task.updated_at,
        p_rule: { mode: 'fixed', frequency: 'month', interval: 1, anchor_date: '2040-01-31',
            date_field: 'planned_date', timezone: 'America/New_York', unfinished_policy: 'replace' } };
    const inactive = await a.rpc('convert_task_to_recurring', args);
    assert(inactive.error && ['42501','PGRST202'].includes(inactive.error.code), 'Inactive API must deny conversion');
    // Disposable-only activation uses the same bounded owner-membership pattern.
    sql(`BEGIN; GRANT recurrence_converter TO postgres WITH SET TRUE, INHERIT FALSE;
        SET LOCAL ROLE recurrence_converter; GRANT EXECUTE ON FUNCTION ${signature} TO authenticated;
        RESET ROLE; REVOKE recurrence_converter FROM postgres; NOTIFY pgrst, 'reload schema'; COMMIT;`);
    const deadline = Date.now() + 10000;
    let visible = false;
    while (Date.now() < deadline && !visible) {
        const response = await fetch(`${url.origin}/rest/v1/`, { headers: {
            apikey: status.ANON_KEY, Authorization: `Bearer ${authA.session.access_token}`,
        }, signal: AbortSignal.timeout(5000) });
        const schema = await response.json();
        visible = Boolean(schema.paths?.['/rpc/convert_task_to_recurring']);
        if (!visible) await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert(visible, 'Observable local PostgREST schema reload timed out');
    const converted = ok(await a.rpc('convert_task_to_recurring', args), 'conversion');
    assert.equal(converted.task_id, task.id);
    const retried = ok(await a.rpc('convert_task_to_recurring', args), 'retry');
    assert.equal(retried.series_id, converted.series_id);
    const canonical = ok(await a.from('tasks').select().eq('id', task.id).single(), 'authoritative read');
    assert.equal(canonical.due_date, task.due_date);
    assert.equal(canonical.original_expires_on, '2040-02-29');
    assert.equal((await b.rpc('convert_task_to_recurring', { ...args, p_request_id: randomUUID() })).error?.code, '42501',
        'Different account conversion must fail');
    const anonymous = await anon.rpc('convert_task_to_recurring', args);
    assert(anonymous.error && ['42501','PGRST202'].includes(anonymous.error.code), 'Anonymous conversion must fail');
    assert.equal((await a.from('tasks').update({ is_done: true, status: 'done' }).eq('id', task.id)).error?.code, '42501',
        'Direct recurring completion must fail');
    assert.equal(ok(await b.from('tasks').select('id').eq('id', task.id), 'cross-owner read').length, 0);
    console.log('PASS: real GoTrue sessions, PostgREST conversion/retry, owner isolation and direct-write denial');
    if (sql("SELECT has_table_privilege('postgres','auth.users','DELETE')") === 't') {
        assert(/^[0-9a-f-]{36}$/.test(authA.user.id) && /^[0-9a-f-]{36}$/.test(authB.user.id));
        sql(`DELETE FROM auth.users WHERE id='${authA.user.id}';`);
        assert.equal(sql(`SELECT count(*) FROM public.tasks WHERE user_id='${authA.user.id}'`), '0');
        assert.equal(sql(`SELECT count(*) FROM public.recurring_series WHERE user_id='${authA.user.id}'`), '0');
        assert.equal(sql(`SELECT count(*) FROM recurrence_private.action_receipts WHERE user_id='${authA.user.id}'`), '0');
        assert.equal(sql(`SELECT count(*) FROM auth.users WHERE id='${authB.user.id}'`), '1');
        console.log('PASS: actual local Auth-table deletion cascades converted data and preserves the other synthetic account');
    } else {
        console.log('LIMIT: real Auth-table deletion unavailable to local postgres; SQL fixture covers cascade cleanup');
    }
} finally {
    for (const client of clients) await client.auth.signOut().catch(() => {});
    if (owned) {
        assert(fs.readFileSync(path.join(work, 'supabase/config.toml'), 'utf8').includes(`project_id = "${project}"`));
        localCli(['stop', '--no-backup']);
        console.log('PASS: only this disposable local stack and its data were removed');
    }
}
