"""Prospective completion-rule editing; disposable local databases only."""
import argparse
import concurrent.futures
import importlib.util
import json
import pathlib
import sys
import uuid

sys.dont_write_bytecode=True
ROOT=pathlib.Path(__file__).resolve().parents[1]
spec=importlib.util.spec_from_file_location('fixed_resume',ROOT/'scripts/test-recurring-fixed-resume.py')
f=importlib.util.module_from_spec(spec); spec.loader.exec_module(f)
b=f.c.f.s.p.r.o.c
A,B=f.A,f.B
RPC='public.revise_completion_recurring_rule(uuid,uuid,bigint,jsonb)'
MIGRATION=ROOT/'supabase/migrations/20261203090000_add_completion_recurring_rule_revision.sql'


def run(lab,node):
    prior=f.run(lab,node)
    for connection in lab.connections:
        if connection is not lab.admin: connection.close()
    lifecycle_acl=lab.admin.scalar("SELECT jsonb_build_object('owner',proowner,'acl',proacl,'config',proconfig,'security_definer',prosecdef) FROM pg_proc WHERE oid='recurrence_private.apply_occurrence_outcome(text,uuid,uuid,bigint,bigint)'::regprocedure")
    installed=lab.raw('hierarchy',MIGRATION.read_text(encoding='utf-8'),check=False)
    assert installed.returncode==0,installed.stdout
    admin=lab.connect(); checks=[]
    assert admin.scalar("SELECT jsonb_build_object('owner',proowner,'acl',proacl,'config',proconfig,'security_definer',prosecdef) FROM pg_proc WHERE oid='recurrence_private.apply_occurrence_outcome(text,uuid,uuid,bigint,bigint)'::regprocedure")==lifecycle_acl
    def passed(name): checks.append(name); print('PASS: '+name,flush=True)
    def ident(): return str(uuid.uuid4())
    def literal(value): return b.literal(value)
    def fixture(sql):
        result=lab.docker('exec','-i',lab.container,'psql','-XqAt','-v','ON_ERROR_STOP=1','-U','fixture_admin','-d','hierarchy',input=sql,check=False)
        assert result.returncode==0,result.stdout
        return result.stdout.strip()
    fixture(f"INSERT INTO auth.users VALUES ('{A}') ON CONFLICT DO NOTHING")
    user=lab.connect(role='authenticated',owner=A); other=lab.connect(role='authenticated',owner=B)
    anon=lab.connect(role='anon'); anon.execute("SET request.jwt.claim.sub=''")
    def error(sql,state='42501',connection=user): return b.s.h.expect_error(connection,sql,state)
    def row(table,key): return json.loads(admin.scalar(f"SELECT to_jsonb(t) FROM {table} t WHERE id='{key}'"))
    def series(sid): return row('public.recurring_series',sid)
    def task(tid): return row('public.tasks',tid)
    def tasks(sid): return json.loads(admin.scalar(f"SELECT jsonb_agg(to_jsonb(t) ORDER BY id) FROM public.tasks t WHERE recurring_series_id='{sid}'"))
    def rules(sid): return json.loads(admin.scalar(f"SELECT jsonb_agg(to_jsonb(r) ORDER BY version_no) FROM public.recurring_rule_versions r WHERE series_id='{sid}'"))
    def definition(**changes):
        rule=dict(mode='after_completion',frequency='month',interval=1,anchor_date='2040-01-31',timezone='UTC',date_field='planned_date',unfinished_policy=None); rule.update(changes); return rule
    def converted(rule=None,owner=A):
        tid=ident(); connection=user if owner==A else other
        connection.execute(f"INSERT INTO public.tasks(id,user_id,title,description,planned_date,due_date,project_position) VALUES('{tid}','{owner}','Edit fixture','**Preserved**','2040-01-31','2040-02-09',123)")
        stamp=task(tid)['updated_at']
        data=json.loads(connection.scalar(f"SELECT public.convert_task_to_recurring('{tid}','{ident()}','{stamp}',{literal(json.dumps(rule or definition()))}::jsonb)"))
        return data['series_id'],tid
    def command(sid,rule=None,request=None,revision=None):
        return f"SELECT public.revise_completion_recurring_rule('{sid}','{request or ident()}',{series(sid)['generation_revision'] if revision is None else revision},{literal(json.dumps(rule or definition(interval=2)))}::jsonb)"
    def edit(sid,**kwargs): return json.loads(user.scalar(command(sid,**kwargs)))
    def outcome(op,tid):
        current=task(tid); sid=current['recurring_series_id']
        return f"SELECT public.{op}_recurring_occurrence('{tid}','{ident()}',{current['recurrence_revision']},{series(sid)['generation_revision']})"
    def act(op,tid): return json.loads(user.scalar(outcome(op,tid)))
    def child(tid):
        value=admin.scalar(f"SELECT coalesce(min(id::text),'none') FROM public.tasks WHERE generated_from_task_id='{tid}'")
        return None if value=='none' else value
    def state(op,sid): return f"SELECT public.{op}_recurring_series('{sid}','{ident()}',{series(sid)['generation_revision']})"
    def reschedule(tid):
        t=task(tid); return f"SELECT public.reschedule_recurring_occurrence('{tid}','{ident()}',{t['recurrence_revision']},{series(t['recurring_series_id'])['generation_revision']},'planned_date','2040-03-03',false)"

    for role in ['anon','authenticated','service_role']:
        assert admin.scalar(f"SELECT NOT has_function_privilege('{role}','{RPC}','EXECUTE') AND NOT pg_has_role('{role}','recurrence_rule_editor','SET') AND NOT pg_has_role('{role}','recurrence_rule_editor','USAGE')")=='t'
    assert admin.scalar("SELECT NOT has_table_privilege('recurrence_rule_editor','public.tasks','UPDATE') AND NOT has_column_privilege('recurrence_rule_editor','public.tasks','title','SELECT') AND NOT has_column_privilege('recurrence_rule_editor','public.recurring_rule_versions','frequency','UPDATE') AND NOT pg_has_role('postgres','recurrence_rule_editor','SET')")=='t'
    assert admin.scalar(f"SELECT prosecdef AND proowner='recurrence_rule_editor'::regrole AND proconfig @> ARRAY['search_path=\"\"','row_security=on'] FROM pg_proc WHERE oid='{RPC}'::regprocedure")=='t'
    fixture(f"GRANT EXECUTE ON FUNCTION {RPC},{f.c.OWNER} TO authenticated; GRANT recurrence_test_job TO postgres WITH SET TRUE,INHERIT FALSE")
    passed('non-superuser install retains closed client/private defaults and editor ownership; only bounded head metadata SELECT added, never task DML/content')

    sid,tid=converted(); before=tasks(sid); original=rules(sid); request=ident(); rev=series(sid)['generation_revision']; sql=command(sid,request=request,revision=rev)
    result=json.loads(user.scalar(sql)); assert result['rule_version_no']==2 and result['current_series_revision']==rev+1
    assert tasks(sid)==before and series(sid)['advancing_task_id']==tid
    old=rules(sid)[0]; fresh=rules(sid)[1]
    assert old['generation_until']==fresh['generation_from']==result['cutover_at']
    assert {k:v for k,v in old.items() if k!='generation_until'}=={k:v for k,v in original[0].items() if k!='generation_until'}
    assert json.loads(user.scalar(sql))['rule_id']==result['rule_id']
    error(command(sid,revision=rev),'PT409'); error(command(sid,request=request,revision=rev,rule=definition(interval=3)),'22023')
    later=edit(sid,rule=definition(frequency='week',interval=2)); retry=json.loads(user.scalar(sql))
    assert retry['rule_id']==result['rule_id'] and retry['current_rule_id']==later['rule_id'] and tasks(sid)==before
    act('skip',tid); assert task(child(tid))['recurrence_rule_id']==later['rule_id'] and task(child(tid))['original_scheduled_date']=='2040-02-14'
    passed('monthly to two-month editing is task-free and gap-free; multiple versions preserve head/history and canonical original-effect/current-metadata receipts')

    for freq,step,expected in [('day',3,'2040-02-03'),('week',2,'2040-02-14'),('month',2,'2040-03-31'),('year',2,'2042-01-31')]:
        sid,tid=converted(); original=task(tid); revised=edit(sid,rule=definition(frequency=freq,interval=step,date_field='due_date',timezone='America/New_York'))
        assert task(tid)==original
        act('skip',tid); nxt=task(child(tid)); assert nxt['original_scheduled_date']==expected and nxt['due_date']==expected and nxt['planned_date'] is None
        assert nxt['recurrence_rule_id']==revised['rule_id'] and nxt['recurrence_calendar_anchor_date']=='2040-01-31' and task(tid)['recurrence_rule_id']==original['recurrence_rule_id']
    passed('daily/weekly/monthly/yearly edits advance Skip from unchanged nominal head, with new timezone/date field, provenance, lineage and retained anchors')

    sid,tid=converted(); revised=edit(sid,rule=definition(frequency='month',interval=2,timezone='Pacific/Kiritimati'))
    act('complete',tid); done=task(tid); nxt=task(child(tid))
    expected=admin.scalar(f"SELECT recurrence_private.completion_successor_date(r,('{done['completed_at']}'::timestamptz AT TIME ZONE r.timezone)::date,('{done['completed_at']}'::timestamptz AT TIME ZONE r.timezone)::date)::text FROM public.recurring_rule_versions r WHERE id='{revised['rule_id']}'")
    assert nxt['original_scheduled_date']==expected and nxt['recurrence_calendar_anchor_date']==admin.scalar(f"SELECT ('{done['completed_at']}'::timestamptz AT TIME ZONE 'Pacific/Kiritimati')::date::text")
    frozen=tasks(sid); act('restore',tid); act('complete',tid); assert child(tid)==nxt['id'] and len(tasks(sid))==2
    assert task(nxt['id'])==next(t for t in frozen if t['id']==nxt['id'])
    passed('Complete uses persisted actual timestamp in edited timezone; restoring/re-completing old advanced history cannot duplicate or rewrite its successor')

    sid,tid=converted(); act('skip',tid); feb=child(tid); assert task(feb)['original_scheduled_date']=='2040-02-29'
    snapshot=tasks(sid); edit(sid,rule=definition(interval=2)); assert tasks(sid)==snapshot
    act('skip',feb); assert task(child(feb))['original_scheduled_date']=='2040-04-30'; april=child(feb)
    act('skip',april); assert task(child(april))['original_scheduled_date']=='2040-06-30'
    sid,tid=converted(definition(frequency='year',anchor_date='2040-02-29')); act('skip',tid); head=child(tid)
    edit(sid,rule=definition(frequency='year',interval=3,anchor_date='2040-02-29')); act('skip',head); assert task(child(head))['original_scheduled_date']=='2044-02-29'
    sid,tid=converted(definition(frequency='day')); act('skip',tid); head=child(tid); before=task(head)
    error(command(sid,rule=definition(frequency='month')),'22023')
    edit(sid,rule=definition(frequency='month',anchor_date='2040-02-01'))
    assert task(head)==before; act('skip',head); assert task(child(head))['original_scheduled_date']=='2040-03-01'
    passed('edits preserve historical Skip chains and retained month-end/leap anchors across clamp and recovery')

    for operation in ['complete','skip']:
        sid,tid=converted(); edit(sid,rule=definition(anchor_date='2000-01-31',end_date='2000-02-01'))
        act(operation,tid); assert not child(tid) and series(sid)['advancing_task_id'] is None
        error(command(sid),'55000'); act('restore',tid) if operation=='complete' else None
        if operation=='complete': act('complete',tid); assert not child(tid)
    sid,tid=converted(); user.execute(state('pause',sid)); act('complete',tid)
    fixture(f"SET ROLE postgres; UPDATE public.recurring_series SET state='active' WHERE id='{sid}'")
    error(command(sid),'55000')
    sid,tid=converted(); act('complete',tid); current_head=child(tid); act('restore',tid)
    fixture(f"SET ROLE postgres; UPDATE public.recurring_series SET advancing_task_id='{tid}' WHERE id='{sid}'")
    history=tasks(sid); old=rules(sid); error(command(sid),'55000'); assert tasks(sid)==history and rules(sid)==old
    sid,tid=converted(); fixture(f"SET ROLE postgres; UPDATE public.recurring_series SET advancing_task_id=NULL WHERE id='{sid}'")
    error(command(sid),'55000')
    for state_name in ['pause','end']:
        sid,tid=converted(); user.execute(state(state_name,sid)); error(command(sid),'23514')
    sid,tid=converted(dict(mode='fixed',frequency='month',interval=1,anchor_date='2040-01-31',timezone='UTC',date_field='planned_date',unfinished_policy='keep')); error(command(sid),'23514')
    passed('end exhaustion and inactive handled advancement never restart through editing; no-head, Paused, Ended and fixed series are rejected')

    sid,tid=converted(); before=tasks(sid)
    for rule in [definition(mode='fixed'),definition(weekdays=[1]),definition(interval=0),definition(unfinished_policy='keep'),definition(owner_id=B),definition(anchor_date='2040-02-01'),definition(anchor_date='2040-01-30')]:
        error(command(sid,rule=rule),'22023')
    error(command(sid),'42501',other)
    fixture(f'GRANT EXECUTE ON FUNCTION {RPC} TO anon'); error(command(sid),'42501',anon); fixture(f'REVOKE EXECUTE ON FUNCTION {RPC} FROM anon')
    error(f"UPDATE public.recurring_rule_versions SET interval=2 WHERE series_id='{sid}'")
    assert tasks(sid)==before and len(rules(sid))==1
    fixture(f"INSERT INTO recurrence_private.reconciliation_turns(series_id,user_id,last_attempt,boundary_blocked_at) VALUES('{sid}','{A}',clock_timestamp(),clock_timestamp())")
    marker=admin.scalar(f"SELECT to_jsonb(t) FROM recurrence_private.reconciliation_turns t WHERE series_id='{sid}'")
    error(command(sid),'55000'); assert admin.scalar(f"SELECT to_jsonb(t) FROM recurrence_private.reconciliation_turns t WHERE series_id='{sid}'")==marker
    passed('incompatible anchors, weekdays/mode/owner forgery and invalid definitions fail; quarantine, owner isolation and direct-write denial remain intact')

    ordinary=ident(); user.execute(f"INSERT INTO public.tasks(id,user_id,title) VALUES('{ordinary}','{A}','One-off regression')")
    user.execute(f"UPDATE public.tasks SET planned_date='2040-02-02',due_date='2040-02-03',project_position=2048,is_done=true,status='done' WHERE id='{ordinary}'")
    assert task(ordinary)['completed_at'] is not None
    user.execute(f"UPDATE public.tasks SET is_done=false,status='todo' WHERE id='{ordinary}'"); assert task(ordinary)['completed_at'] is None
    user.execute(f"DELETE FROM public.tasks WHERE id='{ordinary}'")
    sid,tid=converted(dict(mode='fixed',frequency='month',interval=1,anchor_date='2040-01-31',timezone='UTC',date_field='planned_date',unfinished_policy='keep'))
    act('complete',tid); act('restore',tid); user.execute(reschedule(tid)); act('skip',tid)
    assert len(tasks(sid))==1 and not child(tid) and task(tid)['planned_date']=='2040-03-03'
    passed('post-install one-off creation/content/dates/order/completion/restore/delete and fixed Complete/Restore/reschedule/Skip behavior remain unchanged')

    # Series-first locking means the loser must refresh its expected revision.
    # Occurrence-only rescheduling does not increment the coordination revision.
    for isolation in ['READ COMMITTED','REPEATABLE READ','SERIALIZABLE']:
        for operation in ['edit','complete','skip','pause','end','restore','reschedule']:
            for first in ['edit','other']:
                sid,tid=converted()
                historic=None
                if operation=='restore':
                    act('complete',tid); historic=tid; tid=child(tid)
                proposal=definition(frequency='day',interval=5)
                if historic:
                    proposal['anchor_date']=task(tid)['recurrence_calendar_anchor_date']
                editing=command(sid,rule=proposal)
                competing=command(sid,rule=proposal) if operation=='edit' else state(operation,sid) if operation in ['pause','end'] else reschedule(tid) if operation=='reschedule' else outcome(operation,historic or tid)
                one=lab.connect(role='authenticated',owner=A); two=lab.connect(role='authenticated',owner=A)
                one.execute(f'BEGIN ISOLATION LEVEL {isolation}'); two.execute(f'BEGIN ISOLATION LEVEL {isolation}')
                first_sql,second_sql=(editing,competing) if first=='edit' else (competing,editing)
                one.execute(first_sql)
                success=False
                with concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
                    pending=pool.submit(two.execute,second_sql); lab.blocked(two,one); one.execute('COMMIT')
                    try: pending.result(timeout=10); success=True
                    except b.s.h.SqlError as failure: assert failure.state in ('PT409','40001')
                    else: assert first=='other' and operation=='reschedule'
                two.execute('COMMIT' if success else 'ROLLBACK'); one.close(); two.close()
                current=series(sid)
                if operation in ['complete','skip']:
                    if first=='edit':
                        act(operation,tid); successor=task(child(tid)); assert successor['recurrence_rule_id']==current['current_rule_id']
                        assert task(tid)['recurrence_rule_id']!=successor['recurrence_rule_id']
                    else:
                        successor=task(child(tid)); assert successor['recurrence_rule_id']==task(tid)['recurrence_rule_id']
                        fresh=definition(anchor_date=successor['recurrence_calendar_anchor_date'],frequency='day',interval=5)
                        edit(sid,rule=fresh); assert task(successor['id'])==successor
                assert len(rules(sid))<=2
    passed('edit against edit/Complete/Skip/Pause/End/Restore/Reschedule in both observed lock orders at three isolation levels honors the committed rule/head winner')

    for first in ['edit','worker']:
        sid,tid=converted(); snapshot=task(tid)
        owner=lab.connect(role='authenticated',owner=A); worker=lab.connect(); worker.execute('SET ROLE recurrence_test_job')
        owner.execute('BEGIN'); worker.execute('BEGIN')
        if first=='edit':
            owner.execute(command(sid)); worker.execute('SELECT recurrence_private.run_reconciliation_batch(100,32)'); worker.execute('COMMIT'); owner.execute('COMMIT')
        else:
            # A healthy completion head has no automatic generation work.
            # Worker and edit transactions may overlap without a row-lock wait;
            # the engine must leave this head and the new version untouched.
            worker.execute('SELECT recurrence_private.run_reconciliation_batch(100,32)')
            worker.execute('COMMIT'); owner.execute(command(sid)); owner.execute('COMMIT')
        assert task(tid)==snapshot; owner.close(); worker.close()
    sid,tid=converted(); request=ident(); sql=command(sid,request=request)
    one=lab.connect(role='authenticated',owner=A); two=lab.connect(role='authenticated',owner=A); one.execute('BEGIN'); result=json.loads(one.scalar(sql))
    with concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
        pending=pool.submit(two.scalar,sql); lab.blocked(two,one); one.execute('COMMIT'); assert json.loads(pending.result(timeout=10))['rule_id']==result['rule_id']
    one.close(); two.close(); assert len(rules(sid))==2
    passed('worker never advances a completion head; concurrent identical editing requests share exactly one rule version/receipt')

    for stage in ['rule','receipt']:
        sid,tid=converted(); before=series(sid); old=rules(sid); snapshot=tasks(sid); sql=command(sid)
        table='public.recurring_rule_versions' if stage=='rule' else 'recurrence_private.action_receipts'
        fixture(f"CREATE FUNCTION recurrence_private.fail_completion_edit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Injected edit failure' USING ERRCODE='P0001'; END $$; CREATE TRIGGER fail_completion_edit BEFORE INSERT ON {table} FOR EACH ROW EXECUTE FUNCTION recurrence_private.fail_completion_edit()")
        error(sql,'P0001'); assert series(sid)==before and rules(sid)==old and tasks(sid)==snapshot
        fixture(f'DROP TRIGGER fail_completion_edit ON {table}; DROP FUNCTION recurrence_private.fail_completion_edit()'); user.execute(sql)
    passed('unexpected rule/receipt failures roll back closure, insertion, current pointer, revision and receipt; retry applies once')

    for first in ['edit','delete']:
        sid,tid=converted(); pid,child_id=ident(),ident()
        fixture(f"SET ROLE postgres; INSERT INTO public.projects(id,user_id,name) VALUES('{pid}','{A}','Edit project'); INSERT INTO public.projects(id,user_id,name,parent_project_id) VALUES('{child_id}','{A}','Child','{pid}'); UPDATE public.tasks SET project_id='{pid}' WHERE id='{tid}'; UPDATE public.recurring_series SET template_project_id='{pid}' WHERE id='{sid}'")
        one=lab.connect(role='authenticated',owner=A); two=lab.connect(role='authenticated',owner=A); one.execute('BEGIN'); two.execute('BEGIN')
        editing=command(sid); deleting=f"SELECT public.delete_project('{pid}')"
        one.execute(editing if first=='edit' else deleting)
        with concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
            pending=pool.submit(two.execute,deleting if first=='edit' else editing); lab.blocked(two,one); one.execute('COMMIT'); pending.result(timeout=10)
        two.execute('COMMIT'); one.close(); two.close(); act('skip',tid)
        assert task(tid)['project_id'] is None and task(child(tid))['project_id'] is None and row('public.projects',child_id)['parent_project_id'] is None
    passed('project deletion/editing serialize in both orders, preserving tasks, child promotion and successor Inbox/template semantics')

    # Account deletion may contend at the Auth FK or the series row. Either
    # ordering must leave the complete owned graph removed, never resurrected.
    for first in ['edit','cleanup']:
        fixture(f"INSERT INTO auth.users VALUES ('{A}') ON CONFLICT DO NOTHING")
        sid,tid=converted(); one=lab.connect(role='authenticated',owner=A); two=lab.connect(); one.execute('BEGIN'); two.execute('BEGIN')
        editing=command(sid); deleting=f"DELETE FROM auth.users WHERE id='{A}'"
        a,d,sql1,sql2=(one,two,editing,deleting) if first=='edit' else (two,one,deleting,editing)
        a.execute(sql1)
        with concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
            pending=pool.submit(d.execute,sql2); lab.blocked(d,a); a.execute('COMMIT')
            try: pending.result(timeout=10)
            except b.s.h.SqlError as failure: assert first=='cleanup' and failure.state=='42501'; d.execute('ROLLBACK')
            else: assert first=='edit'; d.execute('COMMIT')
        one.close(); two.close()
        for table in ['public.tasks','public.recurring_series','public.recurring_rule_versions','recurrence_private.action_receipts']:
            assert admin.scalar(f"SELECT count(*) FROM {table} WHERE user_id='{A}'")=='0'
    assert admin.scalar(f"SELECT count(*) FROM auth.users WHERE id='{B}'")=='1'
    fixture(f"REVOKE EXECUTE ON FUNCTION {RPC},{f.c.OWNER} FROM authenticated; REVOKE recurrence_test_job FROM postgres")
    passed('Auth cleanup in both observed lock orders removes edited rules/receipts/tasks and preserves another account')
    return dict(postgres=lab.version,checks=checks,prior=prior)


def main():
    parser=argparse.ArgumentParser(description=__doc__); parser.add_argument('--node',default='node'); parser.add_argument('--image',default='public.ecr.aws/supabase/postgres:17.11.0.004'); parser.add_argument('--report',type=pathlib.Path)
    args=parser.parse_args(); lab=b.s.SchemaLab(args.image)
    try:
        lab.start(); report=run(lab,args.node)
        if args.report: args.report.parent.mkdir(parents=True,exist_ok=True); args.report.write_text(json.dumps(report,indent=2)+'\n',encoding='utf-8')
        print(f"PASS: {len(report['checks'])} completion editing groups plus Phase 2-6B2 regressions",flush=True)
    finally: lab.stop()

if __name__=='__main__': main()
