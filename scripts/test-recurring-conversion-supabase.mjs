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
const materialization = process.argv.includes('--materialization');
const workingSetRead = process.argv.includes('--working-set-read');
const completionResume = process.argv.includes('--completion-resume') || workingSetRead;
const completionEditing = process.argv.includes('--completion-editing') || completionResume;
const fixedResume = process.argv.includes('--fixed-resume') || completionEditing;
const closedWindows = process.argv.includes('--closed-windows') || fixedResume;
const ruleEditing = process.argv.includes('--rule-editing') || closedWindows;
const seriesState = process.argv.includes('--series-state') || ruleEditing;
const reconciliation = process.argv.includes('--reconciliation') || seriesState;
const rescheduling = process.argv.includes('--rescheduling') || reconciliation;
const outcomes = process.argv.includes('--outcomes') || rescheduling;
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
    if (result.error && /^permission denied for (function|schema|table) [a-z_]+$/.test(result.error.message)) console.error(`Local permission diagnostic: ${result.error.message}`);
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
        .replace(/project_id\s*=\s*"[^"]+"/, `project_id = "${project}"`)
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
    const conversionStopMigration='20261216000000_add_recurring_conversion_emergency_stop.sql';
    const conversionStopBytes=fs.readFileSync(path.join(root,'supabase/migrations',conversionStopMigration));
    fs.writeFileSync(path.join(work,'supabase/migrations',conversionStopMigration),conversionStopBytes);
    assert(conversionStopBytes.equals(fs.readFileSync(path.join(work,'supabase/migrations',conversionStopMigration))));
    localCli(['migration','up','--local']);
    for (const role of ['anon','authenticated','service_role']) {
        assert.equal(sql(`SELECT NOT has_table_privilege('${role}','recurrence_private.conversion_controls','SELECT')
            AND NOT has_table_privilege('${role}','recurrence_private.conversion_controls','INSERT')
            AND NOT has_table_privilege('${role}','recurrence_private.conversion_controls','UPDATE')
            AND NOT has_table_privilege('${role}','recurrence_private.conversion_controls','DELETE')`),'t');
    }
    assert.equal(sql("SELECT count(*) FROM recurrence_private.conversion_controls"),'0');
    if (outcomes) {
        const lifecycle = '20261203020000_add_recurring_task_outcomes.sql';
        fs.copyFileSync(path.join(root,'supabase/migrations',lifecycle),path.join(work,'supabase/migrations',lifecycle));
        assert(fs.readFileSync(path.join(root,'supabase/migrations',lifecycle)).equals(fs.readFileSync(path.join(work,'supabase/migrations',lifecycle))));
        localCli(['migration','up','--local']);
        for (const operation of ['complete','skip','restore']) {
            assert.equal(sql(`SELECT NOT has_function_privilege('authenticated','public.${operation}_recurring_occurrence(uuid,uuid,bigint,bigint)','EXECUTE')`),'t');
        }
    }
    if (rescheduling) {
        const migration='20261203030000_add_recurring_task_rescheduling.sql';
        fs.copyFileSync(path.join(root,'supabase/migrations',migration),path.join(work,'supabase/migrations',migration));
        assert(fs.readFileSync(path.join(root,'supabase/migrations',migration)).equals(fs.readFileSync(path.join(work,'supabase/migrations',migration))));
        localCli(['migration','up','--local']);
        assert.equal(sql("SELECT NOT has_function_privilege('authenticated','public.reschedule_recurring_occurrence(uuid,uuid,bigint,bigint,text,date,boolean)','EXECUTE')"),'t');
    }
    if (reconciliation) {
        const migration='20261203040000_add_recurring_task_reconciliation.sql';
        const source=fs.readFileSync(path.join(root,'supabase/migrations',migration));
        fs.writeFileSync(path.join(work,'supabase/migrations',migration),source);
        assert(source.equals(fs.readFileSync(path.join(work,'supabase/migrations',migration))));
        localCli(['migration','up','--local']);
        for (const role of ['anon','authenticated','service_role']) {
            assert.equal(sql(`SELECT NOT has_function_privilege('${role}','public.catch_up_recurring_tasks(integer,integer)','EXECUTE')
                AND NOT has_function_privilege('${role}','recurrence_private.run_reconciliation_batch(integer,integer)','EXECUTE')`),'t');
        }
    }
    if (seriesState) {
        const migration='20261203050000_add_recurring_series_state.sql';
        const bytes=fs.readFileSync(path.join(root,'supabase/migrations',migration));
        fs.writeFileSync(path.join(work,'supabase/migrations',migration),bytes);
        assert(bytes.equals(fs.readFileSync(path.join(work,'supabase/migrations',migration))));
        localCli(['migration','up','--local']);
        for (const role of ['anon','authenticated','service_role']) {
            for (const operation of ['pause','end']) {
                assert.equal(sql(`SELECT NOT has_function_privilege('${role}','public.${operation}_recurring_series(uuid,uuid,bigint)','EXECUTE')`),'t');
            }
        }
    }
    if (ruleEditing) {
        const migration='20261203060000_add_fixed_recurring_rule_revision.sql';
        const bytes=fs.readFileSync(path.join(root,'supabase/migrations',migration));
        fs.writeFileSync(path.join(work,'supabase/migrations',migration),bytes);
        assert(bytes.equals(fs.readFileSync(path.join(work,'supabase/migrations',migration))));
        localCli(['migration','up','--local']);
        for (const role of ['anon','authenticated','service_role']) {
            assert.equal(sql(`SELECT NOT has_function_privilege('${role}','public.revise_recurring_rule(uuid,uuid,bigint,date,jsonb)','EXECUTE')`),'t');
        }
    }
    if (closedWindows) {
        const migration='20261203070000_reconcile_closed_recurring_windows.sql';
        const bytes=fs.readFileSync(path.join(root,'supabase/migrations',migration));
        fs.writeFileSync(path.join(work,'supabase/migrations',migration),bytes);
        assert(bytes.equals(fs.readFileSync(path.join(work,'supabase/migrations',migration))));
        localCli(['migration','up','--local']);
        assert.equal(sql("SELECT NOT has_function_privilege('authenticated','public.catch_up_recurring_tasks(integer,integer)','EXECUTE')"),'t');
    }
    if (fixedResume) {
        const migration='20261203080000_add_fixed_recurring_series_resume.sql';
        const bytes=fs.readFileSync(path.join(root,'supabase/migrations',migration));
        fs.writeFileSync(path.join(work,'supabase/migrations',migration),bytes);
        assert(bytes.equals(fs.readFileSync(path.join(work,'supabase/migrations',migration))));
        localCli(['migration','up','--local']);
        for (const role of ['anon','authenticated','service_role']) {
            assert.equal(sql(`SELECT NOT has_function_privilege('${role}','public.resume_recurring_series(uuid,uuid,bigint,date,jsonb)','EXECUTE')`),'t');
        }
        assert.equal(sql("SELECT has_column_privilege('recurrence_rule_editor','public.recurring_series','state','UPDATE') AND NOT has_table_privilege('recurrence_rule_editor','public.tasks','UPDATE')"),'t');
    }
    if (completionEditing) {
        const migration='20261203090000_add_completion_recurring_rule_revision.sql';
        const bytes=fs.readFileSync(path.join(root,'supabase/migrations',migration));
        fs.writeFileSync(path.join(work,'supabase/migrations',migration),bytes);
        assert(bytes.equals(fs.readFileSync(path.join(work,'supabase/migrations',migration))));
        localCli(['migration','up','--local']);
        for (const role of ['anon','authenticated','service_role']) {
            assert.equal(sql(`SELECT NOT has_function_privilege('${role}','public.revise_completion_recurring_rule(uuid,uuid,bigint,jsonb)','EXECUTE')`),'t');
        }
        assert.equal(sql("SELECT NOT has_table_privilege('recurrence_rule_editor','public.tasks','UPDATE') AND NOT has_column_privilege('recurrence_rule_editor','public.tasks','title','SELECT')"),'t');
    }
    if (completionResume) {
        const migration='20261207000000_add_completion_recurring_series_resume.sql';
        const bytes=fs.readFileSync(path.join(root,'supabase/migrations',migration));
        fs.writeFileSync(path.join(work,'supabase/migrations',migration),bytes);
        assert(bytes.equals(fs.readFileSync(path.join(work,'supabase/migrations',migration))));
        localCli(['migration','up','--local']);
        for (const role of ['anon','authenticated','service_role']) {
            assert.equal(sql(`SELECT NOT has_function_privilege('${role}','public.resume_completion_recurring_series(uuid,uuid,bigint,uuid,date,jsonb)','EXECUTE') AND NOT pg_has_role('${role}','recurrence_completion_resumer','SET') AND NOT pg_has_role('${role}','recurrence_completion_resumer','USAGE')`),'t');
        }
        assert.equal(sql("SELECT NOT has_any_column_privilege('recurrence_rule_editor','public.tasks','UPDATE') AND NOT has_any_column_privilege('recurrence_completion_resumer','public.tasks','UPDATE') AND NOT pg_has_role('postgres','recurrence_completion_resumer','SET')"),'t');
    }
    if (workingSetRead) {
        const migration='20261207010000_add_recurring_working_set_read.sql';
        const bytes=fs.readFileSync(path.join(root,'supabase/migrations',migration));
        fs.writeFileSync(path.join(work,'supabase/migrations',migration),bytes);
        assert(bytes.equals(fs.readFileSync(path.join(work,'supabase/migrations',migration))));
        localCli(['migration','up','--local']);
        for (const role of ['anon','authenticated','service_role']) {
            assert.equal(sql(`SELECT NOT has_function_privilege('${role}','public.read_recurring_task_working_set(date,date,uuid,integer)','EXECUTE')`),'t');
        }
    }
    if (materialization) {
        if (!workingSetRead) {
            const prerequisites=[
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
            ];
            for (const name of prerequisites) {
                const bytes=fs.readFileSync(path.join(root,'supabase/migrations',name));
                fs.writeFileSync(path.join(work,'supabase/migrations',name),bytes);
                assert(bytes.equals(fs.readFileSync(path.join(work,'supabase/migrations',name))));
                localCli(['migration','up','--local']);
            }
        }
        const migration='20261208000000_add_exact_recurring_occurrence_materialization.sql';
        const bytes=fs.readFileSync(path.join(root,'supabase/migrations',migration));
        fs.writeFileSync(path.join(work,'supabase/migrations',migration),bytes);
        assert(bytes.equals(fs.readFileSync(path.join(work,'supabase/migrations',migration))));
        localCli(['migration','up','--local']);
        for (const role of ['anon','authenticated','service_role']) {
            assert.equal(sql(`SELECT NOT has_function_privilege('${role}','public.ensure_recurring_occurrence(uuid,uuid,bigint,uuid,bigint)','EXECUTE')`),'t');
        }
        assert.equal(sql("SELECT NOT has_any_column_privilege('recurrence_materializer','public.tasks','UPDATE') AND NOT has_column_privilege('recurrence_materializer','public.tasks','title','SELECT') AND NOT pg_has_role('postgres','recurrence_materializer','SET')"),'t');
    }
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
    if (materialization) {
        const disabled=await a.rpc('ensure_recurring_occurrence',{p_series_id:randomUUID(),p_rule_id:randomUUID(),
            p_slot_index:1,p_request_id:randomUUID(),p_expected_series_revision:1});
        assert(disabled.error && ['42501','PGRST202'].includes(disabled.error.code),
            'Native API must deny exact-slot execution before disposable grant');
    }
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
    assert.equal((await a.rpc('convert_task_to_recurring',args)).error?.code,'55000',
        'The migration must leave new conversions stopped until explicit operator enablement');
    sql('INSERT INTO recurrence_private.conversion_controls(singleton,enabled) VALUES (true,true)');
    assert.equal((await a.rpc('convert_task_to_recurring',args)).error?.code,'55000',
        'The migration must leave new conversions stopped until explicit operator enablement');
    sql('INSERT INTO recurrence_private.conversion_controls(singleton,enabled) VALUES (true,true)');
    if (outcomes) {
        sql(`BEGIN; GRANT recurrence_outcome_executor TO postgres WITH SET TRUE, INHERIT FALSE;
            SET LOCAL ROLE recurrence_outcome_executor;
            GRANT EXECUTE ON FUNCTION public.complete_recurring_occurrence(uuid,uuid,bigint,bigint),
            public.skip_recurring_occurrence(uuid,uuid,bigint,bigint),public.restore_recurring_occurrence(uuid,uuid,bigint,bigint) TO authenticated;
            RESET ROLE; REVOKE recurrence_outcome_executor FROM postgres; NOTIFY pgrst,'reload schema'; COMMIT;`);
    }
    if (rescheduling) {
        sql(`BEGIN; GRANT recurrence_outcome_executor TO postgres WITH SET TRUE, INHERIT FALSE;
            SET LOCAL ROLE recurrence_outcome_executor;
            GRANT EXECUTE ON FUNCTION public.reschedule_recurring_occurrence(uuid,uuid,bigint,bigint,text,date,boolean) TO authenticated;
            RESET ROLE; REVOKE recurrence_outcome_executor FROM postgres; NOTIFY pgrst,'reload schema'; COMMIT;`);
    }
    if (reconciliation) {
        // Disposable-only activation: ordinary API owners get only catch-up;
        // a no-JWT local job principal gets only the private bounded entry.
        sql(`CREATE ROLE recurrence_local_job NOLOGIN;
            GRANT USAGE ON SCHEMA recurrence_private TO recurrence_local_job;
            BEGIN; GRANT recurrence_reconciler TO postgres WITH SET TRUE,INHERIT FALSE;
            SET LOCAL ROLE recurrence_reconciler;
            GRANT EXECUTE ON FUNCTION public.catch_up_recurring_tasks(integer,integer) TO authenticated;
            GRANT EXECUTE ON FUNCTION recurrence_private.run_reconciliation_batch(integer,integer) TO recurrence_local_job;
            RESET ROLE; REVOKE recurrence_reconciler FROM postgres; COMMIT;
            GRANT recurrence_local_job TO postgres WITH SET TRUE,INHERIT FALSE;
            NOTIFY pgrst,'reload schema';`);
    }
    if (seriesState) {
        sql(`BEGIN; GRANT recurrence_outcome_executor TO postgres WITH SET TRUE,INHERIT FALSE;
            SET LOCAL ROLE recurrence_outcome_executor;
            GRANT EXECUTE ON FUNCTION public.pause_recurring_series(uuid,uuid,bigint),public.end_recurring_series(uuid,uuid,bigint) TO authenticated;
            RESET ROLE; REVOKE recurrence_outcome_executor FROM postgres; NOTIFY pgrst,'reload schema'; COMMIT;`);
    }
    if (ruleEditing) {
        sql(`BEGIN; GRANT recurrence_rule_editor TO postgres WITH SET TRUE,INHERIT FALSE;
            SET LOCAL ROLE recurrence_rule_editor;
            GRANT EXECUTE ON FUNCTION public.revise_recurring_rule(uuid,uuid,bigint,date,jsonb) TO authenticated;
            RESET ROLE; REVOKE recurrence_rule_editor FROM postgres; NOTIFY pgrst,'reload schema'; COMMIT;`);
    }
    if (fixedResume) {
        sql(`BEGIN; GRANT recurrence_rule_editor TO postgres WITH SET TRUE,INHERIT FALSE;
            SET LOCAL ROLE recurrence_rule_editor;
            GRANT EXECUTE ON FUNCTION public.resume_recurring_series(uuid,uuid,bigint,date,jsonb) TO authenticated;
            RESET ROLE; REVOKE recurrence_rule_editor FROM postgres; NOTIFY pgrst,'reload schema'; COMMIT;`);
    }
    if (completionEditing) {
        sql(`BEGIN; GRANT recurrence_rule_editor TO postgres WITH SET TRUE,INHERIT FALSE;
            SET LOCAL ROLE recurrence_rule_editor;
            GRANT EXECUTE ON FUNCTION public.revise_completion_recurring_rule(uuid,uuid,bigint,jsonb) TO authenticated;
            RESET ROLE; REVOKE recurrence_rule_editor FROM postgres; NOTIFY pgrst,'reload schema'; COMMIT;`);
    }
    if (completionResume) {
        sql(`BEGIN; GRANT recurrence_completion_resumer TO postgres WITH SET TRUE,INHERIT FALSE;
            SET LOCAL ROLE recurrence_completion_resumer;
            GRANT EXECUTE ON FUNCTION public.resume_completion_recurring_series(uuid,uuid,bigint,uuid,date,jsonb) TO authenticated;
            RESET ROLE; REVOKE recurrence_completion_resumer FROM postgres; NOTIFY pgrst,'reload schema'; COMMIT;`);
    }
    if (materialization) {
        sql(`BEGIN; GRANT recurrence_materializer TO postgres WITH SET TRUE,INHERIT FALSE;
            SET LOCAL ROLE recurrence_materializer;
            GRANT EXECUTE ON FUNCTION public.ensure_recurring_occurrence(uuid,uuid,bigint,uuid,bigint) TO authenticated;
            RESET ROLE; REVOKE recurrence_materializer FROM postgres; NOTIFY pgrst,'reload schema'; COMMIT;`);
    }
    const deadline = Date.now() + 10000;
    let visible = false;
    while (Date.now() < deadline && !visible) {
        const response = await fetch(`${url.origin}/rest/v1/`, { headers: {
            apikey: status.ANON_KEY, Authorization: `Bearer ${authA.session.access_token}`,
        }, signal: AbortSignal.timeout(5000) });
        const schema = await response.json();
        visible = Boolean(schema.paths?.['/rpc/convert_task_to_recurring']) && (!outcomes || Boolean(schema.paths?.['/rpc/restore_recurring_occurrence'])) && (!rescheduling || Boolean(schema.paths?.['/rpc/reschedule_recurring_occurrence'])) && (!reconciliation || Boolean(schema.paths?.['/rpc/catch_up_recurring_tasks'])) && (!seriesState || Boolean(schema.paths?.['/rpc/pause_recurring_series']) && Boolean(schema.paths?.['/rpc/end_recurring_series'])) && (!ruleEditing || Boolean(schema.paths?.['/rpc/revise_recurring_rule'])) && (!fixedResume || Boolean(schema.paths?.['/rpc/resume_recurring_series'])) && (!completionEditing || Boolean(schema.paths?.['/rpc/revise_completion_recurring_rule'])) && (!completionResume || Boolean(schema.paths?.['/rpc/resume_completion_recurring_series'])) && (!materialization || Boolean(schema.paths?.['/rpc/ensure_recurring_occurrence']));
        if (!visible) await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert(visible, 'Observable local PostgREST schema reload timed out');
    const converted = ok(await a.rpc('convert_task_to_recurring', args), 'conversion');
    assert.equal(converted.task_id, task.id);
    const retried = ok(await a.rpc('convert_task_to_recurring', args), 'retry');
    assert.equal(retried.series_id, converted.series_id);
    sql('DELETE FROM recurrence_private.conversion_controls WHERE singleton=true');
    const replayWhileStopped=ok(await a.rpc('convert_task_to_recurring',args),'committed receipt replay while conversion is stopped');
    assert.equal(replayWhileStopped.series_id,converted.series_id);
    const ordinaryDuringStop=ok(await a.from('tasks').insert({user_id:authA.user.id,title:'Ordinary task while conversion is stopped'}).select().single(),'ordinary task insert with stop enabled');
    ok(await a.from('tasks').update({title:'Edited while conversion is stopped'}).eq('id',ordinaryDuringStop.id),'ordinary task edit with stop enabled');
    const blockedTask=ok(await a.from('tasks').insert({user_id:authA.user.id,title:'Blocked conversion'}).select().single(),'task creation while conversion is stopped');
    const blockedConversion=await a.rpc('convert_task_to_recurring',{...args,p_task_id:blockedTask.id,
        p_request_id:randomUUID(),p_expected_updated_at:blockedTask.updated_at});
    assert.equal(blockedConversion.error?.code,'55000','A current or stale authenticated client must be denied by PostgreSQL');
    assert.equal(ok(await a.from('tasks').select('recurring_series_id').eq('id',blockedTask.id).single(),'blocked task read').recurring_series_id,null);
    assert.equal(ok(await a.from('recurring_series').select('id').eq('id',converted.series_id).single(),'series management read').id,converted.series_id);
    assert((await a.from('conversion_controls').select()).error,'The private stop control must not be exposed through PostgREST');
    ok(await a.from('tasks').delete().eq('id',ordinaryDuringStop.id),'ordinary task delete with stop enabled');
    sql('INSERT INTO recurrence_private.conversion_controls(singleton,enabled) VALUES (true,true)');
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
    if (materialization) {
        const today=sql("SELECT (clock_timestamp() AT TIME ZONE 'UTC')::date::text");
        const sid=randomUUID(),rid=randomUUID(),root=randomUUID();
        sql(`BEGIN;
            INSERT INTO public.recurring_series(id,user_id,mode,template_title,template_description,current_rule_id,generation_revision,last_generated_rule_id,last_generated_index)
                VALUES('${sid}','${authA.user.id}','fixed','Native ensure fixture','**native**','${rid}',4,'${rid}',0);
            INSERT INTO public.recurring_rule_versions(id,user_id,series_id,version_no,mode,frequency,interval,anchor_date,date_field,timezone,unfinished_policy,generation_from)
                VALUES('${rid}','${authA.user.id}','${sid}',1,'fixed','day',1,'${today}','planned_date','UTC','keep','${today}T00:00:00Z');
            INSERT INTO public.tasks(id,user_id,title,planned_date,due_date,project_position,planned_position,recurring_series_id,recurrence_rule_id,recurrence_index,
                original_scheduled_date,original_available_at,recurrence_policy,keep_outstanding_override,recurrence_outcome,recurrence_revision,recurrence_calendar_anchor_date,status,is_done)
                VALUES('${root}','${authA.user.id}','Native root','${today}',('${today}'::date+3),1024,1024,'${sid}','${rid}',0,'${today}',
                    recurrence_private.resolve_boundary('${today}','UTC'),'keep',false,'pending',1,'${today}','todo',false);
            COMMIT;`);
        const request=randomUUID(),input={p_series_id:sid,p_rule_id:rid,p_slot_index:1,p_request_id:request,p_expected_series_revision:4};
        const ensured=ok(await a.rpc('ensure_recurring_occurrence',input),'exact selected slot ensure');
        const retry=ok(await a.rpc('ensure_recurring_occurrence',input),'exact selected slot receipt replay');
        assert.equal(ensured.resolution,'created'); assert.equal(ensured.affected_task_ids[0],ensured.task_id);
        assert.equal(retry.receipt_replayed,true); assert.equal(retry.task_id,ensured.task_id);
        const persisted=ok(await a.from('tasks').select().eq('id',ensured.task_id).single(),'materialized task read');
        assert.equal(persisted.planned_date,sql(`SELECT ('${today}'::date+1)::text`));
        assert.equal(persisted.due_date,null,'A generated Planned occurrence must not inherit its source task Due date');
        assert.equal(persisted.recurrence_index,1); assert.equal(persisted.recurrence_outcome,'pending');
        sql(`INSERT INTO recurrence_private.reconciliation_turns(series_id,user_id,last_attempt,boundary_blocked_at)
            VALUES('${sid}','${authA.user.id}',clock_timestamp(),clock_timestamp())`);
        assert.equal((await a.rpc('ensure_recurring_occurrence',{...input,p_slot_index:2,p_request_id:randomUUID(),p_expected_series_revision:5})).error?.code,'55000',
            'A quarantined series must reject fresh slot creation');
        const existing=ok(await a.rpc('ensure_recurring_occurrence',{...input,p_request_id:randomUUID(),p_expected_series_revision:4}),
            'existing slot lookup while quarantined');
        assert.equal(existing.resolution,'existing_slot'); assert.equal(existing.task_id,ensured.task_id);
        assert.equal(ok(await a.rpc('ensure_recurring_occurrence',input),'receipt replay while quarantined').receipt_replayed,true);

        const dueSeries=randomUUID(),dueRule=randomUUID();
        sql(`BEGIN;
            INSERT INTO public.recurring_series(id,user_id,mode,template_title,current_rule_id,generation_revision)
            VALUES('${dueSeries}','${authA.user.id}','fixed','Native Due fixture','${dueRule}',4);
            INSERT INTO public.recurring_rule_versions(id,user_id,series_id,version_no,mode,frequency,interval,anchor_date,
                date_field,timezone,unfinished_policy,generation_from)
            VALUES('${dueRule}','${authA.user.id}','${dueSeries}',2,'fixed','day',1,'${today}','due_date','UTC','keep','${today}T00:00:00Z');
            COMMIT;`);
        const due=ok(await a.rpc('ensure_recurring_occurrence',{p_series_id:dueSeries,p_rule_id:dueRule,p_slot_index:0,
            p_request_id:randomUUID(),p_expected_series_revision:4}),'Due-field materialization');
        const dueTask=ok(await a.from('tasks').select('planned_date,due_date').eq('id',due.task_id).single(),'Due-field task read');
        assert.equal(dueTask.planned_date,null); assert.equal(dueTask.due_date,today);
        assert.equal((await b.rpc('ensure_recurring_occurrence',{...input,p_request_id:randomUUID()})).error?.code,'42501');
        assert((await anon.rpc('ensure_recurring_occurrence',input)).error);
        assert.equal(sql(`SELECT count(*) FROM public.tasks WHERE recurring_series_id='${sid}' AND recurrence_rule_id='${rid}' AND recurrence_index=1`),'1');
        console.log('PASS: disposable native GoTrue/PostgREST materialization, canonical task UUID, receipt replay, owner isolation and anonymous denial');
    }
    if (rescheduling) {
        const seriesBefore=ok(await a.from('recurring_series').select().eq('id',converted.series_id).single(),'series before scheduling');
        const input={p_task_id:task.id,p_request_id:randomUUID(),p_expected_task_revision:canonical.recurrence_revision,
            p_expected_series_revision:seriesBefore.generation_revision,p_field:'planned_date',p_date:'2040-03-01',p_keep_outstanding:false};
        assert.equal((await a.rpc('reschedule_recurring_occurrence',input)).error?.code,'22023');
        const confirmation={...input,p_keep_outstanding:true};
        ok(await a.rpc('reschedule_recurring_occurrence',confirmation),'confirmed reschedule');
        ok(await a.rpc('reschedule_recurring_occurrence',confirmation),'reschedule retry');
        const moved=ok(await a.from('tasks').select().eq('id',task.id).single(),'scheduled read');
        assert.equal(moved.planned_date,'2040-03-01');
        assert.equal(moved.due_date,canonical.due_date);
        assert.equal(moved.original_expires_at,canonical.original_expires_at);
        assert.equal(moved.keep_outstanding_override,true);
        assert.deepEqual(ok(await a.from('recurring_series').select().eq('id',converted.series_id).single(),'series after scheduling'),seriesBefore);
        assert.equal((await b.rpc('reschedule_recurring_occurrence',{...confirmation,p_request_id:randomUUID()})).error?.code,'42501');
        const anonymous=await anon.rpc('reschedule_recurring_occurrence',confirmation);
        assert(anonymous.error && ['42501','PGRST202'].includes(anonymous.error.code));
        assert.equal((await a.from('tasks').update({planned_date:'2040-04-01'}).eq('id',task.id)).error?.code,'42501');
        ok(await a.rpc('reschedule_recurring_occurrence',{...confirmation,p_request_id:randomUUID(),p_expected_task_revision:moved.recurrence_revision,p_date:null,p_keep_outstanding:false}),'controlling clear');
        assert.equal(ok(await a.from('tasks').select('planned_date').eq('id',task.id).single(),'cleared read').planned_date,null);
        console.log('PASS: actual local rescheduling, explicit Keep, idempotency, companion/provenance/series preservation, clearing and authorization');
    }
    if (reconciliation) {
        const sid=randomUUID(),rid=randomUUID(),first=randomUUID();
        sql(`BEGIN;
            INSERT INTO public.recurring_series(id,user_id,mode,template_title,current_rule_id,generation_revision,last_generated_rule_id,last_generated_index)
                VALUES('${sid}','${authA.user.id}','fixed','Synthetic catch-up','${rid}',1,'${rid}',0);
            INSERT INTO public.recurring_rule_versions(id,user_id,series_id,version_no,mode,frequency,interval,anchor_date,end_date,date_field,timezone,unfinished_policy,generation_from)
                VALUES('${rid}','${authA.user.id}','${sid}',1,'fixed','day',1,'2000-01-01','2003-01-05','planned_date','UTC','keep','2000-01-01T00:00Z');
            INSERT INTO public.tasks(id,user_id,title,recurring_series_id,recurrence_rule_id,recurrence_index,original_scheduled_date,original_available_at,
                recurrence_policy,keep_outstanding_override,recurrence_outcome,recurrence_revision,recurrence_calendar_anchor_date,planned_date)
                VALUES('${first}','${authA.user.id}','Synthetic bootstrap','${sid}','${rid}',0,'2000-01-01','2000-01-01T00:00Z','keep',false,'pending',1,'2000-01-01','2000-01-01'); COMMIT;`);
        const denied=ok(await b.rpc('catch_up_recurring_tasks',{p_slot_limit:100,p_series_limit:32}),'other-owner catch-up');
        assert.equal(denied.processed_slots,0);
        assert.equal(sql(`SELECT count(*) FROM public.tasks WHERE recurring_series_id='${sid}'`),'1');
        assert((await anon.rpc('catch_up_recurring_tasks',{})).error);
        assert.equal((await a.rpc('catch_up_recurring_tasks',{p_slot_limit:101})).error?.code,'22023');
        // A browser-independent invocation: at most ten independent transactions,
        // 100 slots each, no user JWT, no automatic retry after an SQL failure.
        let processed=0,last;
        for (let batch=0;batch<10;batch++) {
            last=JSON.parse(sql(`BEGIN; SET LOCAL statement_timeout='15s'; SET LOCAL lock_timeout='2s'; SET LOCAL ROLE recurrence_local_job;
                SELECT recurrence_private.run_reconciliation_batch(100,32); COMMIT;`));
            assert(last.processed_slots<=100); processed+=last.processed_slots;
            if (!last.catch_up_required || last.deadline_reached) break;
        }
        assert.equal(processed,1000);
        assert.equal(last.catch_up_required,true);
        const caughtUp=ok(await a.rpc('catch_up_recurring_tasks',{p_slot_limit:100,p_series_limit:32}),'ordinary owner API catch-up');
        assert(caughtUp.processed_slots>0 && caughtUp.processed_slots<=100);
        const rows=[];
        for (let start=0;start<2000;start+=1000) {
            const page=ok(await a.from('tasks').select('id,recurrence_index,original_scheduled_date,recurrence_outcome').eq('recurring_series_id',sid).order('recurrence_index').range(start,start+999),'authoritative generated page');
            rows.push(...page);
            if (page.length<1000) break;
        }
        assert.equal(rows.length,1101);
        assert.equal(new Set(rows.map(row=>row.id)).size,rows.length);
        assert.equal(rows[0].id,first);
        assert(rows.every((row,index)=>row.recurrence_index===index && row.recurrence_outcome==='pending'));
        assert.equal(ok(await b.from('tasks').select('id').eq('recurring_series_id',sid),'other-owner generated read').length,0);
        const final=ok(await a.rpc('catch_up_recurring_tasks',{}),'finish bounded catch-up');
        assert.equal(final.catch_up_required,false);
        assert.equal(ok(await a.rpc('catch_up_recurring_tasks',{}),'catch-up retry').processed_slots,0);
        console.log('PASS: native API owner isolation and authoritative reads; no-JWT worker stopped at 1,000 slots over ten transactions, owner resumed idempotently');
        const bad=randomUUID(),badRule=randomUUID(),badTasks=[randomUUID(),randomUUID()];
        const good=randomUUID(),goodRule=randomUUID(),goodTask=randomUUID();
        sql(`BEGIN;
            INSERT INTO public.recurring_series(id,user_id,mode,template_title,current_rule_id,generation_revision,last_generated_rule_id,last_generated_index)
                VALUES('${bad}','${authA.user.id}','fixed','Invalid synthetic boundary','${badRule}',1,'${badRule}',1),
                    ('${good}','${authB.user.id}','fixed','Healthy other owner','${goodRule}',1,'${goodRule}',0);
            INSERT INTO public.recurring_rule_versions(id,user_id,series_id,version_no,mode,frequency,interval,anchor_date,end_date,date_field,timezone,unfinished_policy,generation_from)
                VALUES('${badRule}','${authA.user.id}','${bad}',1,'fixed','day',1,'2011-12-28','2011-12-31','planned_date','Pacific/Apia','keep','2011-12-28T00:00Z'),
                    ('${goodRule}','${authB.user.id}','${good}',1,'fixed','day',1,'2000-01-01','2000-01-03','planned_date','UTC','keep','2000-01-01T00:00Z');
            INSERT INTO public.tasks(id,user_id,title,recurring_series_id,recurrence_rule_id,recurrence_index,original_scheduled_date,original_available_at,
                recurrence_policy,keep_outstanding_override,recurrence_outcome,recurrence_revision,recurrence_calendar_anchor_date,planned_date)
                VALUES('${badTasks[0]}','${authA.user.id}','Synthetic slot zero','${bad}','${badRule}',0,'2011-12-28',recurrence_private.resolve_boundary('2011-12-28','Pacific/Apia'),'keep',false,'pending',1,'2011-12-28','2011-12-28'),
                    ('${badTasks[1]}','${authA.user.id}','Synthetic durable slot','${bad}','${badRule}',1,'2011-12-29',recurrence_private.resolve_boundary('2011-12-29','Pacific/Apia'),'keep',false,'pending',1,'2011-12-28','2011-12-29'),
                    ('${goodTask}','${authB.user.id}','Other owner bootstrap','${good}','${goodRule}',0,'2000-01-01','2000-01-01T00:00Z','keep',false,'pending',1,'2000-01-01','2000-01-01');
            INSERT INTO recurrence_private.generation_progress(series_id,rule_id,user_id,next_index,updated_at) VALUES('${bad}','${badRule}','${authA.user.id}',2,clock_timestamp()); COMMIT;`);
        const blocked=ok(await a.rpc('catch_up_recurring_tasks',{}),'blocked owner catch-up');
        assert.equal(blocked.blocked_series_count,1); assert.deepEqual(blocked.blocked_series_ids,[bad]);
        assert.equal(blocked.catch_up_required,true);
        assert.equal(sql(`SELECT count(*) FROM public.tasks WHERE recurring_series_id='${good}'`),'1');
        const independent=ok(await b.rpc('catch_up_recurring_tasks',{}),'healthy isolated owner catch-up');
        assert.equal(independent.blocked_series_count,0); assert.equal(independent.catch_up_required,false);
        assert.equal(independent.generated,2);
        const remaining=JSON.parse(sql(`BEGIN; SET LOCAL statement_timeout='15s'; SET LOCAL ROLE recurrence_local_job;
            SELECT recurrence_private.run_reconciliation_batch(100,32); COMMIT;`));
        assert.equal(remaining.blocked_series_count,1); assert.equal(remaining.catch_up_required,true);
        assert.equal(remaining.processed_slots,0); assert.equal(remaining.selected_series,0);
        assert.equal(sql(`SELECT next_index FROM recurrence_private.generation_progress WHERE rule_id='${badRule}'`),'2');
        assert.equal(sql(`SELECT count(*) FROM public.tasks WHERE recurring_series_id='${bad}'`),'2');
        console.log('PASS: native invalid-boundary reporting preserves cursor/tasks while another owner reconciles; worker remains honest without reselecting blocked generation');

    }
    if (seriesState) {
        const sid=converted.series_id;
        const before=ok(await a.from('tasks').select().eq('recurring_series_id',sid).order('id'),'state tasks before');
        const ruleBefore=ok(await a.from('recurring_rule_versions').select().eq('id',converted.rule_id).single(),'state rule before');
        const current=ok(await a.from('recurring_series').select().eq('id',sid).single(),'state series before');
        const input={p_series_id:sid,p_request_id:randomUUID(),p_expected_series_revision:current.generation_revision};
        assert.equal((await b.rpc('pause_recurring_series',input)).error?.code,'42501');
        assert((await anon.rpc('pause_recurring_series',input)).error);
        assert.equal((await a.from('recurring_series').update({state:'paused'}).eq('id',sid)).error?.code,'42501');
        assert.equal((await a.from('recurring_rule_versions').update({generation_until:new Date().toISOString()}).eq('id',converted.rule_id)).error?.code,'42501');
        const paused=ok(await a.rpc('pause_recurring_series',input),'owner Pause');
        assert.equal(paused.current_state,'paused'); assert.equal(paused.current_series_revision,current.generation_revision+1);
        assert.equal(ok(await a.rpc('pause_recurring_series',input),'Pause receipt retry').current_series_revision,paused.current_series_revision);
        const closed=ok(await a.from('recurring_rule_versions').select().eq('id',converted.rule_id).single(),'closed rule');
        assert(closed.generation_until);
        const {generation_until:previousUntil,...definitionBefore}=ruleBefore;
        const {generation_until:closedUntil,...definitionAfter}=closed;
        assert.deepEqual(definitionAfter,definitionBefore);
        const ended=ok(await a.rpc('end_recurring_series',{...input,p_request_id:randomUUID(),p_expected_series_revision:paused.current_series_revision}),'owner End');
        assert.equal(ended.current_state,'ended');
        const replay=ok(await a.rpc('pause_recurring_series',input),'fresh-state Pause replay');
        assert.equal(replay.current_state,'ended'); assert.equal(replay.applied_revision,paused.current_series_revision);
        const repeated={...input,p_request_id:randomUUID(),p_expected_series_revision:ended.current_series_revision};
        assert.equal(ok(await a.rpc('end_recurring_series',repeated),'distinct End no-op').current_series_revision,ended.current_series_revision);
        assert.equal((await a.rpc('pause_recurring_series',{...repeated,p_request_id:randomUUID()})).error?.code,'23514');
        assert.deepEqual(ok(await a.from('tasks').select().eq('recurring_series_id',sid).order('id'),'state tasks after'),before);
        assert.equal(ok(await a.from('recurring_rule_versions').select('generation_until').eq('id',converted.rule_id).single(),'unchanged closure').generation_until,closedUntil);
        for (const operation of ['pause','end']) {
            const seed=ok(await a.from('tasks').insert({user_id:authA.user.id,title:'Inactive synthetic head'}).select().single(),'state head seed');
            const head=ok(await a.rpc('convert_task_to_recurring',{p_task_id:seed.id,p_request_id:randomUUID(),p_expected_updated_at:seed.updated_at,
                p_rule:{mode:'after_completion',frequency:'month',interval:1,anchor_date:'2040-01-31',date_field:'planned_date',timezone:'UTC',unfinished_policy:null}}),'state head conversion');
            const inactive=ok(await a.rpc(`${operation}_recurring_series`,{p_series_id:head.series_id,p_request_id:randomUUID(),p_expected_series_revision:head.current_series_revision}),`head ${operation}`);
            const completed=ok(await a.rpc('complete_recurring_occurrence',{p_task_id:seed.id,p_request_id:randomUUID(),p_expected_task_revision:head.current_task_revision,p_expected_series_revision:inactive.current_series_revision}),'complete inactive head');
            const rows=ok(await a.from('tasks').select().eq('recurring_series_id',head.series_id),'inactive head rows');
            assert.equal(rows.length,1); assert(rows[0].recurrence_advanced_at && rows[0].completed_at);
            const restored=ok(await a.rpc('restore_recurring_occurrence',{p_task_id:seed.id,p_request_id:randomUUID(),p_expected_task_revision:completed.current_task_revision,p_expected_series_revision:completed.current_series_revision}),'restore inactive head');
            ok(await a.rpc('complete_recurring_occurrence',{p_task_id:seed.id,p_request_id:randomUUID(),p_expected_task_revision:restored.current_task_revision,p_expected_series_revision:restored.current_series_revision}),'recomplete inactive head');
            assert.equal(ok(await a.from('tasks').select('id').eq('recurring_series_id',head.series_id),'inactive head successor check').length,1);
        }
        console.log('PASS: real API Pause/End, fresh idempotent acknowledgements, closed immutable windows, owner isolation, unchanged tasks and no inactive head restart');
    }
    if (ruleEditing) {
        const seed=ok(await a.from('tasks').insert({user_id:authA.user.id,title:'Preserved revision fixture',description:'**Unchanged**',planned_date:'2040-01-06',due_date:'2040-02-09'}).select().single(),'rule editing seed');
        const original=ok(await a.rpc('convert_task_to_recurring',{p_task_id:seed.id,p_request_id:randomUUID(),p_expected_updated_at:seed.updated_at,
            p_rule:{mode:'fixed',frequency:'week',interval:1,anchor_date:'2040-01-06',date_field:'planned_date',timezone:'UTC',unfinished_policy:'replace'}}),'rule editing conversion');
        const before=ok(await a.from('tasks').select().eq('id',seed.id).single(),'task before rule revision');
        const input={p_series_id:original.series_id,p_request_id:randomUUID(),p_expected_series_revision:original.current_series_revision,
            p_first_occurrence_date:'2040-01-05',p_rule:{mode:'fixed',frequency:'week',interval:1,weekdays:[4],date_field:'due_date',timezone:'America/New_York',unfinished_policy:'keep'}};
        assert.equal((await b.rpc('revise_recurring_rule',input)).error?.code,'42501');
        assert((await anon.rpc('revise_recurring_rule',input)).error);
        const revised=ok(await a.rpc('revise_recurring_rule',input),'fixed rule revision');
        assert.equal(revised.rule_version_no,2); assert.equal(revised.series_id,original.series_id);
        assert.equal(ok(await a.rpc('revise_recurring_rule',input),'rule revision retry').rule_id,revised.rule_id);
        assert.deepEqual(ok(await a.from('tasks').select().eq('id',seed.id).single(),'task after rule revision'),before);
        const old=ok(await a.from('recurring_rule_versions').select().eq('id',original.rule_id).single(),'closed prior rule');
        assert.equal(old.generation_until,revised.cutover_at);
        const next={...input,p_request_id:randomUUID(),p_expected_series_revision:revised.current_series_revision,p_first_occurrence_date:'2040-02-29',
            p_rule:{mode:'fixed',frequency:'month',interval:1,anchor_date:'2040-01-31',date_field:'planned_date',timezone:'UTC',unfinished_policy:'replace',end_date:'2040-03-31'}};
        const second=ok(await a.rpc('revise_recurring_rule',next),'retained anchor revision');
        assert.equal(second.rule_version_no,3);
        const retry=ok(await a.rpc('revise_recurring_rule',input),'old revision canonical acknowledgement');
        assert.equal(retry.rule_id,revised.rule_id); assert.equal(retry.current_rule_id,second.rule_id);
        assert.equal(sql(`SELECT recurrence_private.first_required_index(r) FROM public.recurring_rule_versions r WHERE id='${second.rule_id}'`),'1');
        assert.equal(sql(`SELECT recurrence_private.fixed_slot_date(anchor_date,frequency,interval,weekdays,2,end_date) FROM public.recurring_rule_versions WHERE id='${second.rule_id}'`),'2040-03-31');
        assert.equal((await a.rpc('revise_recurring_rule',{...next,p_request_id:randomUUID(),p_first_occurrence_date:'2000-01-01'})).error?.code,'22023');
        assert.equal((await a.from('recurring_rule_versions').update({frequency:'day'}).eq('id',second.rule_id)).error?.code,'42501');
        // The earlier native acceptance fixture remains quarantined for A;
        // editing it must not act as an implicit repair or clear its marker.
        const blocked=JSON.parse(sql(`SELECT jsonb_build_object('id',s.id,'revision',s.generation_revision) FROM public.recurring_series s
            JOIN recurrence_private.reconciliation_turns t ON t.series_id=s.id WHERE s.user_id='${authA.user.id}' AND t.boundary_blocked_at IS NOT NULL LIMIT 1`));
        assert.equal((await a.rpc('revise_recurring_rule',{...input,p_series_id:blocked.id,p_request_id:randomUUID(),p_expected_series_revision:blocked.revision})).error?.code,'55000');
        console.log('PASS: real API fixed-rule cutover, retained month anchor, canonical retry, unchanged tasks, owner denial and quarantine preservation');
    }
    if (closedWindows) {
        const cohorts=[];
        for (const [owner,state,policy] of [[authA.user.id,'paused','keep'],[authA.user.id,'ended','replace'],[authB.user.id,'paused','keep']]) {
            const sid=randomUUID(),rid=randomUUID(),tid=randomUUID(); cohorts.push({sid,rid,tid,owner,policy});
            sql(`BEGIN;
                INSERT INTO public.recurring_series(id,user_id,state,mode,template_title,current_rule_id,generation_revision,last_generated_rule_id,last_generated_index)
                    VALUES('${sid}','${owner}','${state}','fixed','Synthetic closed window','${rid}',1,'${rid}',0);
                INSERT INTO public.recurring_rule_versions(id,user_id,series_id,version_no,mode,frequency,interval,anchor_date,end_date,date_field,timezone,unfinished_policy,generation_from,generation_until)
                    VALUES('${rid}','${owner}','${sid}',1,'fixed','day',1,'2000-01-01','2000-01-10','planned_date','UTC','${policy}','2000-01-01T00:00Z','2000-01-05T00:00Z');
                INSERT INTO public.tasks(id,user_id,title,recurring_series_id,recurrence_rule_id,recurrence_index,original_scheduled_date,original_available_at,
                    original_expires_on,original_expires_at,recurrence_policy,keep_outstanding_override,recurrence_outcome,recurrence_revision,recurrence_calendar_anchor_date,planned_date)
                    VALUES('${tid}','${owner}','Synthetic imported slot','${sid}','${rid}',0,'2000-01-01','2000-01-01T00:00Z',
                        CASE WHEN '${policy}'='replace' THEN DATE '2000-01-02' END,CASE WHEN '${policy}'='replace' THEN TIMESTAMPTZ '2000-01-02T00:00Z' END,
                        '${policy}',false,'pending',1,'2000-01-01','2000-01-01'); COMMIT;`);
        }
        const own=ok(await a.rpc('catch_up_recurring_tasks',{}),'closed owner catch-up');
        assert.equal(own.generated,6); assert(own.catch_up_required && own.blocked_series_count===1);
        assert.equal(sql(`SELECT count(*) FROM public.tasks WHERE recurring_series_id='${cohorts[2].sid}'`),'1');
        for (const cohort of cohorts.slice(0,2)) {
            const rows=ok(await a.from('tasks').select().eq('recurring_series_id',cohort.sid).order('recurrence_index'),'closed historical rows');
            assert.deepEqual(rows.map(t=>t.original_scheduled_date),['2000-01-01','2000-01-02','2000-01-03','2000-01-04']);
            assert.equal(rows[0].id,cohort.tid);
            assert(rows.every(t=>t.recurrence_outcome===(cohort.policy==='replace'?'missed':'pending') && !t.is_done && t.completed_at===null));
            if (cohort.policy==='replace') assert(rows.every(t=>t.outcome_effective_at===t.original_expires_at));
        }
        const job=JSON.parse(sql(`BEGIN; SET LOCAL statement_timeout='15s'; SET LOCAL ROLE recurrence_local_job;
            SELECT recurrence_private.run_reconciliation_batch(100,32); COMMIT;`));
        assert.equal(job.generated,3); assert(job.catch_up_required && job.blocked_series_count===1);
        assert.equal(ok(await b.from('tasks').select('id').eq('recurring_series_id',cohorts[2].sid),'other owner historical read').length,4);
        const again=ok(await a.rpc('catch_up_recurring_tasks',{}),'closed retry'); assert.equal(again.processed_slots,0);
        console.log('PASS: native owner/private-worker inactive historical catch-up, exact closure, direct Missed/Keep outcomes, identity, isolation and idempotence alongside quarantine');
    }
    if (fixedResume) {
        const seed=ok(await a.from('tasks').insert({user_id:authA.user.id,title:'Fixed Resume fixture',description:'**Preserved**',planned_date:'2040-01-31',due_date:'2040-02-09'}).select().single(),'Resume seed');
        const original=ok(await a.rpc('convert_task_to_recurring',{p_task_id:seed.id,p_request_id:randomUUID(),p_expected_updated_at:seed.updated_at,
            p_rule:{mode:'fixed',frequency:'month',interval:1,anchor_date:'2040-01-31',date_field:'planned_date',timezone:'UTC',unfinished_policy:'replace'}}),'Resume conversion');
        const paused=ok(await a.rpc('pause_recurring_series',{p_series_id:original.series_id,p_request_id:randomUUID(),p_expected_series_revision:original.current_series_revision}),'Pause before Resume');
        const before=ok(await a.from('tasks').select().eq('id',seed.id).single(),'Resume task snapshot');
        const closed=ok(await a.from('recurring_rule_versions').select().eq('id',original.rule_id).single(),'Resume closed rule snapshot');
        const input={p_series_id:original.series_id,p_request_id:randomUUID(),p_expected_series_revision:paused.current_series_revision,
            p_first_occurrence_date:'2040-02-29',p_rule:{mode:'fixed',frequency:'month',interval:1,anchor_date:'2040-01-31',date_field:'due_date',timezone:'UTC',unfinished_policy:'keep'}};
        assert.equal((await b.rpc('resume_recurring_series',input)).error?.code,'42501');
        assert((await anon.rpc('resume_recurring_series',input)).error);
        const resumed=ok(await a.rpc('resume_recurring_series',input),'fixed Resume');
        assert.equal(resumed.rule_version_no,2); assert.equal(resumed.current_state,'active');
        assert.equal(resumed.current_series_revision,paused.current_series_revision+1);
        assert.deepEqual(ok(await a.from('tasks').select().eq('id',seed.id).single(),'Resume task unchanged'),before);
        assert.deepEqual(ok(await a.from('recurring_rule_versions').select().eq('id',original.rule_id).single(),'Resume closed window unchanged'),closed);
        assert.equal(sql(`SELECT recurrence_private.first_required_index(r) FROM public.recurring_rule_versions r WHERE id='${resumed.rule_id}'`),'1');
        assert.equal(sql(`SELECT generation_from='2040-02-29T00:00Z'::timestamptz FROM public.recurring_rule_versions WHERE id='${resumed.rule_id}'`),'t');
        assert.equal((await a.rpc('resume_recurring_series',{...input,p_request_id:randomUUID(),p_expected_series_revision:resumed.current_series_revision})).error?.code,'23514');
        assert.equal((await a.rpc('resume_recurring_series',{...input,p_first_occurrence_date:'2040-03-31'})).error?.code,'22023');
        const ended=ok(await a.rpc('end_recurring_series',{p_series_id:original.series_id,p_request_id:randomUUID(),p_expected_series_revision:resumed.current_series_revision}),'End resumed series');
        const replay=ok(await a.rpc('resume_recurring_series',input),'Resume retry after End');
        assert.equal(replay.rule_id,resumed.rule_id); assert.equal(replay.current_state,'ended'); assert.equal(replay.current_series_revision,ended.current_series_revision);
        assert.equal((await a.from('recurring_series').update({state:'active'}).eq('id',original.series_id)).error?.code,'42501');
        const blocked=JSON.parse(sql(`SELECT jsonb_build_object('id',s.id,'revision',s.generation_revision) FROM public.recurring_series s
            JOIN recurrence_private.reconciliation_turns t ON t.series_id=s.id WHERE s.user_id='${authA.user.id}' AND t.boundary_blocked_at IS NOT NULL LIMIT 1`));
        const blockedPause=ok(await a.rpc('pause_recurring_series',{p_series_id:blocked.id,p_request_id:randomUUID(),p_expected_series_revision:blocked.revision}),'Pause quarantined series');
        assert.equal((await a.rpc('resume_recurring_series',{...input,p_series_id:blocked.id,p_request_id:randomUUID(),p_expected_series_revision:blockedPause.current_series_revision})).error?.code,'55000');
        console.log('PASS: native fixed Resume, retained month anchor, immutable tasks/windows, fresh receipt after End, owner/direct-write denial and unchanged quarantine');

        const sid=randomUUID(),rid=randomUUID(),tid=randomUUID();
        sql(`BEGIN;
            INSERT INTO public.recurring_series(id,user_id,state,mode,template_title,current_rule_id,generation_revision,last_generated_rule_id,last_generated_index)
                VALUES('${sid}','${authA.user.id}','paused','fixed','Resume history','${rid}',1,'${rid}',0);
            INSERT INTO public.recurring_rule_versions(id,user_id,series_id,version_no,mode,frequency,interval,anchor_date,end_date,date_field,timezone,unfinished_policy,generation_from,generation_until)
                VALUES('${rid}','${authA.user.id}','${sid}',1,'fixed','day',1,'2000-01-01','2000-01-10','planned_date','UTC','keep','2000-01-01T00:00Z','2000-01-05T00:00Z');
            INSERT INTO public.tasks(id,user_id,title,recurring_series_id,recurrence_rule_id,recurrence_index,original_scheduled_date,original_available_at,recurrence_policy,keep_outstanding_override,recurrence_outcome,recurrence_revision,recurrence_calendar_anchor_date,planned_date)
                VALUES('${tid}','${authA.user.id}','Resume imported slot','${sid}','${rid}',0,'2000-01-01','2000-01-01T00:00Z','keep',false,'pending',1,'2000-01-01','2000-01-01'); COMMIT;`);
        const historyInput={...input,p_series_id:sid,p_request_id:randomUUID(),p_expected_series_revision:1,p_first_occurrence_date:'2040-01-05',
            p_rule:{mode:'fixed',frequency:'day',interval:1,date_field:'planned_date',timezone:'UTC',unfinished_policy:'keep'}};
        const resumedHistory=ok(await a.rpc('resume_recurring_series',historyInput),'Resume historical backlog');
        assert.equal(sql(`SELECT count(*) FROM public.tasks WHERE recurring_series_id='${sid}'`),'1');
        assert.equal(sql(`SELECT count(*) FROM recurrence_private.generation_progress WHERE series_id='${sid}'`),'0');
        const caught=ok(await a.rpc('catch_up_recurring_tasks',{}),'Resume historical catch-up');
        assert.equal(caught.generated,3); assert(caught.catch_up_required && caught.blocked_series_count===1);
        const rows=ok(await a.from('tasks').select().eq('recurring_series_id',sid).order('recurrence_index'),'Resumed history');
        assert.deepEqual(rows.map(t=>t.original_scheduled_date),['2000-01-01','2000-01-02','2000-01-03','2000-01-04']);
        assert.equal(rows[0].id,tid); assert(rows.every(t=>t.recurrence_rule_id===rid && t.recurrence_outcome==='pending'));
        assert.equal(sql(`SELECT count(*) FROM public.tasks WHERE recurrence_rule_id='${resumedHistory.rule_id}'`),'0');
        assert.equal(ok(await a.rpc('catch_up_recurring_tasks',{}),'Resumed historical retry').processed_slots,0);
        assert.equal(ok(await b.from('tasks').select('id').eq('recurring_series_id',sid),'Resumed history cross-owner denial').length,0);
        console.log('PASS: native Resume performs no inline catch-up, preserves closed historical discovery and skips the paused gap/new future window');
    }
    if (completionEditing) {
        const seed=ok(await a.from('tasks').insert({user_id:authA.user.id,title:'Completion editing',description:'**Preserved**',planned_date:'2040-01-31',due_date:'2040-02-09'}).select().single(),'completion editing seed');
        const rule={mode:'after_completion',frequency:'month',interval:1,anchor_date:'2040-01-31',timezone:'UTC',date_field:'planned_date',unfinished_policy:null};
        const original=ok(await a.rpc('convert_task_to_recurring',{p_task_id:seed.id,p_request_id:randomUUID(),p_expected_updated_at:seed.updated_at,p_rule:rule}),'completion edit conversion');
        const before=ok(await a.from('tasks').select().eq('id',seed.id).single(),'head snapshot');
        const input={p_series_id:original.series_id,p_request_id:randomUUID(),p_expected_series_revision:original.current_series_revision,p_rule:{...rule,interval:2,timezone:'America/New_York',date_field:'due_date'}};
        assert.equal((await b.rpc('revise_completion_recurring_rule',input)).error?.code,'42501');
        assert((await anon.rpc('revise_completion_recurring_rule',input)).error);
        const edited=ok(await a.rpc('revise_completion_recurring_rule',input),'completion edit');
        assert.equal(edited.rule_version_no,2);
        assert.deepEqual(ok(await a.from('tasks').select().eq('id',seed.id).single(),'head unchanged'),before);
        assert.equal(sql(`SELECT old.generation_until=new.generation_from FROM public.recurring_rule_versions old,public.recurring_rule_versions new WHERE old.id='${original.rule_id}' AND new.id='${edited.rule_id}'`),'t');
        assert.equal(ok(await a.rpc('revise_completion_recurring_rule',input),'edit retry').rule_id,edited.rule_id);
        assert.equal((await a.rpc('revise_completion_recurring_rule',{...input,p_request_id:randomUUID()})).error?.code,'40001');
        assert.equal((await a.from('recurring_rule_versions').update({interval:3}).eq('id',edited.rule_id)).error?.code,'42501');
        const skipped=ok(await a.rpc('skip_recurring_occurrence',{p_task_id:seed.id,p_request_id:randomUUID(),p_expected_task_revision:before.recurrence_revision,p_expected_series_revision:edited.current_series_revision}),'Skip edited head');
        const successor=skipped.affected_task_ids.find(id=>id!==seed.id);
        const head=ok(await a.from('tasks').select().eq('id',successor).single(),'edited successor');
        assert.equal(head.original_scheduled_date,'2040-03-31'); assert.equal(head.due_date,'2040-03-31'); assert.equal(head.planned_date,null);
        assert.equal(head.recurrence_rule_id,edited.rule_id); assert.equal(head.recurrence_calendar_anchor_date,'2040-01-31');
        const nextRule={...rule,frequency:'week',interval:2,anchor_date:'2040-01-31',timezone:'Pacific/Kiritimati'};
        const second=ok(await a.rpc('revise_completion_recurring_rule',{...input,p_request_id:randomUUID(),p_expected_series_revision:skipped.current_series_revision,p_rule:nextRule}),'second prospective edit');
        const completed=ok(await a.rpc('complete_recurring_occurrence',{p_task_id:head.id,p_request_id:randomUUID(),p_expected_task_revision:head.recurrence_revision,p_expected_series_revision:second.current_series_revision}),'Complete edited head');
        const done=ok(await a.from('tasks').select().eq('id',head.id).single(),'completion timestamp');
        const childId=completed.affected_task_ids.find(id=>id!==head.id); const child=ok(await a.from('tasks').select().eq('id',childId).single(),'actual completion successor');
        assert.equal(child.original_scheduled_date,sql(`SELECT (('${done.completed_at}'::timestamptz AT TIME ZONE 'Pacific/Kiritimati')::date+14)::text`));
        assert.equal(child.recurrence_rule_id,second.rule_id);
        const replay=ok(await a.rpc('revise_completion_recurring_rule',input),'old edit fresh metadata');
        assert.equal(replay.rule_id,edited.rule_id); assert.equal(replay.current_rule_id,second.rule_id);
        const restored=ok(await a.rpc('restore_recurring_occurrence',{p_task_id:done.id,p_request_id:randomUUID(),p_expected_task_revision:done.recurrence_revision,p_expected_series_revision:completed.current_series_revision}),'restore edited history');
        ok(await a.rpc('complete_recurring_occurrence',{p_task_id:done.id,p_request_id:randomUUID(),p_expected_task_revision:restored.current_task_revision,p_expected_series_revision:restored.current_series_revision}),'recomplete edited history');
        assert.equal(ok(await a.from('tasks').select('id').eq('generated_from_task_id',done.id),'one successor').length,1);
        console.log('PASS: native completion edits preserve head/history, use prospective Skip/actual Complete rules, retain anchors, deny other owners and never duplicate restored advancement');
    }
    if (completionResume) {
        const seed=ok(await a.from('tasks').insert({user_id:authA.user.id,title:'Resume native fixture',description:'**Unchanged**',planned_date:'2040-01-31',due_date:'2040-02-09'}).select().single(),'Resume seed');
        const rule={mode:'after_completion',frequency:'month',interval:1,anchor_date:'2040-01-31',timezone:'UTC',date_field:'planned_date',unfinished_policy:null};
        const original=ok(await a.rpc('convert_task_to_recurring',{p_task_id:seed.id,p_request_id:randomUUID(),p_expected_updated_at:seed.updated_at,p_rule:rule}),'Resume conversion');
        const paused=ok(await a.rpc('pause_recurring_series',{p_series_id:original.series_id,p_request_id:randomUUID(),p_expected_series_revision:original.current_series_revision}),'Pause head');
        const before=ok(await a.from('tasks').select().eq('id',seed.id).single(),'old head');
        const input={p_series_id:original.series_id,p_request_id:randomUUID(),p_expected_series_revision:paused.current_series_revision,p_expected_head_id:seed.id,p_restart_date:null,p_rule:{...rule,interval:2,date_field:'due_date',timezone:'America/New_York'}};
        assert.equal((await b.rpc('resume_completion_recurring_series',input)).error?.code,'42501');assert((await anon.rpc('resume_completion_recurring_series',input)).error);
        const retained=ok(await a.rpc('resume_completion_recurring_series',input),'Retain head');
        assert(retained.retained_head && retained.created_task_id===null && retained.current_state==='active');
        assert.deepEqual(ok(await a.from('tasks').select().eq('id',seed.id).single(),'Unchanged head'),before);
        const skipped=ok(await a.rpc('skip_recurring_occurrence',{p_task_id:seed.id,p_request_id:randomUUID(),p_expected_task_revision:before.recurrence_revision,p_expected_series_revision:retained.current_series_revision}),'Skip retained head');
        const nextId=skipped.affected_task_ids.find(id=>id!==seed.id);const head=ok(await a.from('tasks').select().eq('id',nextId).single(),'old next head');assert.equal(head.original_scheduled_date,'2040-03-31');
        const pausedAgain=ok(await a.rpc('pause_recurring_series',{p_series_id:original.series_id,p_request_id:randomUUID(),p_expected_series_revision:skipped.current_series_revision}),'Pause next');
        const completed=ok(await a.rpc('complete_recurring_occurrence',{p_task_id:head.id,p_request_id:randomUUID(),p_expected_task_revision:head.recurrence_revision,p_expected_series_revision:pausedAgain.current_series_revision}),'Complete while inactive');
        assert.equal((await a.rpc('resume_completion_recurring_series',input)).data.applied_head_id,seed.id,'Old successful request is acknowledgement only');
        assert.equal((await a.rpc('resume_completion_recurring_series',{...input,p_request_id:randomUUID()})).error?.code,'40001','Stale retain intent cannot become restart');
        const restart={...input,p_request_id:randomUUID(),p_expected_series_revision:completed.current_series_revision,p_expected_head_id:null,p_restart_date:'2040-02-29',p_rule:{...rule,date_field:'due_date'}};
        const restarted=ok(await a.rpc('resume_completion_recurring_series',restart),'Intentional root');
        const root=ok(await a.from('tasks').select().eq('id',restarted.created_task_id).single(),'new root');
        assert.equal(root.generated_from_task_id,null);assert.equal(root.recurrence_index,0);assert.equal(root.original_scheduled_date,'2040-02-29');assert.equal(root.planned_date,null);assert.equal(root.due_date,'2040-02-29');assert.equal(root.recurrence_advanced_at,null);
        assert.equal(ok(await a.rpc('resume_completion_recurring_series',restart),'Restart retry').created_task_id,root.id);
        assert.equal(sql(`SELECT count(*) FROM recurrence_private.completion_restart_origins WHERE task_id='${root.id}'`),'1');
        assert((await a.schema('recurrence_private').from('completion_restart_origins').select('task_id')).error);
        assert.equal((await a.from('tasks').insert({id:randomUUID(),user_id:authA.user.id,title:'forged root',recurring_series_id:original.series_id,recurrence_rule_id:restarted.rule_id,recurrence_index:1})).error?.code,'42501');
        const early=ok(await a.rpc('complete_recurring_occurrence',{p_task_id:root.id,p_request_id:randomUUID(),p_expected_task_revision:root.recurrence_revision,p_expected_series_revision:restarted.current_series_revision}),'Early root completion');
        const finished=ok(await a.from('tasks').select().eq('id',root.id).single(),'root completed timestamp');const childId=early.affected_task_ids.find(id=>id!==root.id);
        const child=ok(await a.from('tasks').select().eq('id',childId).single(),'actual successor');
        assert.equal(child.original_scheduled_date,sql(`SELECT recurrence_private.completion_successor_date(r,('${finished.completed_at}'::timestamptz AT TIME ZONE r.timezone)::date,('${finished.completed_at}'::timestamptz AT TIME ZONE r.timezone)::date)::text FROM public.recurring_rule_versions r WHERE id='${restarted.rule_id}'`));
        const pausedThird=ok(await a.rpc('pause_recurring_series',{p_series_id:original.series_id,p_request_id:randomUUID(),p_expected_series_revision:early.current_series_revision}),'Pause successor');
        const handled=ok(await a.rpc('skip_recurring_occurrence',{p_task_id:child.id,p_request_id:randomUUID(),p_expected_task_revision:child.recurrence_revision,p_expected_series_revision:pausedThird.current_series_revision}),'Inactive Skip');
        const today=sql("SELECT (clock_timestamp() AT TIME ZONE 'Pacific/Kiritimati')::date::text");const past=sql(`SELECT DATE '${today}'-1`);
        const current={...restart,p_request_id:randomUUID(),p_expected_series_revision:handled.current_series_revision,p_restart_date:today,p_rule:{...rule,frequency:'day',anchor_date:today,timezone:'Pacific/Kiritimati'}};
        assert.equal((await a.rpc('resume_completion_recurring_series',{...current,p_restart_date:past})).error?.code,'22023');
        const second=ok(await a.rpc('resume_completion_recurring_series',current),'Today in zone');assert.notEqual(second.created_task_id,root.id);
        const restored=ok(await a.rpc('restore_recurring_occurrence',{p_task_id:root.id,p_request_id:randomUUID(),p_expected_task_revision:finished.recurrence_revision,p_expected_series_revision:second.current_series_revision}),'Historical root restore');
        const count=ok(await a.from('tasks').select('id').eq('recurring_series_id',original.series_id),'count before re-complete').length;
        const recompleted=ok(await a.rpc('complete_recurring_occurrence',{p_task_id:root.id,p_request_id:randomUUID(),p_expected_task_revision:restored.current_task_revision,p_expected_series_revision:restored.current_series_revision}),'Historical root re-complete');
        assert.equal(ok(await a.from('tasks').select('id').eq('recurring_series_id',original.series_id),'count after re-complete').length,count);
        assert.equal(recompleted.current_series_revision,restored.current_series_revision+1);
        assert.equal(sql(`SELECT count(*) FROM recurrence_private.completion_restart_origins WHERE series_id='${original.series_id}'`),'2');
        console.log('PASS: native A/B Resume, stale retain conflict, immediate early completion, today/past timezone policy, multiple permanent roots and independent restored history');
        const pausedLast=ok(await a.rpc('pause_recurring_series',{p_series_id:original.series_id,p_request_id:randomUUID(),p_expected_series_revision:recompleted.current_series_revision}),'Pause final root');
        const lastTask=ok(await a.from('tasks').select().eq('id',second.created_task_id).single(),'last root');
        const lastHandled=ok(await a.rpc('skip_recurring_occurrence',{p_task_id:lastTask.id,p_request_id:randomUUID(),p_expected_task_revision:lastTask.recurrence_revision,p_expected_series_revision:pausedLast.current_series_revision}),'Handle final root while inactive');
        assert.equal(sql("SELECT count(*) FROM pg_constraint WHERE conrelid='recurrence_private.completion_restart_origins'::regclass AND pg_get_constraintdef(oid)='UNIQUE (handled_witness_id)'"),'1');
        const snapshot=()=>sql(`SELECT jsonb_build_object(
            'series',(SELECT to_jsonb(s) FROM public.recurring_series s WHERE id='${original.series_id}'),
            'tasks',(SELECT jsonb_agg(to_jsonb(t) ORDER BY id) FROM public.tasks t WHERE recurring_series_id='${original.series_id}'),
            'rules',(SELECT jsonb_agg(to_jsonb(r) ORDER BY version_no) FROM public.recurring_rule_versions r WHERE series_id='${original.series_id}'),
            'origins',(SELECT jsonb_agg(to_jsonb(o) ORDER BY task_id) FROM recurrence_private.completion_restart_origins o WHERE series_id='${original.series_id}'),
            'receipts',(SELECT jsonb_agg(to_jsonb(r) ORDER BY request_id) FROM recurrence_private.action_receipts r WHERE series_id='${original.series_id}'))`);
        // Trusted local-only corruption; all attempted Resume writes use the
        // authenticated API. No guard or policy is disabled.
        sql(`UPDATE public.recurring_series SET last_generated_rule_id='${head.recurrence_rule_id}',last_generated_index=${head.recurrence_index} WHERE id='${original.series_id}'`);
        for (const pruned of [false,true]) {
            if (pruned) sql(`DELETE FROM recurrence_private.action_receipts WHERE user_id='${authA.user.id}' AND series_id='${original.series_id}'`);
            const beforeFailure=snapshot();
            const attempt={...restart,p_request_id:randomUUID(),p_expected_series_revision:lastHandled.current_series_revision,p_restart_date:'2040-04-30'};
            assert.equal((await a.rpc('resume_completion_recurring_series',attempt)).error?.code,'55000');
            assert.equal((await b.rpc('resume_completion_recurring_series',attempt)).error?.code,'42501');
            assert((await anon.rpc('resume_completion_recurring_series',attempt)).error);
            assert.equal(snapshot(),beforeFailure,'Rejected history must remain unchanged, including private origins and receipts');
        }
        sql(`UPDATE public.recurring_series SET last_generated_rule_id='${lastTask.recurrence_rule_id}',last_generated_index=${lastTask.recurrence_index} WHERE id='${original.series_id}'`);
        const recovered=ok(await a.rpc('resume_completion_recurring_series',{...restart,p_request_id:randomUUID(),p_expected_series_revision:lastHandled.current_series_revision,p_restart_date:'2040-04-30'}),'Resume correct latest witness after pruning');
        assert(recovered.created_task_id && recovered.created_task_id!==lastTask.id);
        assert.equal(sql(`SELECT count(*) FROM recurrence_private.completion_restart_origins WHERE series_id='${original.series_id}'`),'3');
        console.log('PASS: native consumed-witness cursor rejection before/after receipt pruning, unchanged private/public state, owner isolation and legitimate latest-witness recovery');
    }
    if (outcomes) {
        const pending = ok(await a.from('tasks').insert({user_id:authA.user.id,title:'Outcome smoke',planned_date:'2040-01-31',due_date:'2040-02-09'}).select().single(),'outcome seed');
        const linked = ok(await a.rpc('convert_task_to_recurring',{p_task_id:pending.id,p_request_id:randomUUID(),p_expected_updated_at:pending.updated_at,
            p_rule:{...args.p_rule,mode:'after_completion',unfinished_policy:null}}),'completion-based convert');
        const act = async (operation,id,client=a) => {
            const current=ok(await a.from('tasks').select().eq('id',id).single(),'current occurrence');
            const series=ok(await a.from('recurring_series').select('generation_revision').eq('id',linked.series_id).single(),'current series');
            return client.rpc(`${operation}_recurring_occurrence`,{p_task_id:id,p_request_id:randomUUID(),p_expected_task_revision:current.recurrence_revision,p_expected_series_revision:series.generation_revision});
        };
        const complete=ok(await act('complete',pending.id),'complete');
        const successor=complete.affected_task_ids.find(id=>id!==pending.id);
        assert(successor,'Completion must create exactly one successor');
        const original=ok(await a.from('tasks').select().eq('id',successor).single(),'successor read');
        assert.equal(original.due_date,null);
        const skip=ok(await act('skip',successor),'skip');
        assert(skip.affected_task_ids.some(id=>id!==successor));
        const restored=ok(await act('restore',pending.id),'restore');
        assert.equal(restored.operation,'restore');
        const reopened=ok(await a.from('tasks').select().eq('id',pending.id).single(),'restored read');
        assert.equal(reopened.completed_at,null);
        const again=ok(await act('complete',pending.id),'recomplete');
        assert.equal(again.affected_task_ids.length,1);
        assert.equal(ok(await a.from('tasks').select('id').eq('recurring_series_id',linked.series_id),'series count').length,3);
        assert.equal((await act('restore',pending.id,b)).error?.code,'42501');
        assert.equal((await a.from('tasks').update({recurrence_advanced_at:null}).eq('id',pending.id)).error?.code,'23514');
        console.log('PASS: actual local outcome RPCs, successor/skip, restore without rewind, cross-owner and direct-marker denial');
    }
    if (workingSetRead) {
        const grant='public.read_recurring_task_working_set(date,date,uuid,integer)';
        sql(`GRANT EXECUTE ON FUNCTION ${grant} TO authenticated; NOTIFY pgrst,'reload schema';`);
        const readTask=ok(await a.from('tasks').insert({user_id:authA.user.id,title:'Read contract archive',planned_date:'2040-01-31'}).select().single(),'read fixture task');
        const readSeries=ok(await a.rpc('convert_task_to_recurring',{p_task_id:readTask.id,p_request_id:randomUUID(),p_expected_updated_at:readTask.updated_at,p_rule:args.p_rule}),'read fixture conversion');
        const skipTask=ok(await a.from('tasks').select().eq('id',readTask.id).single(),'read fixture occurrence');
        const skipSeries=ok(await a.from('recurring_series').select('generation_revision').eq('id',readSeries.series_id).single(),'read fixture series');
        ok(await a.rpc('skip_recurring_occurrence',{p_task_id:skipTask.id,p_request_id:randomUUID(),p_expected_task_revision:skipTask.recurrence_revision,p_expected_series_revision:skipSeries.generation_revision}),'read fixture archive');
        const read=async client=>ok(await client.rpc('read_recurring_task_working_set',{p_projection_from:'2040-01-01',p_projection_through:'2040-03-30',p_management_after:null,p_management_limit:50}),'coherent read');
        const snapshot=await read(a);
        assert.equal(snapshot.complete,true); assert.equal(snapshot.owner_id,authA.user.id);
        assert(snapshot.tasks.some(task=>task.is_done && task.recurrence_outcome==='completed'),
            'Completed recurring tasks belong in the ordinary complete working set');
        assert(!snapshot.tasks.some(task=>task.id===readTask.id),'Skipped task body must be excluded');
        assert(snapshot.materialized_slots.some(slot=>slot.task_id===readTask.id && slot.outcome==='skipped'),'Original archived slot identity must be retained');
        assert(snapshot.series.some(series=>series.id===readSeries.series_id));
        assert(snapshot.rule_versions.some(rule=>rule.id===readSeries.rule_id));
        const outsideHorizon=ok(await a.rpc('read_recurring_task_working_set',{p_projection_from:'2040-04-01',p_projection_through:'2040-06-29',p_management_after:null,p_management_limit:50}),'outside-horizon read');
        assert(!outsideHorizon.materialized_slots.some(slot=>slot.task_id===readTask.id),'Archived slot keys must be horizon bounded');
        const concurrentSeries=snapshot.series.find(series=>series.id===readSeries.series_id);
        const [duringRevision,revision] = await Promise.all([
            read(a),
            a.rpc('revise_recurring_rule',{p_series_id:readSeries.series_id,p_request_id:randomUUID(),
                p_expected_series_revision:concurrentSeries.generation_revision,p_first_occurrence_date:'2040-02-01',
                p_rule:{mode:'fixed',frequency:'week',interval:1,weekdays:[3],anchor_date:'2040-01-31',
                    date_field:'planned_date',timezone:'UTC',unfinished_policy:'replace'}}),
        ]);
        ok(revision,'concurrent rule revision');
        for (const candidate of [snapshot,duringRevision]) {
            assert(candidate.rule_versions.some(rule=>rule.id===readSeries.rule_id),
                'Historical rule referenced by an archived original slot must be retained');
            for (const series of candidate.series) {
                assert(candidate.rule_versions.some(rule=>rule.id===series.current_rule_id),
                    'Every returned series current_rule_id must have its rule in the same response snapshot');
            }
            for (const task of candidate.tasks.filter(task=>task.recurring_series_id)) {
                assert(candidate.series.some(series=>series.id===task.recurring_series_id));
                assert(candidate.rule_versions.some(rule=>rule.id===task.recurrence_rule_id),
                    'Every returned occurrence rule must be retained in the same response snapshot');
            }
        }
        const otherSnapshot=await read(b);
        assert(!otherSnapshot.tasks.some(task=>task.user_id===authA.user.id));
        assert(!otherSnapshot.series.some(series=>series.id===readSeries.series_id));
        assert((await anon.rpc('read_recurring_task_working_set',{p_projection_from:'2040-01-01',p_projection_through:'2040-03-30'})).error,'Anonymous RPC must fail');
        const invalid=await a.rpc('read_recurring_task_working_set',{p_projection_from:'2040-01-01',p_projection_through:'2040-04-01'});
        assert.equal(invalid.error?.code,'22023','Over-limit projection horizon must fail explicitly');
        assert.equal(sql(`SELECT count(*) FROM public.tasks WHERE id='${readTask.id}' AND recurrence_outcome='skipped'`),'1','Read must not mutate source rows');

        const headTask=ok(await a.from('tasks').insert({user_id:authA.user.id,title:'Read contract paused head',planned_date:'2040-01-31'}).select().single(),'management fixture task');
        const headSeries=ok(await a.rpc('convert_task_to_recurring',{p_task_id:headTask.id,p_request_id:randomUUID(),p_expected_updated_at:headTask.updated_at,
            p_rule:{...args.p_rule,mode:'after_completion',unfinished_policy:null}}),'management fixture conversion');
        const paused=ok(await a.rpc('pause_recurring_series',{p_series_id:headSeries.series_id,p_request_id:randomUUID(),p_expected_series_revision:headSeries.current_series_revision}),'management pause');
        const live=ok(await a.from('tasks').select().eq('id',headTask.id).single(),'management occurrence');
        ok(await a.rpc('complete_recurring_occurrence',{p_task_id:live.id,p_request_id:randomUUID(),p_expected_task_revision:live.recurrence_revision,p_expected_series_revision:paused.current_series_revision}),'headless completion');
        const headless=ok(await a.from('recurring_series').select('state,advancing_task_id').eq('id',headSeries.series_id).single(),'headless series');
        assert.equal(headless.state,'paused'); assert.equal(headless.advancing_task_id,null);
        const management=await read(a);
        assert(management.management_page.series.some(series=>series.id===headSeries.series_id),'Paused/headless series must remain manageable');
        assert(management.management_page.current_rule_versions.some(rule=>rule.series_id===headSeries.series_id));
        console.log('PASS: native Auth/PostgREST coherent read under concurrent rule revision, archive deduplication, completed task retention, owner/anonymous denial, bounded management discoverability, read-only behavior and explicit limits');
    }
    if (sql("SELECT has_table_privilege('postgres','auth.users','DELETE')") === 't') {
        assert(/^[0-9a-f-]{36}$/.test(authA.user.id) && /^[0-9a-f-]{36}$/.test(authB.user.id));
        sql(`DELETE FROM auth.users WHERE id='${authA.user.id}';`);
        assert.equal(sql(`SELECT count(*) FROM public.tasks WHERE user_id='${authA.user.id}'`), '0');
        assert.equal(sql(`SELECT count(*) FROM public.recurring_series WHERE user_id='${authA.user.id}'`), '0');
        assert.equal(sql(`SELECT count(*) FROM recurrence_private.action_receipts WHERE user_id='${authA.user.id}'`), '0');
        assert.equal(sql(`SELECT count(*) FROM auth.users WHERE id='${authB.user.id}'`), '1');
        if(completionResume) assert.equal(sql(`SELECT count(*) FROM recurrence_private.completion_restart_origins WHERE user_id='${authA.user.id}'`),'0');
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
