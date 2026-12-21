"""Fixed Resume acceptance in fresh disposable PostgreSQL; no hosted access."""
import argparse
import concurrent.futures
import importlib.util
import json
import pathlib
import sys
import uuid

sys.dont_write_bytecode=True
ROOT=pathlib.Path(__file__).resolve().parents[1]
spec=importlib.util.spec_from_file_location('closed_window_tests',ROOT/'scripts/test-recurring-closed-windows.py')
c=importlib.util.module_from_spec(spec); spec.loader.exec_module(c)
A,B=c.A,c.B
RPC='public.resume_recurring_series(uuid,uuid,bigint,date,jsonb)'
MIGRATION=ROOT/'supabase/migrations/20261203080000_add_fixed_recurring_series_resume.sql'


def run(lab,node):
    prior=c.run(lab,node)
    for connection in lab.connections:
        if connection is not lab.admin: connection.close()
    admin=lab.connect(); result=lab.raw('hierarchy',MIGRATION.read_text(encoding='utf-8'),check=False)
    assert result.returncode==0,result.stdout
    checks=[]
    def passed(name): checks.append(name); print('PASS: '+name,flush=True)
    def ident(): return str(uuid.uuid4())
    def literal(value): return c.f.s.p.r.o.c.literal(value)
    def fixture(sql):
        if sql.lstrip().startswith(('INSERT','UPDATE','DELETE','BEGIN;')): sql='SET ROLE postgres; '+sql
        result=lab.docker('exec','-i',lab.container,'psql','-XqAt','-v','ON_ERROR_STOP=1','-U','fixture_admin','-d','hierarchy',input=sql,check=False)
        assert result.returncode==0,result.stdout
        return result.stdout.strip()
    fixture(f"INSERT INTO auth.users VALUES ('{A}') ON CONFLICT DO NOTHING")
    user=lab.connect(role='authenticated',owner=A); other=lab.connect(role='authenticated',owner=B)
    anon=lab.connect(role='anon'); anon.execute("SET request.jwt.claim.sub=''")
    def error(sql,state='42501',connection=user): return c.f.s.p.r.o.c.s.h.expect_error(connection,sql,state)
    def row(table,key): return json.loads(admin.scalar(f"SELECT to_jsonb(t) FROM {table} t WHERE id='{key}'"))
    def tasks(sid): return json.loads(admin.scalar(f"SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY recurrence_index,id),'[]') FROM public.tasks t WHERE recurring_series_id='{sid}'"))
    def rules(sid): return json.loads(admin.scalar(f"SELECT jsonb_agg(to_jsonb(r) ORDER BY version_no) FROM public.recurring_rule_versions r WHERE series_id='{sid}'"))
    def progress(sid): return admin.scalar(f"SELECT coalesce(jsonb_agg(to_jsonb(p) ORDER BY rule_id),'[]') FROM recurrence_private.generation_progress p WHERE series_id='{sid}'")
    def rev(sid): return row('public.recurring_series',sid)['generation_revision']
    def definition(**changes):
        rule=dict(mode='fixed',frequency='day',interval=1,date_field='planned_date',timezone='UTC',unfinished_policy='keep'); rule.update(changes); return rule
    def command(sid,first='2040-01-05',rule=None,request=None,version=None):
        date='NULL' if first is None else literal(first)+'::date'
        return f"SELECT public.resume_recurring_series('{sid}','{request or ident()}',{rev(sid) if version is None else version},{date},{literal(json.dumps(definition() if rule is None else rule))}::jsonb)"
    def resume(sid,**kwargs): return json.loads(user.scalar(command(sid,**kwargs)))
    def series(state='paused',policy='keep',anchor='2000-01-01',ending='2000-01-10',until='2000-01-05T00:00Z',zone='UTC',owner=A,frequency='day',step=1,days=None):
        weekdays='NULL' if days is None else 'ARRAY['+','.join(map(str,days))+']::smallint[]'
        sid,rid,tid=ident(),ident(),ident(); closure='NULL' if until is None else literal(until)+'::timestamptz'
        fixture(f"""BEGIN;
            INSERT INTO public.recurring_series(id,user_id,state,mode,template_title,current_rule_id,generation_revision,last_generated_rule_id,last_generated_index)
                VALUES('{sid}','{owner}','{state}','fixed','Resume fixture','{rid}',1,'{rid}',0);
            INSERT INTO public.recurring_rule_versions(id,user_id,series_id,version_no,mode,frequency,interval,weekdays,anchor_date,end_date,date_field,timezone,unfinished_policy,generation_from,generation_until)
                VALUES('{rid}','{owner}','{sid}',1,'fixed','{frequency}',{step},{weekdays},'{anchor}','{ending}','planned_date','{zone}','{policy}','{anchor}T00:00Z',{closure});
            INSERT INTO public.tasks(id,user_id,title,description,recurring_series_id,recurrence_rule_id,recurrence_index,original_scheduled_date,original_available_at,
                original_expires_on,original_expires_at,recurrence_policy,keep_outstanding_override,recurrence_outcome,recurrence_revision,recurrence_calendar_anchor_date,planned_date,due_date)
                SELECT '{tid}','{owner}','Preserve this task','**Content**','{sid}','{rid}',0,'{anchor}',recurrence_private.resolve_boundary('{anchor}','{zone}'),
                    CASE WHEN '{policy}'='replace' THEN n.scheduled_date END,CASE WHEN '{policy}'='replace' THEN n.available_at END,
                    '{policy}',false,'pending',1,'{anchor}','{anchor}','2040-02-09' FROM (SELECT 1) d LEFT JOIN LATERAL
                    recurrence_private.next_conversion_slot((SELECT r FROM public.recurring_rule_versions r WHERE r.id='{rid}'),'{anchor}T00:00Z') n ON true; COMMIT;""")
        return sid,rid,tid
    def state(op,sid): return f"SELECT public.{op}_recurring_series('{sid}','{ident()}',{rev(sid)})"
    def action(op,tid):
        task=row('public.tasks',tid); revision=rev(task['recurring_series_id'])
        if op=='reschedule': return f"SELECT public.reschedule_recurring_occurrence('{tid}','{ident()}',{task['recurrence_revision']},{revision},'planned_date','2040-01-01',false)"
        return f"SELECT public.{op}_recurring_occurrence('{tid}','{ident()}',{task['recurrence_revision']},{revision})"
    def edit(sid): return f"SELECT public.revise_recurring_rule('{sid}','{ident()}',{rev(sid)},'2040-02-05',{literal(json.dumps(definition()))}::jsonb)"

    for role in ['anon','authenticated','service_role']:
        for function in [RPC,'recurrence_private.resume_fixed_series(uuid,uuid,bigint,date,jsonb)']:
            assert admin.scalar(f"SELECT NOT has_function_privilege('{role}','{function}','EXECUTE')")=='t'
        assert admin.scalar(f"SELECT NOT pg_has_role('{role}','recurrence_rule_editor','SET') AND NOT pg_has_role('{role}','recurrence_rule_editor','USAGE')")=='t'
    assert admin.scalar(f"SELECT prosecdef AND proowner='recurrence_rule_editor'::regrole AND proconfig @> ARRAY['search_path=\"\"','row_security=on'] FROM pg_proc WHERE oid='{RPC}'::regprocedure")=='t'
    assert admin.scalar("SELECT has_column_privilege('recurrence_rule_editor','public.recurring_series','state','UPDATE') AND NOT has_column_privilege('recurrence_rule_editor','public.tasks','is_done','UPDATE') AND NOT has_column_privilege('recurrence_rule_editor','public.recurring_rule_versions','frequency','UPDATE') AND NOT has_table_privilege('recurrence_rule_editor','recurrence_private.generation_progress','UPDATE') AND NOT has_table_privilege('recurrence_rule_editor','recurrence_private.reconciliation_turns','UPDATE') AND NOT pg_has_role('postgres','recurrence_rule_editor','SET')")=='t'
    fixture(f"GRANT EXECUTE ON FUNCTION {RPC},{c.OWNER},{','.join(c.f.s.SIGNATURES)} TO authenticated; GRANT recurrence_test_job TO postgres WITH SET TRUE,INHERIT FALSE")
    worker=lab.connect(); worker.execute('SET ROLE recurrence_test_job'); worker.execute("SET request.jwt.claim.sub=''")
    def work(limit=100):
        result=json.loads(worker.scalar(f'SELECT recurrence_private.run_reconciliation_batch({limit},32)')); assert result['processed_slots']+result['blocked_attempt_units']<=limit; return result
    def drain():
        for _ in range(20):
            result=work()
            if not result['catch_up_required']: return
        raise AssertionError('Finite fixture did not drain')
    passed('non-superuser install reuses restricted editor with only added state-column authority; public/private RPCs and API memberships remain closed')

    sid,rid,tid=series(); before=tasks(sid); old=rules(sid); old_progress=progress(sid); request=ident(); sql=command(sid,request=request)
    resumed=json.loads(user.scalar(sql)); new=row('public.recurring_rule_versions',resumed['rule_id'])
    assert resumed['current_state']=='active' and resumed['rule_version_no']==2 and resumed['current_series_revision']==2 and resumed['series_id']==sid
    assert new['generation_from']=='2040-01-05T00:00:00+00:00' and new['generation_until'] is None
    assert tasks(sid)==before and rules(sid)[:-1]==old and progress(sid)==old_progress
    assert json.loads(user.scalar(sql))['rule_id']==new['id']
    user.execute(state('pause',sid)); first_window=row('public.recurring_rule_versions',new['id'])
    again=resume(sid); assert again['rule_version_no']==3 and row('public.recurring_rule_versions',new['id'])==first_window
    replay=json.loads(user.scalar(sql)); assert replay['rule_id']==new['id'] and replay['current_rule_id']==again['rule_id']
    user.execute(state('end',sid)); replay=json.loads(user.scalar(sql)); assert replay['current_state']=='ended' and replay['applied_revision']==2
    assert row('public.recurring_rule_versions',rid)==old[0] and tasks(sid)==before
    passed('unchanged daily cadence creates a new active window; replay after Pause/Resume/End returns original effect and fresh state without reopening old rules')

    cases=[('2040-01-05',definition(frequency='week',interval=2,weekdays=[6,4],date_field='due_date',timezone='America/New_York',unfinished_policy='replace'),0,'2040-01-07'),
        ('2040-02-29',definition(frequency='month',anchor_date='2040-01-31'),1,'2040-03-31'),
        ('2041-02-28',definition(frequency='year',anchor_date='2040-02-29'),1,'2042-02-28')]
    for first,rule,index,next_date in cases:
        sid,rid,tid=series(); result=resume(sid,first=first,rule=rule); fresh=result['rule_id']
        assert admin.scalar(f"SELECT recurrence_private.first_required_index(r) FROM public.recurring_rule_versions r WHERE id='{fresh}'")==str(index)
        assert admin.scalar(f"SELECT recurrence_private.fixed_slot_date(anchor_date,frequency,interval,weekdays,{index+1},end_date)::text FROM public.recurring_rule_versions WHERE id='{fresh}'")==next_date
        assert len(tasks(sid))==1
    sid,rid,tid=series(frequency='week',ending='2000-02-10',until='2000-02-01T00:00Z')
    resumed=resume(sid,first='2040-01-07',rule=definition(frequency='week',anchor_date='2000-01-01',weekdays=[6]))
    assert row('public.recurring_rule_versions',resumed['rule_id'])['frequency']=='week'
    assert admin.scalar(f"SELECT recurrence_private.first_required_index(r)>2000 FROM public.recurring_rule_versions r WHERE id='{resumed['rule_id']}'")=='t'
    passed('weekly every-N/selected weekdays, changed timezone/policy/date field and retained month/year anchors reuse accepted evaluation without creating tasks')
    drain()

    sid,rid,tid=series(); expected=rev(sid); request=ident(); resume(sid,request=request)
    error(command(sid),'23514'); error(command(sid,version=expected),'PT409'); error(command(sid,first='2040-01-06',request=request,version=expected),'22023')
    for status in ['active','ended']:
        target,_,_=series(state=status); error(command(target),'23514')
        if status=='ended': error(f"UPDATE public.recurring_series SET state='active' WHERE id='{target}'",'23514',admin)
    target,rid,_=series(); original=rules(target)
    for first,rule,code in [('2000-01-01',definition(),'22023'),('2011-12-30',definition(timezone='Pacific/Apia'),'23514'),('2040-01-05',definition(end_date='2040-01-04'),'22023'),('2040-01-05',definition(mode='after_completion'),'22023'),('2040-01-05',definition(owner_id=B),'22023'),('infinity',definition(),'22023'),(None,definition(),'22023')]:
        error(command(target,first=first,rule=rule),code)
    error(command(target),'42501',other); fixture(f'GRANT EXECUTE ON FUNCTION {RPC} TO anon'); error(command(target),'42501',anon); fixture(f'REVOKE EXECUTE ON FUNCTION {RPC} FROM anon')
    error(f"UPDATE public.recurring_series SET state='active' WHERE id='{target}'")
    assert rules(target)==original
    inconsistent,_,_=series(until=None); error(command(inconsistent),'55000'); user.execute(state('end',inconsistent))
    inconsistent,_,_=series(until='2050-01-01T00:00Z'); error(command(inconsistent),'55000')
    # This inconsistent synthetic row is not a legitimate closed history; keep
    # it outside subsequent worker fixtures instead of pretending to repair it.
    user.execute(state('end',inconsistent))
    passed('Active/Ended, invalid dates/definitions/forged owners, anonymous/cross-owner/direct writes and inconsistent unclosed histories fail without partial Resume')
    # Discard only this synthetic account's malformed-history test cohort
    # before the independent worker scenarios; End does not repair its windows.
    fixture(f"DELETE FROM auth.users WHERE id='{A}'")
    fixture(f"INSERT INTO auth.users VALUES ('{A}')")

    tid=ident(); user.execute(f"INSERT INTO public.tasks(id,user_id,title) VALUES('{tid}','{A}','Completion-only rejection')")
    stamp=admin.scalar(f"SELECT updated_at::text FROM public.tasks WHERE id='{tid}'")
    completion=dict(mode='after_completion',frequency='month',interval=1,anchor_date='2040-01-31',date_field='planned_date',timezone='UTC',unfinished_policy=None)
    data=json.loads(user.scalar(f"SELECT public.convert_task_to_recurring('{tid}','{ident()}','{stamp}',{literal(json.dumps(completion))}::jsonb)")); user.execute(state('pause',data['series_id'])); error(command(data['series_id']),'23514')
    future_task=ident(); user.execute(f"INSERT INTO public.tasks(id,user_id,title) VALUES('{future_task}','{A}','Unopened fixed window')")
    stamp=admin.scalar(f"SELECT updated_at::text FROM public.tasks WHERE id='{future_task}'")
    initial=definition(anchor_date='2050-01-01')
    data=json.loads(user.scalar(f"SELECT public.convert_task_to_recurring('{future_task}','{ident()}','{stamp}',{literal(json.dumps(initial))}::jsonb)"))
    future_sid=data['series_id']
    proposal=definition()
    user.execute(f"SELECT public.revise_recurring_rule('{future_sid}','{ident()}',{rev(future_sid)},'2050-01-05',{literal(json.dumps(proposal))}::jsonb)")
    user.execute(state('pause',future_sid)); closed=rules(future_sid); resume(future_sid)
    assert rules(future_sid)[:-1]==closed and len(tasks(future_sid))==1
    assert row('public.recurring_series',future_sid)['next_work_at']=='2040-01-05T00:00:00+00:00'
    passed('completion-based Resume stays unsupported; Paused not-yet-open fixed windows remain empty and immutable across Resume')

    sid,rid,tid=series(ending='2001-01-01',until='2001-01-02T00:00Z'); old=rules(sid); snapshot=tasks(sid); old_progress=progress(sid)
    result=resume(sid); assert rules(sid)[:-1]==old and tasks(sid)==snapshot and progress(sid)==old_progress
    first=work(100); assert 0<first['processed_slots']<=100 and first['catch_up_required'],first
    drain(); items=tasks(sid); assert len(items)==367 and all(t['recurrence_rule_id']==rid for t in items)
    assert not any('2001-01-01'<t['original_scheduled_date']<'2040-01-05' for t in items)
    assert all(t['recurrence_outcome']=='pending' for t in items)
    assert admin.scalar(f"SELECT count(*) FROM recurrence_private.generation_progress WHERE rule_id='{result['rule_id']}'")=='0'
    passed('long pre-pause backlog catches up after Resume in bounded batches with no paused-gap or early new-window tasks and no inline cursor change')

    sid,rid,tid=series(policy='replace'); drain()
    fixture(f"UPDATE public.tasks SET is_done=true,status='done',recurrence_outcome='completed',outcome_effective_at=statement_timestamp(),outcome_recorded_at=statement_timestamp() WHERE recurring_series_id='{sid}' AND recurrence_index IN (0,1)")
    fixture(f"UPDATE public.tasks SET recurrence_outcome='skipped',status='cancelled',outcome_effective_at=clock_timestamp(),outcome_recorded_at=clock_timestamp() WHERE recurring_series_id='{sid}' AND recurrence_index=2")
    user.execute(action('restore',tid)); user.execute(action('reschedule',tid)); history=tasks(sid); frozen_progress=progress(sid); frozen_rules=rules(sid)
    resume(sid,rule=definition(frequency='month')); assert tasks(sid)==history and progress(sid)==frozen_progress and rules(sid)[:-1]==frozen_rules
    drain(); assert tasks(sid)==history and row('public.tasks',tid)['keep_outstanding_override']
    sid,rid,tid=series(policy='replace'); original=row('public.tasks',tid); resume(sid); assert row('public.tasks',tid)==original
    drain(); assert row('public.tasks',tid)['recurrence_outcome']=='missed' and row('public.tasks',tid)['outcome_effective_at']==original['original_expires_at']
    passed('pending/completed/skipped/missed history, restored sticky Keep and frozen Replace expiry survive Resume unchanged until legitimate expiry reconciliation')

    sid,rid,tid=series(ending='2040-01-06'); future_id=ident()
    fixture(f"""INSERT INTO public.tasks(id,user_id,title,recurring_series_id,recurrence_rule_id,recurrence_index,original_scheduled_date,original_available_at,
        recurrence_policy,keep_outstanding_override,recurrence_outcome,recurrence_revision,recurrence_calendar_anchor_date,planned_date)
        VALUES('{future_id}','{A}','Old future slot','{sid}','{rid}',DATE '2040-01-05'-DATE '2000-01-01','2040-01-05','2040-01-05T00:00Z','keep',false,'pending',1,'2000-01-01','2040-01-05');""")
    old_future=row('public.tasks',future_id); resumed=resume(sid); new_id=ident()
    fixture(f"""INSERT INTO public.tasks(id,user_id,title,recurring_series_id,recurrence_rule_id,recurrence_index,original_scheduled_date,original_available_at,
        recurrence_policy,keep_outstanding_override,recurrence_outcome,recurrence_revision,recurrence_calendar_anchor_date,planned_date)
        VALUES('{new_id}','{A}','Trusted future overlap','{sid}','{resumed['rule_id']}',0,'2040-01-05','2040-01-05T00:00Z','keep',false,'pending',1,'2040-01-05','2040-01-05');""")
    fresh=row('public.tasks',new_id); drain(); assert row('public.tasks',future_id)==old_future and row('public.tasks',new_id)==fresh
    assert len([t for t in tasks(sid) if t['original_scheduled_date']=='2040-01-05'])==2
    passed('old future materialization and same-date cross-version identities are preserved; trusted overlap fixtures do not add an early-materialization API')

    for isolation in ['READ COMMITTED','REPEATABLE READ','SERIALIZABLE']:
        for operation in ['resume','pause','end','worker','complete','skip','restore','reschedule']:
            for first in ['resume','other']:
                sid,rid,tid=series()
                if operation=='restore': user.execute(action('complete',tid))
                start=command(sid); competing=command(sid) if operation=='resume' else state(operation,sid) if operation in ['pause','end'] else action(operation,tid) if operation!='worker' else 'SELECT recurrence_private.run_reconciliation_batch(100,32)'
                owner=lab.connect(role='authenticated',owner=A); actor=lab.connect() if operation=='worker' else lab.connect(role='authenticated',owner=A)
                if operation=='worker': actor.execute('SET ROLE recurrence_test_job')
                owner.execute(f'BEGIN ISOLATION LEVEL {isolation}'); actor.execute(f'BEGIN ISOLATION LEVEL {isolation}')
                succeeded=False
                if operation=='worker' and first=='resume':
                    owner.execute(start); assert json.loads(actor.scalar(competing))['catch_up_required']; actor.execute('COMMIT'); owner.execute('COMMIT')
                else:
                    one,two,first_sql,second_sql=(owner,actor,start,competing) if first=='resume' else (actor,owner,competing,start)
                    one.execute(first_sql)
                    with concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
                        pending=pool.submit(two.execute,second_sql); lab.blocked(two,one); one.execute('COMMIT')
                        try: pending.result(timeout=10); succeeded=True
                        except c.f.s.p.r.o.c.s.h.SqlError as failure: assert failure.state in ('PT409','40001')
                        else: assert first=='other' and operation in ['pause','reschedule']
                    two.execute('COMMIT' if succeeded else 'ROLLBACK')
                    if first=='other' and operation not in ['resume','end'] and not succeeded: resume(sid)
                owner.close(); actor.close(); drain()
                assert len(rules(sid))<=2
                assert row('public.recurring_rule_versions',rid)['generation_until']=='2000-01-05T00:00:00+00:00'
                assert len(tasks(sid))==4
                if operation=='end' and first=='other': error(command(sid),'23514')
                if operation=='reschedule' and first=='other': assert row('public.tasks',tid)['planned_date']=='2040-01-01'
    passed('Resume races against Resume/Pause/End/worker and all occurrence actions in both orders at three isolation levels preserve a single new window and historical work')

    for first in ['resume','edit']:
        sid,rid,tid=series()
        if first=='edit': error(edit(sid),'23514'); resume(sid)
        else:
            original_edit=edit(sid); one=lab.connect(role='authenticated',owner=A); two=lab.connect(role='authenticated',owner=A); one.execute('BEGIN'); one.execute(command(sid))
            with concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
                pending=pool.submit(two.execute,original_edit); lab.blocked(two,one); one.execute('COMMIT')
                try: pending.result(timeout=10)
                except c.f.s.p.r.o.c.s.h.SqlError as failure: assert failure.state in ('PT409','40001')
                else: raise AssertionError('Stale rule edit after Resume succeeded')
            one.close(); two.close(); user.execute(edit(sid))
        drain()
    sid,rid,tid=series(); request=ident(); sql=command(sid,request=request)
    one=lab.connect(role='authenticated',owner=A); two=lab.connect(role='authenticated',owner=A); one.execute('BEGIN'); first=json.loads(one.scalar(sql))
    with concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
        pending=pool.submit(two.scalar,sql); lab.blocked(two,one); one.execute('COMMIT'); assert json.loads(pending.result(timeout=10))['rule_id']==first['rule_id']
    one.close(); two.close(); assert len(rules(sid))==2; drain()
    passed('editing cannot activate Paused state; stale edit after Resume conflicts, fresh edit works, and concurrent identical Resume shares one receipt/version')

    for stage in ['rule','receipt']:
        sid,rid,tid=series(); original=row('public.recurring_series',sid); before=rules(sid); snapshot=tasks(sid); request=ident(); sql=command(sid,request=request)
        table='public.recurring_rule_versions' if stage=='rule' else 'recurrence_private.action_receipts'
        fixture(f"CREATE FUNCTION recurrence_private.fail_resume() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Injected Resume failure' USING ERRCODE='P0001'; END $$; CREATE TRIGGER fail_resume BEFORE INSERT ON {table} FOR EACH ROW EXECUTE FUNCTION recurrence_private.fail_resume()")
        error(sql,'P0001'); assert row('public.recurring_series',sid)==original and rules(sid)==before and tasks(sid)==snapshot
        fixture(f'DROP TRIGGER fail_resume ON {table}; DROP FUNCTION recurrence_private.fail_resume()'); user.execute(sql); drain()
    passed('failures during rule insertion or after state/pointer update roll back all Resume writes; same request then retries exactly once')

    for first in ['resume','delete']:
        pid,child=ident(),ident(); fixture(f"INSERT INTO public.projects(id,user_id,name) VALUES('{pid}','{A}','Resume project'); INSERT INTO public.projects(id,user_id,name,parent_project_id) VALUES('{child}','{A}','Child','{pid}')")
        sid,rid,tid=series(); fixture(f"UPDATE public.tasks SET project_id='{pid}' WHERE id='{tid}'; UPDATE public.recurring_series SET template_project_id='{pid}' WHERE id='{sid}'")
        owner=lab.connect(role='authenticated',owner=A); deleting=lab.connect(role='authenticated',owner=A); owner.execute('BEGIN'); deleting.execute('BEGIN')
        one,two,first_sql,second_sql=(owner,deleting,command(sid),f"SELECT public.delete_project('{pid}')") if first=='resume' else (deleting,owner,f"SELECT public.delete_project('{pid}')",command(sid))
        one.execute(first_sql)
        with concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
            pending=pool.submit(two.execute,second_sql); lab.blocked(two,one); one.execute('COMMIT'); pending.result(timeout=10)
        two.execute('COMMIT'); owner.close(); deleting.close(); drain()
        assert all(t['project_id'] is None for t in tasks(sid)) and row('public.projects',child)['parent_project_id'] is None
    passed('project deletion and Resume serialize in both orders without restoring deleted assignments; historical copies use Inbox defaults')

    for first in ['resume','cleanup']:
        cleanup_owner=ident(); fixture(f"INSERT INTO auth.users VALUES ('{cleanup_owner}')")
        sid,rid,tid=series(owner=cleanup_owner)
        owner=lab.connect(role='authenticated',owner=cleanup_owner); deleting=lab.connect()
        owner.execute('BEGIN'); deleting.execute('BEGIN')
        one,two,first_sql,second_sql=(owner,deleting,command(sid),f"DELETE FROM auth.users WHERE id='{cleanup_owner}'") if first=='resume' else (deleting,owner,f"DELETE FROM auth.users WHERE id='{cleanup_owner}'",command(sid))
        one.execute(first_sql)
        with concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
            pending=pool.submit(two.execute,second_sql); lab.blocked(two,one); one.execute('COMMIT')
            try: pending.result(timeout=10)
            except c.f.s.p.r.o.c.s.h.SqlError as failure:
                assert first=='cleanup' and failure.state=='42501'; two.execute('ROLLBACK')
            else:
                assert first=='resume'; two.execute('COMMIT')
        owner.close(); deleting.close()
        for table in ['public.tasks','public.recurring_series','public.recurring_rule_versions','recurrence_private.action_receipts','recurrence_private.generation_progress','recurrence_private.reconciliation_turns']:
            assert admin.scalar(f"SELECT count(*) FROM {table} WHERE user_id='{cleanup_owner}'")=='0'
    passed('Auth deletion and Resume in both observed lock orders leave no orphan rule, task, series or receipt; deleted owner cannot reactivate history')

    sid,rid,tid=series(zone='Pacific/Apia',anchor='2011-12-28',ending='2011-12-31',until='2012-01-01T00:00Z'); before=rules(sid); snapshot=tasks(sid)
    work(); marker=admin.scalar(f"SELECT to_jsonb(t) FROM recurrence_private.reconciliation_turns t WHERE series_id='{sid}'")
    assert json.loads(marker)['boundary_blocked_at'] is not None
    error(command(sid),'55000'); assert rules(sid)==before and tasks(sid)==snapshot and admin.scalar(f"SELECT to_jsonb(t) FROM recurrence_private.reconciliation_turns t WHERE series_id='{sid}'")==marker
    ordinary=ident(); user.execute(f"INSERT INTO public.tasks(id,user_id,title) VALUES('{ordinary}','{A}','One-off')"); user.execute(f"UPDATE public.tasks SET is_done=true,status='done' WHERE id='{ordinary}'"); assert row('public.tasks',ordinary)['completed_at'] is not None; user.execute(f"DELETE FROM public.tasks WHERE id='{ordinary}'")
    b_sid,_,_=series(owner=B); b_before=tasks(b_sid); fixture(f"DELETE FROM auth.users WHERE id='{A}'")
    for table in ['public.tasks','public.recurring_series','public.recurring_rule_versions','recurrence_private.action_receipts','recurrence_private.generation_progress','recurrence_private.reconciliation_turns']:
        assert admin.scalar(f"SELECT count(*) FROM {table} WHERE user_id='{A}'")=='0'
    assert tasks(b_sid)==b_before
    fixture(f"REVOKE EXECUTE ON FUNCTION {RPC},{c.OWNER} FROM authenticated; REVOKE recurrence_test_job FROM postgres")
    passed('invalid/quarantined history cannot be repaired by Resume; one-off CRUD and Auth cleanup preserve another account without clearing diagnostics implicitly')
    return dict(postgres=lab.version,checks=checks,prior=prior)


def main():
    parser=argparse.ArgumentParser(description=__doc__); parser.add_argument('--node',default='node'); parser.add_argument('--image',default='public.ecr.aws/supabase/postgres:17.11.0.004'); parser.add_argument('--report',type=pathlib.Path)
    args=parser.parse_args(); lab=c.f.s.p.r.o.c.s.SchemaLab(args.image)
    try:
        lab.start(); report=run(lab,args.node)
        if args.report: args.report.parent.mkdir(parents=True,exist_ok=True); args.report.write_text(json.dumps(report,indent=2)+'\n')
        print(f"PASS: {len(report['checks'])} fixed Resume groups plus complete Phase 2-6B1.5 regressions",flush=True)
    finally: lab.stop()

if __name__=='__main__': main()
