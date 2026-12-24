"""Inactive Pause/End regression tests in disposable PostgreSQL only."""
import argparse
import concurrent.futures
import importlib.util
import json
import pathlib
import sys
import uuid

sys.dont_write_bytecode=True
ROOT=pathlib.Path(__file__).resolve().parents[1]
spec=importlib.util.spec_from_file_location('reconciliation_tests',ROOT/'scripts/test-recurring-reconciliation.py')
p=importlib.util.module_from_spec(spec); spec.loader.exec_module(p)
A,B=p.A,p.B
MIGRATION=ROOT/'supabase/migrations/20261203050000_add_recurring_series_state.sql'
SIGNATURES=[f'public.{op}_recurring_series(uuid,uuid,bigint)' for op in ['pause','end']]


def run(lab,node):
    prior=p.run(lab,node)
    for connection in lab.connections:
        if connection is not lab.admin: connection.close()
    admin=lab.connect()
    installed=lab.raw('hierarchy',MIGRATION.read_text(),check=False)
    assert installed.returncode==0,installed.stdout
    checks=[]
    def passed(name): checks.append(name); print('PASS: '+name,flush=True)
    def ident(): return str(uuid.uuid4())
    def fixture(sql):
        if sql.lstrip().startswith(('INSERT','UPDATE','DELETE','BEGIN;')): sql='SET ROLE postgres; '+sql
        result=lab.docker('exec','-i',lab.container,'psql','-XqAt','-v','ON_ERROR_STOP=1','-U','fixture_admin','-d','hierarchy',input=sql,check=False)
        assert result.returncode==0,result.stdout
        return result.stdout.strip()
    fixture(f"INSERT INTO auth.users VALUES ('{A}') ON CONFLICT DO NOTHING")
    user=lab.connect(role='authenticated',owner=A); other=lab.connect(role='authenticated',owner=B)
    anon=lab.connect(role='anon'); anon.execute("SET request.jwt.claim.sub=''")
    def error(sql,state='42501',connection=user): return p.r.o.c.s.h.expect_error(connection,sql,state)
    def row(table,key): return json.loads(admin.scalar(f"SELECT to_jsonb(t) FROM {table} t WHERE id='{key}'"))
    def tasks(sid): return json.loads(admin.scalar(f"SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY id),'[]') FROM public.tasks t WHERE recurring_series_id='{sid}'"))
    def revision(sid): return row('public.recurring_series',sid)['generation_revision']
    def state_sql(operation,sid,request=None,version=None):
        version=revision(sid) if version is None else version
        return f"SELECT public.{operation}_recurring_series('{sid}','{request or ident()}',{version})"
    def transition(operation,sid,**kwargs): return json.loads(user.scalar(state_sql(operation,sid,**kwargs)))
    def outcome_sql(operation,tid):
        task=row('public.tasks',tid)
        return f"SELECT public.{operation}_recurring_occurrence('{tid}','{ident()}',{task['recurrence_revision']},{revision(task['recurring_series_id'])})"
    def convert(mode='fixed',owner=A,policy='replace'):
        tid=ident(); connection=user if owner==A else other
        connection.execute(f"INSERT INTO public.tasks(id,user_id,title,description,planned_date,due_date) VALUES('{tid}','{owner}','State fixture','**Content**','2040-01-31','2040-02-09')")
        stamp=admin.scalar(f"SELECT updated_at::text FROM public.tasks WHERE id='{tid}'")
        definition=json.dumps(dict(mode=mode,frequency='month',interval=1,anchor_date='2040-01-31',date_field='planned_date',timezone='UTC',unfinished_policy=policy if mode=='fixed' else None))
        result=json.loads(connection.scalar(f"SELECT public.convert_task_to_recurring('{tid}','{ident()}','{stamp}',{p.r.o.c.literal(definition)}::jsonb)"))
        return result['series_id'],result['rule_id'],tid
    def historical(policy='replace',zone='UTC',anchor='2000-01-01',ending='2000-01-05'):
        sid,rid,tid=ident(),ident(),ident()
        fixture(f"""BEGIN;
            INSERT INTO public.recurring_series(id,user_id,mode,template_title,current_rule_id,generation_revision,last_generated_rule_id,last_generated_index)
                VALUES('{sid}','{A}','fixed','Historical state fixture','{rid}',1,'{rid}',0);
            INSERT INTO public.recurring_rule_versions(id,user_id,series_id,version_no,mode,frequency,interval,anchor_date,end_date,date_field,timezone,unfinished_policy,generation_from)
                VALUES('{rid}','{A}','{sid}',1,'fixed','day',1,'{anchor}','{ending}','planned_date','{zone}','{policy}','{anchor}T00:00Z');
            INSERT INTO public.tasks(id,user_id,title,recurring_series_id,recurrence_rule_id,recurrence_index,original_scheduled_date,original_available_at,
                original_expires_on,original_expires_at,recurrence_policy,keep_outstanding_override,recurrence_outcome,recurrence_revision,recurrence_calendar_anchor_date,planned_date)
                SELECT '{tid}','{A}','Historical imported task','{sid}','{rid}',0,'{anchor}',recurrence_private.resolve_boundary('{anchor}','{zone}'),
                    CASE WHEN '{policy}'='replace' THEN n.scheduled_date END,CASE WHEN '{policy}'='replace' THEN n.available_at END,
                    '{policy}',false,'pending',1,'{anchor}','{anchor}' FROM (SELECT 1) d LEFT JOIN LATERAL
                    recurrence_private.next_conversion_slot((SELECT r FROM public.recurring_rule_versions r WHERE r.id='{rid}'),'{anchor}T00:00Z') n ON true;
            COMMIT;""")
        return sid,rid,tid

    for role in ['anon','authenticated','service_role']:
        for function in SIGNATURES+['recurrence_private.apply_series_state(text,uuid,uuid,bigint)']:
            assert admin.scalar(f"SELECT NOT has_function_privilege('{role}','{function}','EXECUTE')")=='t'
        assert admin.scalar(f"SELECT NOT pg_has_role('{role}','recurrence_outcome_executor','SET') AND NOT pg_has_role('{role}','recurrence_outcome_executor','USAGE')")=='t'
    for function in SIGNATURES:
        assert admin.scalar(f"SELECT prosecdef AND proowner='recurrence_outcome_executor'::regrole AND proconfig @> ARRAY['search_path=\"\"','row_security=on'] FROM pg_proc WHERE oid='{function}'::regprocedure")=='t'
    assert admin.scalar("SELECT has_column_privilege('recurrence_outcome_executor','public.recurring_rule_versions','generation_until','UPDATE') AND NOT has_column_privilege('recurrence_outcome_executor','public.recurring_rule_versions','anchor_date','UPDATE') AND NOT has_column_privilege('recurrence_outcome_executor','public.recurring_rule_versions','frequency','UPDATE')")=='t'
    assert admin.scalar("SELECT NOT has_column_privilege('recurrence_reconciler','public.recurring_series','state','UPDATE') AND NOT pg_has_role('postgres','recurrence_outcome_executor','SET')")=='t'
    fixture(f"GRANT EXECUTE ON FUNCTION {','.join(SIGNATURES)},{p.r.o.c.RPC} TO authenticated; GRANT recurrence_test_job TO postgres WITH SET TRUE,INHERIT FALSE")
    worker=lab.connect(); worker.execute('SET ROLE recurrence_test_job'); worker.execute("SET request.jwt.claim.sub=''")
    def work(): return json.loads(worker.scalar('SELECT recurrence_private.run_reconciliation_batch(100,32)'))
    passed('non-superuser install reuses restricted outcome executor; APIs/private helper closed and worker cannot change state or rules')

    sid,rid,tid=convert(); before=tasks(sid); rule_before=row('public.recurring_rule_versions',rid); series_before=row('public.recurring_series',sid)
    request=ident(); original=state_sql('pause',sid,request=request,version=revision(sid))
    result=json.loads(user.scalar(original))
    assert result['current_state']=='paused' and result['current_series_revision']==2 and result['refresh_required']
    assert tasks(sid)==before
    rule_after=row('public.recurring_rule_versions',rid)
    assert rule_after['generation_until'] is not None and {k:v for k,v in rule_after.items() if k!='generation_until'}=={k:v for k,v in rule_before.items() if k!='generation_until'}
    current=row('public.recurring_series',sid)
    for key in ['advancing_task_id','last_generated_index','last_generated_rule_id','reconciled_through','template_title','current_rule_id']:
        assert current[key]==series_before[key]
    assert current['next_work_at']==before[0]['original_expires_at']
    paused=current.copy(); closure=rule_after['generation_until']
    assert json.loads(user.scalar(original))['applied_revision']==2
    assert transition('pause',sid)['current_series_revision']==2 and row('public.recurring_series',sid)==paused
    assert row('public.recurring_rule_versions',rid)['generation_until']==closure
    ended=transition('end',sid); assert ended['current_state']=='ended' and ended['current_series_revision']==3
    ended_before=row('public.recurring_series',sid)
    assert transition('end',sid)['current_series_revision']==3 and row('public.recurring_series',sid)==ended_before
    assert row('public.recurring_rule_versions',rid)['generation_until']==closure and tasks(sid)==before
    replay=json.loads(user.scalar(original)); assert replay['applied_revision']==2 and replay['current_state']=='ended' and replay['current_series_revision']==3
    assert admin.scalar(f"SELECT bool_and(task_id IS NULL AND affected_task_ids='{{}}'::uuid[]) FROM recurrence_private.action_receipts WHERE series_id='{sid}' AND operation IN ('pause','end')")=='t'
    passed('Active -> Paused -> Ended preserves every task and immutable rule field; same/different request retries return fresh state with no extra no-op revision')

    sid,rid,tid=convert(); expected=revision(sid); request=ident()
    transition('end',sid,request=request,version=expected)
    error(state_sql('pause',sid),'23514')
    error(state_sql('end',sid,version=expected),'PT409')
    error(state_sql('pause',sid,request=request,version=expected),'22023')
    other_sid,_,_=convert()
    error(state_sql('end',other_sid,request=request,version=expected),'22023')
    error(state_sql('end',sid,request=request,version=revision(sid)),'22023')
    error(state_sql('pause',other_sid),'42501',other)
    fixture(f"GRANT EXECUTE ON FUNCTION {','.join(SIGNATURES)} TO anon")
    error(state_sql('pause',other_sid),'42501',anon)
    fixture(f"REVOKE EXECUTE ON FUNCTION {','.join(SIGNATURES)} FROM anon")
    error(f"SELECT public.pause_recurring_series('{other_sid}','{ident()}',0)",'22023')
    error(f"UPDATE public.recurring_series SET state='paused' WHERE id='{other_sid}'")
    error(f"UPDATE public.recurring_rule_versions SET generation_until=clock_timestamp() WHERE id='{rid}'")
    error(f"UPDATE public.recurring_series SET state='active' WHERE id='{sid}'",'23514',admin)
    error(f"UPDATE public.recurring_series SET state='paused' WHERE id='{sid}'",'23514',admin)
    assert row('public.recurring_series',sid)['state']=='ended'
    passed('terminal End, stale revisions, conflicting request reuse, cross-account/anonymous access and direct state/rule mutation are rejected')

    sid,old,tid=convert(); future=ident()
    fixture(f"""BEGIN; UPDATE public.recurring_rule_versions SET generation_until=clock_timestamp() WHERE id='{old}';
        INSERT INTO public.recurring_rule_versions(id,user_id,series_id,version_no,mode,frequency,interval,anchor_date,date_field,timezone,unfinished_policy,generation_from)
            VALUES('{future}','{A}','{sid}',2,'fixed','month',1,'2040-01-31','due_date','UTC','replace','2040-01-01T00:00Z');
        UPDATE public.recurring_series SET current_rule_id='{future}' WHERE id='{sid}'; COMMIT;""")
    history=row('public.recurring_rule_versions',old)
    transition('pause',sid)
    assert row('public.recurring_rule_versions',future)['generation_until']==row('public.recurring_rule_versions',future)['generation_from']
    transition('end',sid)
    assert row('public.recurring_rule_versions',old)==history
    assert row('public.recurring_rule_versions',future)['generation_until']==row('public.recurring_rule_versions',future)['generation_from']
    passed('a future generation window closes empty without moving its start; historical closed windows never reopen or change')

    sid,rid,tid=convert()
    # Preexisting future materialization is a fixture, not a new public ensure API.
    future_task=ident()
    fixture(f"""INSERT INTO public.tasks(id,user_id,title,recurring_series_id,recurrence_rule_id,recurrence_index,original_scheduled_date,original_available_at,
        original_expires_on,original_expires_at,recurrence_policy,keep_outstanding_override,recurrence_outcome,recurrence_revision,recurrence_calendar_anchor_date,planned_date)
        VALUES('{future_task}','{A}','Already materialized future','{sid}','{rid}',1,'2040-02-29','2040-02-29T00:00Z','2040-03-31','2040-03-31T00:00Z','replace',true,'pending',1,'2040-01-31','2040-02-29');""")
    snapshot=tasks(sid); transition('pause',sid); transition('end',sid); work()
    assert tasks(sid)==snapshot
    passed('already materialized future tasks and sticky Keep survive Pause/End and subsequent reconciliation unchanged')

    for op in ['pause','end']:
        for policy in ['replace','keep']:
            sid,rid,tid=historical(policy=policy); before=tasks(sid)
            transition(op,sid); assert tasks(sid)==before
            work(); after=tasks(sid)
            assert len(after)==1 and after[0]['original_expires_at']==before[0]['original_expires_at']
            assert after[0]['recurrence_outcome']==('missed' if policy=='replace' else 'pending')
            if policy=='replace': assert after[0]['outcome_effective_at']==before[0]['original_expires_at']
            if op=='pause':
                transition('end',sid); assert tasks(sid)==after
    for op in ['pause','end']:
        sid,rid,tid=historical(); fixture(f"UPDATE public.tasks SET keep_outstanding_override=true WHERE id='{tid}'")
        task=row('public.tasks',tid)
        user.execute(f"SELECT public.reschedule_recurring_occurrence('{tid}','{ident()}',{task['recurrence_revision']},{revision(sid)},'planned_date','2040-01-01',false)")
        protected=tasks(sid); transition(op,sid); work()
        assert tasks(sid)==protected and protected[0]['keep_outstanding_override']
    passed('Pause/End does not resolve outstanding work; independent frozen Replace expiry still becomes Missed while Keep remains pending')

    for op in ['pause','end']:
        for mode in ['fixed','after_completion']:
            for action in ['complete','skip']:
                sid,rid,tid=convert(mode); transition(op,sid)
                user.execute(outcome_sql(action,tid)); done=row('public.tasks',tid)
                assert (done['recurrence_advanced_at'] is not None)==(mode=='after_completion') and len(tasks(sid))==1
                assert row('public.recurring_series',sid)['advancing_task_id'] is None
                if action=='complete':
                    user.execute(outcome_sql('restore',tid)); user.execute(outcome_sql('complete',tid))
                    assert len(tasks(sid))==1 and row('public.tasks',tid)['recurrence_advanced_at']==done['recurrence_advanced_at']
        sid,rid,parent=convert('after_completion'); user.execute(outcome_sql('complete',parent))
        child=admin.scalar(f"SELECT id FROM public.tasks WHERE generated_from_task_id='{parent}'"); child_before=row('public.tasks',child)
        preserved=tasks(sid); transition(op,sid); assert tasks(sid)==preserved
        user.execute(outcome_sql('restore',parent)); user.execute(outcome_sql('complete',parent))
        assert len(tasks(sid))==2 and row('public.tasks',child)==child_before
    passed('inactive fixed/completion-based Complete/Skip preserves obligations without successors; Restore/re-completion cannot restart a handled head or alter existing lineage')

    for isolation in ['READ COMMITTED','REPEATABLE READ','SERIALIZABLE']:
        for operation in ['pause','end']:
            for first in ['worker','state']:
                sid,rid,tid=historical(); expected=revision(sid)
                job=lab.connect(); job.execute('SET ROLE recurrence_test_job'); job.execute(f'BEGIN ISOLATION LEVEL {isolation}')
                owner=lab.connect(role='authenticated',owner=A); owner.execute(f'BEGIN ISOLATION LEVEL {isolation}')
                if first=='worker':
                    job.scalar('SELECT recurrence_private.run_reconciliation_batch(100,32)')
                    with concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
                        pending=pool.submit(owner.execute,state_sql(operation,sid,version=expected)); lab.blocked(owner,job); job.execute('COMMIT')
                        try: pending.result(timeout=10)
                        except p.r.o.c.s.h.SqlError as failure: assert failure.state in ('PT409','40001')
                        else: raise AssertionError('Stale state action survived worker revision')
                    owner.execute('ROLLBACK'); snapshot=tasks(sid); transition(operation,sid); assert tasks(sid)==snapshot and len(snapshot)==5
                else:
                    owner.execute(state_sql(operation,sid,version=expected))
                    result=json.loads(job.scalar('SELECT recurrence_private.run_reconciliation_batch(100,32)'))
                    assert result['catch_up_required'] and result['processed_slots']==0
                    job.execute('COMMIT'); owner.execute('COMMIT'); work(); assert len(tasks(sid))==1
                job.close(); owner.close()
    passed('actual Pause/End and worker in both orders at all isolation levels preserve committed slots, reject stale revisions and stop inactive generation')

    for isolation in ['READ COMMITTED','REPEATABLE READ','SERIALIZABLE']:
        for operation in ['pause','end']:
            for action in ['complete','skip']:
                for first in ['state','outcome']:
                    sid,rid,tid=convert('after_completion'); expected=revision(sid); outcome=outcome_sql(action,tid); change=state_sql(operation,sid,version=expected)
                    owner=lab.connect(role='authenticated',owner=A); acting=lab.connect(role='authenticated',owner=A)
                    owner.execute(f'BEGIN ISOLATION LEVEL {isolation}'); acting.execute(f'BEGIN ISOLATION LEVEL {isolation}')
                    one,two,first_sql,second_sql=(owner,acting,change,outcome) if first=='state' else (acting,owner,outcome,change)
                    one.execute(first_sql)
                    with concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
                        pending=pool.submit(two.execute,second_sql); lab.blocked(two,one); one.execute('COMMIT')
                        try: pending.result(timeout=10)
                        except p.r.o.c.s.h.SqlError as failure: assert failure.state in ('PT409','40001')
                        else: raise AssertionError('Stale conflicting state/outcome action succeeded')
                    two.execute('ROLLBACK'); owner.close(); acting.close()
                    if first=='state': user.execute(outcome_sql(action,tid)); assert len(tasks(sid))==1
                    else:
                        snapshot=tasks(sid); transition(operation,sid); assert tasks(sid)==snapshot and len(snapshot)==2
    passed('Pause/End versus actual Complete/Skip in both orders at all isolation levels serializes advancement and preserves at most one committed successor')

    for operation in ['pause','end']:
        for duplicate in [True,False]:
            sid,rid,tid=convert(); request=ident(); version=revision(sid)
            command=state_sql(operation,sid,request=request,version=version)
            second=command if duplicate else state_sql(operation,sid,version=version)
            one=lab.connect(role='authenticated',owner=A); two=lab.connect(role='authenticated',owner=A); one.execute('BEGIN'); one.execute(command)
            with concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
                pending=pool.submit(two.scalar,second); lab.blocked(two,one); one.execute('COMMIT')
                if duplicate: assert json.loads(pending.result(timeout=10))['current_series_revision']==2
                else:
                    try: pending.result(timeout=10)
                    except p.r.o.c.s.h.SqlError as failure: assert failure.state in ('PT409','40001')
                    else: raise AssertionError('Distinct stale transition request succeeded')
            one.close(); two.close()
            assert admin.scalar(f"SELECT count(*) FROM recurrence_private.action_receipts WHERE user_id='{A}' AND request_id='{request}'")=='1'
            assert revision(sid)==2
            assert transition(operation,sid)['current_series_revision']==2
    passed('concurrent same-ID retries share one receipt/revision; distinct stale IDs conflict and refreshed repeated targets are no-ops')

    for operation in ['pause','end']:
        sid,rid,tid=convert(); before=row('public.recurring_series',sid); rule_before=row('public.recurring_rule_versions',rid); snapshot=tasks(sid); request=ident()
        fixture("CREATE FUNCTION recurrence_private.fail_state_receipt() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.operation IN ('pause','end') THEN RAISE EXCEPTION 'Injected state receipt failure' USING ERRCODE='P0001'; END IF; RETURN NEW; END $$; CREATE TRIGGER fail_state_receipt BEFORE INSERT ON recurrence_private.action_receipts FOR EACH ROW EXECUTE FUNCTION recurrence_private.fail_state_receipt()")
        error(state_sql(operation,sid,request=request),'P0001')
        assert row('public.recurring_series',sid)==before and row('public.recurring_rule_versions',rid)==rule_before and tasks(sid)==snapshot
        fixture('DROP TRIGGER fail_state_receipt ON recurrence_private.action_receipts; DROP FUNCTION recurrence_private.fail_state_receipt()')
        transition(operation,sid,request=request)
    passed('receipt failure rolls back state, closure, revision and hints together; same request safely retries without touching tasks')

    pid,child=ident(),ident(); fixture(f"INSERT INTO public.projects(id,user_id,name) VALUES('{pid}','{A}','State project'); INSERT INTO public.projects(id,user_id,name,parent_project_id) VALUES('{child}','{A}','Child','{pid}')")
    sid,rid,tid=convert(); fixture(f"UPDATE public.tasks SET project_id='{pid}' WHERE id='{tid}'; UPDATE public.recurring_series SET template_project_id='{pid}' WHERE id='{sid}'")
    transition('pause',sid); user.execute(f"SELECT public.delete_project('{pid}')"); transition('end',sid)
    assert row('public.tasks',tid)['project_id'] is None and row('public.recurring_series',sid)['template_project_id'] is None
    assert row('public.projects',child)['parent_project_id'] is None
    ordinary=ident(); user.execute(f"INSERT INTO public.tasks(id,user_id,title) VALUES('{ordinary}','{A}','One-off')")
    user.execute(f"UPDATE public.tasks SET planned_date='2040-01-01',is_done=true,status='done' WHERE id='{ordinary}'"); assert row('public.tasks',ordinary)['completed_at'] is not None
    user.execute(f"UPDATE public.tasks SET planned_date=NULL,is_done=false,status='todo' WHERE id='{ordinary}'"); assert row('public.tasks',ordinary)['completed_at'] is None
    user.execute(f"DELETE FROM public.tasks WHERE id='{ordinary}'")
    passed('project RPC child promotion/Inbox semantics and ordinary task scheduling/completion/restoration/delete remain unchanged')

    sid,rid,tid=historical(policy='keep',zone='Pacific/Apia',anchor='2011-12-28',ending='2011-12-31')
    result=work(); assert result['blocked_series_count']==1
    marker=admin.scalar(f"SELECT to_jsonb(t) FROM recurrence_private.reconciliation_turns t WHERE series_id='{sid}'")
    snapshot=tasks(sid); progress=admin.scalar(f"SELECT coalesce(jsonb_agg(p),'[]') FROM recurrence_private.generation_progress p WHERE series_id='{sid}'")
    transition('pause',sid); transition('end',sid)
    assert tasks(sid)==snapshot and admin.scalar(f"SELECT to_jsonb(t) FROM recurrence_private.reconciliation_turns t WHERE series_id='{sid}'")==marker
    assert admin.scalar(f"SELECT coalesce(jsonb_agg(p),'[]') FROM recurrence_private.generation_progress p WHERE series_id='{sid}'")==progress
    result=work(); assert result['catch_up_required'] and result['blocked_series_count']==1 and result['selected_series']==0
    passed('Pause/End preserves quarantined diagnostics, task identities and durable progress; inactive blocked work is never reported repaired')

    b_sid,_,_=convert(owner=B); b_before=tasks(b_sid)
    fixture(f"DELETE FROM auth.users WHERE id='{A}'")
    for table in ['public.tasks','public.recurring_series','public.recurring_rule_versions','recurrence_private.action_receipts','recurrence_private.generation_progress','recurrence_private.reconciliation_turns']:
        assert admin.scalar(f"SELECT count(*) FROM {table} WHERE user_id='{A}'")=='0'
    assert tasks(b_sid)==b_before
    fixture(f"REVOKE EXECUTE ON FUNCTION {','.join(SIGNATURES)} FROM authenticated; REVOKE recurrence_test_job FROM postgres")
    passed('Auth-owner cleanup removes paused/ended history, taskless state receipts and blocked markers without affecting another account')
    return dict(postgres=lab.version,checks=checks,prior=prior)


def main():
    parser=argparse.ArgumentParser(description=__doc__); parser.add_argument('--node',default='node'); parser.add_argument('--image',default='public.ecr.aws/supabase/postgres:17.11.0.004'); parser.add_argument('--report',type=pathlib.Path)
    args=parser.parse_args(); lab=p.r.o.c.s.SchemaLab(args.image)
    try:
        lab.start(); report=run(lab,args.node)
        if args.report: args.report.parent.mkdir(parents=True,exist_ok=True); args.report.write_text(json.dumps(report,indent=2)+'\n')
        print(f"PASS: {len(report['checks'])} series-state groups plus complete Phase 2–5 regressions",flush=True)
    finally: lab.stop()

if __name__=='__main__': main()
