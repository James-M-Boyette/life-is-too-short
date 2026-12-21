"""Closed-window historical reconciliation; disposable local databases only."""
import argparse
import concurrent.futures
import importlib.util
import json
import pathlib
import sys
import uuid

sys.dont_write_bytecode=True
ROOT=pathlib.Path(__file__).resolve().parents[1]
spec=importlib.util.spec_from_file_location('fixed_edit_tests',ROOT/'scripts/test-recurring-fixed-rule-editing.py')
f=importlib.util.module_from_spec(spec); spec.loader.exec_module(f)
A,B=f.A,f.B
MIGRATION=ROOT/'supabase/migrations/20261203070000_reconcile_closed_recurring_windows.sql'
OWNER='public.catch_up_recurring_tasks(integer,integer)'
JOB='recurrence_private.run_reconciliation_batch(integer,integer)'


def run(lab,node):
    prior=f.run(lab,node)
    for connection in lab.connections:
        if connection is not lab.admin: connection.close()
    admin=lab.connect(); checks=[]
    def ident(): return str(uuid.uuid4())
    def passed(name): checks.append(name); print('PASS: '+name,flush=True)
    def fixture(sql):
        if sql.lstrip().startswith(('INSERT','UPDATE','DELETE','BEGIN;')): sql='SET ROLE postgres; '+sql
        result=lab.docker('exec','-i',lab.container,'psql','-XqAt','-v','ON_ERROR_STOP=1','-U','fixture_admin','-d','hierarchy',input=sql,check=False)
        assert result.returncode==0,result.stdout
        return result.stdout.strip()
    fixture(f"INSERT INTO auth.users VALUES ('{A}') ON CONFLICT DO NOTHING")
    user=lab.connect(role='authenticated',owner=A); other=lab.connect(role='authenticated',owner=B)
    def error(sql,state='42501',connection=user): return f.s.p.r.o.c.s.h.expect_error(connection,sql,state)
    def row(table,key): return json.loads(admin.scalar(f"SELECT to_jsonb(t) FROM {table} t WHERE id='{key}'"))
    def tasks(sid): return json.loads(admin.scalar(f"SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY recurrence_index),'[]') FROM public.tasks t WHERE recurring_series_id='{sid}'"))
    def rev(sid): return row('public.recurring_series',sid)['generation_revision']
    def literal(value): return f.s.p.r.o.c.literal(value)
    def series(state='paused',policy='keep',anchor='2000-01-01',ending='2000-01-10',until='2000-01-05T00:00Z',owner=A,zone='UTC',generation_from=None):
        start=generation_from or anchor+'T00:00Z'
        sid,rid,tid=ident(),ident(),ident(); closure='NULL' if until is None else literal(until)+'::timestamptz'
        fixture(f"""BEGIN;
            INSERT INTO public.recurring_series(id,user_id,state,mode,template_title,current_rule_id,generation_revision,last_generated_rule_id,last_generated_index)
                VALUES('{sid}','{owner}','{state}','fixed','Closed-window fixture','{rid}',1,'{rid}',0);
            INSERT INTO public.recurring_rule_versions(id,user_id,series_id,version_no,mode,frequency,interval,anchor_date,end_date,date_field,timezone,unfinished_policy,generation_from,generation_until)
                VALUES('{rid}','{owner}','{sid}',1,'fixed','day',1,'{anchor}','{ending}','planned_date','{zone}','{policy}','{start}',{closure});
            INSERT INTO public.tasks(id,user_id,title,recurring_series_id,recurrence_rule_id,recurrence_index,original_scheduled_date,original_available_at,
                original_expires_on,original_expires_at,recurrence_policy,keep_outstanding_override,recurrence_outcome,recurrence_revision,recurrence_calendar_anchor_date,planned_date)
                SELECT '{tid}','{owner}','Imported obligation','{sid}','{rid}',0,'{anchor}',recurrence_private.resolve_boundary('{anchor}','{zone}'),
                    CASE WHEN '{policy}'='replace' THEN n.scheduled_date END,CASE WHEN '{policy}'='replace' THEN n.available_at END,
                    '{policy}',false,'pending',1,'{anchor}','{anchor}' FROM (SELECT 1) d LEFT JOIN LATERAL
                    recurrence_private.next_conversion_slot((SELECT r FROM public.recurring_rule_versions r WHERE r.id='{rid}'),'{anchor}T00:00Z') n ON true;
            COMMIT;""")
        return sid,rid,tid
    def transition(op,sid): return f"SELECT public.{op}_recurring_series('{sid}','{ident()}',{rev(sid)})"
    def action(op,tid):
        task=row('public.tasks',tid); revision=rev(task['recurring_series_id'])
        if op=='reschedule': return f"SELECT public.reschedule_recurring_occurrence('{tid}','{ident()}',{task['recurrence_revision']},{revision},'planned_date','2040-01-01',false)"
        return f"SELECT public.{op}_recurring_occurrence('{tid}','{ident()}',{task['recurrence_revision']},{revision})"
    def edit(sid):
        definition=dict(mode='fixed',frequency='day',interval=1,date_field='planned_date',timezone='UTC',unfinished_policy='keep')
        return f"SELECT public.revise_recurring_rule('{sid}','{ident()}',{rev(sid)},'2040-01-01',{literal(json.dumps(definition))}::jsonb)"
    fixture(f"GRANT EXECUTE ON FUNCTION {OWNER},{','.join(f.s.SIGNATURES)} TO authenticated; GRANT recurrence_test_job TO postgres WITH SET TRUE,INHERIT FALSE")
    worker=lab.connect(); worker.execute('SET ROLE recurrence_test_job'); worker.execute("SET request.jwt.claim.sub=''")
    def work(limit=100,owner=user,series_limit=32):
        name=JOB.split('(')[0] if owner is worker else OWNER.split('(')[0]
        result=json.loads(owner.scalar(f'SELECT {name}({limit},{series_limit})'))
        assert result['processed_slots']+result['blocked_attempt_units']<=limit
        return result
    def drain(owner=user,limit=100):
        results=[]
        for _ in range(20):
            result=work(limit,owner); results.append(result)
            if not result['catch_up_required']: return results
        raise AssertionError('Finite fixture did not drain')

    sid,rid,tid=series(); before=tasks(sid); missing=work()
    assert len(tasks(sid))==1 and not missing['catch_up_required'] and missing['processed_slots']==0
    print('REPRODUCED: inactive closed window has unaccounted slots but old engine reports complete',flush=True)
    signatures=['recurrence_private.series_next_work(public.recurring_series)','recurrence_private.reconcile_batch(uuid,integer,integer)']
    acl_before=[admin.scalar(f"SELECT coalesce(proacl::text,'NULL')||coalesce(proconfig::text,'NULL')||proowner::text FROM pg_proc WHERE oid='{signature}'::regprocedure") for signature in signatures]
    result=lab.raw('hierarchy',MIGRATION.read_text(encoding='utf-8'),check=False); assert result.returncode==0,result.stdout
    assert acl_before==[admin.scalar(f"SELECT coalesce(proacl::text,'NULL')||coalesce(proconfig::text,'NULL')||proowner::text FROM pg_proc WHERE oid='{signature}'::regprocedure") for signature in signatures]
    result=work(); assert result['generated']==3 and not result['catch_up_required']
    assert [t['original_scheduled_date'] for t in tasks(sid)]==['2000-01-01','2000-01-02','2000-01-03','2000-01-04']
    assert row('public.tasks',tid)==before[0]
    assert work()['processed_slots']==0 and work()['selected_series']==0
    passed('reproduced false completion; corrected paused Keep history drains once with unchanged function ACL/ownership and imported task')

    for state in ['paused','ended']:
        for policy in ['replace','keep']:
            sid,rid,tid=series(state,policy,until='2000-01-04T12:00Z'); rules_before=row('public.recurring_rule_versions',rid)
            drain(); items=tasks(sid); assert len(items)==4
            assert all(t['original_available_at']<rules_before['generation_until'] for t in items)
            assert all(t['recurrence_outcome']==('missed' if policy=='replace' else 'pending') for t in items)
            if policy=='replace':
                assert items[-1]['original_expires_on']=='2000-01-05'
                assert all(not t['is_done'] and t['completed_at'] is None and t['outcome_effective_at']==t['original_expires_at'] for t in items)
            assert row('public.recurring_rule_versions',rid)==rules_before
    sid,rid,tid=series('ended','replace',ending='2000-01-03'); drain(); assert len(tasks(sid))==3
    assert tasks(sid)[-1]['recurrence_outcome']=='pending' and tasks(sid)[-1]['original_expires_at'] is None
    passed('Paused/Ended Replace/Keep historical slots honor half-open cutoffs, original next expiry outside closure and inclusive final end dates')

    for until,expected in [('2000-01-04T00:00Z',3),('2000-01-01T00:00Z',1),('2000-01-01T12:00Z',1)]:
        sid,rid,tid=series(until=until); before=tasks(sid); drain(); assert len(tasks(sid))==expected
        if expected==1: assert tasks(sid)==before
    # An actual future edit followed by Pause closes the unopened new window empty.
    tid=ident(); user.execute(f"INSERT INTO public.tasks(id,user_id,title) VALUES('{tid}','{A}','Future window')")
    stamp=admin.scalar(f"SELECT updated_at::text FROM public.tasks WHERE id='{tid}'")
    definition=dict(mode='fixed',frequency='day',interval=1,anchor_date='2040-01-01',date_field='planned_date',timezone='UTC',unfinished_policy='keep')
    converted=json.loads(user.scalar(f"SELECT public.convert_task_to_recurring('{tid}','{ident()}','{stamp}',{literal(json.dumps(definition))}::jsonb)"))
    future=converted['series_id']; user.execute(edit(future)); snapshot=tasks(future); user.execute(transition('pause',future)); drain()
    assert tasks(future)==snapshot
    sid,rid,tid=series(anchor='1990-01-01',ending='2000-01-10',until='2000-01-06T00:00Z',generation_from='2000-01-03T12:00Z')
    drain(); assert [t['original_scheduled_date'] for t in tasks(sid)]==['1990-01-01','2000-01-04','2000-01-05']
    assert tasks(sid)[1]['recurrence_index']>3000
    passed('exact closure excludes its boundary; empty windows and paused not-yet-open revised rules never generate future slots')

    sid,rid,tid=series('ended','keep',ending='2001-01-01',until='2001-01-02T00:00Z')
    user.execute('BEGIN'); one=work(60); two=work(60); three=work(60)
    assert [r['processed_slots'] for r in [one,two,three]]==[60,40,0] and three['catch_up_required']
    user.execute('COMMIT'); batches=drain(); assert len(tasks(sid))==367 and len(batches)>=3
    assert [t['recurrence_index'] for t in tasks(sid)]==list(range(367))
    b_sid,_,_=series(owner=B); before=tasks(b_sid); assert not work()['catch_up_required'] and tasks(b_sid)==before
    drain(worker); assert len(tasks(b_sid))==4
    passed('long inactive backlogs progress in bounded transactions with transaction-wide 100-unit cap, complete cursors and owner/worker isolation')

    sid,rid,tid=series(ending='2040-01-02'); materialized=ident(); future_id=ident()
    fixture(f"""INSERT INTO public.tasks(id,user_id,title,recurring_series_id,recurrence_rule_id,recurrence_index,original_scheduled_date,original_available_at,
        recurrence_policy,keep_outstanding_override,recurrence_outcome,recurrence_revision,recurrence_calendar_anchor_date,planned_date,is_done,status,outcome_effective_at,outcome_recorded_at)
        VALUES('{materialized}','{A}','Existing completed slot','{sid}','{rid}',2,'2000-01-03','2000-01-03T00:00Z','keep',false,'completed',1,'2000-01-01','2000-01-03',true,'done',statement_timestamp(),statement_timestamp());
        INSERT INTO public.tasks(id,user_id,title,recurring_series_id,recurrence_rule_id,recurrence_index,original_scheduled_date,original_available_at,
        recurrence_policy,keep_outstanding_override,recurrence_outcome,recurrence_revision,recurrence_calendar_anchor_date,planned_date)
        VALUES('{future_id}','{A}','Existing future','{sid}','{rid}',DATE '2040-01-01'-DATE '2000-01-01','2040-01-01','2040-01-01T00:00Z','keep',false,'pending',1,'2000-01-01','2040-01-01');""")
    frozen=[row('public.tasks',key) for key in [materialized,future_id]]; drain()
    assert len(tasks(sid))==5 and all(row('public.tasks',key)==snapshot for key,snapshot in zip([materialized,future_id],frozen))
    sid,rid,tid=series(policy='replace'); fixture(f"UPDATE public.tasks SET is_done=true,status='done',recurrence_outcome='completed',outcome_effective_at=statement_timestamp(),outcome_recorded_at=statement_timestamp() WHERE id='{tid}'")
    user.execute(action('restore',tid)); user.execute(action('reschedule',tid)); restored=row('public.tasks',tid); drain()
    assert row('public.tasks',tid)==restored and restored['keep_outstanding_override']
    passed('existing completed/future materializations are accounted without overwrite; restored and rescheduled sticky Keep survives historical backfill')

    for isolation in ['READ COMMITTED','REPEATABLE READ','SERIALIZABLE']:
        for operation in ['pause','end','revise','complete','skip','restore','reschedule']:
            for first in ['worker','action']:
                active=operation in ['pause','end','revise']
                sid,rid,tid=series('active' if active else 'paused','keep',ending='2000-01-04',until=None if active else '2000-01-05T00:00Z')
                if operation=='restore': user.execute(action('complete',tid))
                sql=transition(operation,sid) if operation in ['pause','end'] else edit(sid) if operation=='revise' else action(operation,tid)
                job=lab.connect(); job.execute('SET ROLE recurrence_test_job'); job.execute(f'BEGIN ISOLATION LEVEL {isolation}')
                actor=lab.connect(role='authenticated',owner=A); actor.execute(f'BEGIN ISOLATION LEVEL {isolation}')
                if first=='worker':
                    job.scalar('SELECT recurrence_private.run_reconciliation_batch(100,32)')
                    with concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
                        pending=pool.submit(actor.execute,sql); lab.blocked(actor,job); job.execute('COMMIT')
                        try: pending.result(timeout=10)
                        except f.s.p.r.o.c.s.h.SqlError as failure: assert failure.state in ('PT409','40001')
                        else: raise AssertionError('Stale action committed across reconciliation')
                    actor.execute('ROLLBACK')
                else:
                    actor.execute(sql); result=json.loads(job.scalar('SELECT recurrence_private.run_reconciliation_batch(100,32)'))
                    assert result['catch_up_required']; job.execute('COMMIT'); actor.execute('COMMIT')
                job.close(); actor.close(); drain(worker)
                assert len(tasks(sid))==4
                rule=row('public.recurring_rule_versions',rid)
                if rule['generation_until']: assert all(t['original_available_at']<rule['generation_until'] for t in tasks(sid))
                if first=='action' and operation in ['complete','skip']: assert row('public.tasks',tid)['recurrence_outcome']==('completed' if operation=='complete' else 'skipped')
                if first=='action' and operation=='reschedule': assert row('public.tasks',tid)['planned_date']=='2040-01-01'
    passed('worker versus Pause/End/revision/Complete/Skip/Restore/rescheduling in both orders at three isolation levels preserves history and serializes revisions')

    for first in ['worker','owner']:
        sid,rid,tid=series(); one=lab.connect(); one.execute('SET ROLE recurrence_test_job'); one.execute('BEGIN')
        two=lab.connect(role='authenticated',owner=A); two.execute('BEGIN')
        lead,follow=(one,two) if first=='worker' else (two,one)
        lead.scalar('SELECT '+('recurrence_private.run_reconciliation_batch' if first=='worker' else 'public.catch_up_recurring_tasks')+'(100,32)')
        remaining=json.loads(follow.scalar('SELECT '+('public.catch_up_recurring_tasks' if first=='worker' else 'recurrence_private.run_reconciliation_batch')+'(100,32)'))
        assert remaining['catch_up_required']; follow.execute('COMMIT'); lead.execute('COMMIT'); one.close(); two.close(); drain()
        assert len(tasks(sid))==4 and len({t['recurrence_index'] for t in tasks(sid)})==4
    passed('owner catch-up and private worker share closed-window discovery and avoid duplicate slots under both contention orders')

    for first in ['worker','delete']:
        pid,child=ident(),ident(); fixture(f"INSERT INTO public.projects(id,user_id,name) VALUES('{pid}','{A}','Closed project'); INSERT INTO public.projects(id,user_id,name,parent_project_id) VALUES('{child}','{A}','Child','{pid}')")
        sid,rid,tid=series(); fixture(f"UPDATE public.tasks SET project_id='{pid}' WHERE id='{tid}'; UPDATE public.recurring_series SET template_project_id='{pid}' WHERE id='{sid}'")
        job=lab.connect(); job.execute('SET ROLE recurrence_test_job'); job.execute('BEGIN')
        deleting=lab.connect(role='authenticated',owner=A); deleting.execute('BEGIN')
        if first=='worker':
            job.scalar('SELECT recurrence_private.run_reconciliation_batch(100,32)')
            with concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
                pending=pool.submit(deleting.execute,f"SELECT public.delete_project('{pid}')"); lab.blocked(deleting,job); job.execute('COMMIT'); pending.result(timeout=10)
            deleting.execute('COMMIT')
        else:
            deleting.execute(f"SELECT public.delete_project('{pid}')"); assert json.loads(job.scalar('SELECT recurrence_private.run_reconciliation_batch(100,32)'))['catch_up_required']; job.execute('COMMIT'); deleting.execute('COMMIT')
        job.close(); deleting.close(); drain()
        assert len(tasks(sid))==4 and all(t['project_id'] is None for t in tasks(sid)) and row('public.projects',child)['parent_project_id'] is None
    passed('project deletion before/after inactive backfill preserves Inbox/task identity, template defaults and child promotion')

    sid,rid,tid=series(); original=tasks(sid); series_before=row('public.recurring_series',sid)
    fixture("CREATE FUNCTION recurrence_private.fail_closed_cursor() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Injected closed cursor failure' USING ERRCODE='P0001'; END $$; CREATE TRIGGER fail_closed_cursor BEFORE INSERT OR UPDATE ON recurrence_private.generation_progress FOR EACH ROW EXECUTE FUNCTION recurrence_private.fail_closed_cursor()")
    error('SELECT public.catch_up_recurring_tasks()','P0001')
    assert tasks(sid)==original and row('public.recurring_series',sid)==series_before
    fixture('DROP TRIGGER fail_closed_cursor ON recurrence_private.generation_progress; DROP FUNCTION recurrence_private.fail_closed_cursor()'); drain()
    passed('unexpected failure during inactive cursor advancement rolls back inserted history and series/task changes atomically')

    # A missing civil date outside the window is not an obligation or quarantine.
    sid,rid,tid=series(policy='keep',anchor='2011-12-28',ending='2011-12-31',until='2011-12-29T00:00Z',zone='Pacific/Apia'); before=tasks(sid)
    drain(); assert tasks(sid)==before
    bad,bad_rule,bad_task=series('ended','keep',anchor='2011-12-28',ending='2011-12-31',until='2012-01-01T00:00Z',zone='Pacific/Apia')
    healthy,_,_=series(); b_healthy,_,_=series(owner=B); active,_,_=series('active','keep',ending='2000-01-04',until=None)
    original=tasks(bad); b_before=tasks(b_healthy); result=work()
    assert result['catch_up_required'] and result['blocked_series_count']==1 and tasks(bad)==original
    assert len(tasks(healthy))==4 and len(tasks(active))==4 and tasks(b_healthy)==b_before
    assert admin.scalar(f"SELECT count(*) FROM recurrence_private.generation_progress WHERE series_id='{bad}'")=='0'
    result=work(owner=worker); assert len(tasks(b_healthy))==4 and result['catch_up_required'] and result['blocked_series_count']==1
    for _ in range(3): assert work(owner=worker)['processed_slots']==0
    assert tasks(bad)==original
    passed('invalid Apia dates inside closed windows quarantine only that series; out-of-window dates are excluded and healthy active/inactive owners continue')

    ordinary=ident(); user.execute(f"INSERT INTO public.tasks(id,user_id,title) VALUES('{ordinary}','{A}','Ordinary')"); user.execute(f"UPDATE public.tasks SET is_done=true,status='done',planned_date='2040-01-01' WHERE id='{ordinary}'"); assert row('public.tasks',ordinary)['completed_at'] is not None; user.execute(f"DELETE FROM public.tasks WHERE id='{ordinary}'")
    b_before=tasks(b_healthy); fixture(f"DELETE FROM auth.users WHERE id='{A}'")
    for table in ['public.tasks','public.recurring_series','public.recurring_rule_versions','recurrence_private.action_receipts','recurrence_private.generation_progress','recurrence_private.reconciliation_turns']:
        assert admin.scalar(f"SELECT count(*) FROM {table} WHERE user_id='{A}'")=='0'
    assert tasks(b_healthy)==b_before
    fixture(f"REVOKE EXECUTE ON FUNCTION {OWNER} FROM authenticated; REVOKE recurrence_test_job FROM postgres")
    passed('one-off CRUD/completion and Auth cleanup remain intact, with another account historical backlog/history preserved')
    return dict(postgres=lab.version,checks=checks,prior=prior)


def main():
    parser=argparse.ArgumentParser(description=__doc__); parser.add_argument('--node',default='node'); parser.add_argument('--image',default='public.ecr.aws/supabase/postgres:17.11.0.004'); parser.add_argument('--report',type=pathlib.Path)
    args=parser.parse_args(); lab=f.s.p.r.o.c.s.SchemaLab(args.image)
    try:
        lab.start(); report=run(lab,args.node)
        if args.report: args.report.parent.mkdir(parents=True,exist_ok=True); args.report.write_text(json.dumps(report,indent=2)+'\n')
        print(f"PASS: {len(report['checks'])} closed-window groups plus complete Phase 2-6B1 regressions",flush=True)
    finally: lab.stop()

if __name__=='__main__': main()
