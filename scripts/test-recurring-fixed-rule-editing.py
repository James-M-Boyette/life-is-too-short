"""Fixed-only prospective rule revisions in disposable PostgreSQL; no hosted access."""
import argparse
import concurrent.futures
import importlib.util
import json
import pathlib
import sys
import uuid

sys.dont_write_bytecode=True
ROOT=pathlib.Path(__file__).resolve().parents[1]
spec=importlib.util.spec_from_file_location('series_state_tests',ROOT/'scripts/test-recurring-series-state.py')
s=importlib.util.module_from_spec(spec); spec.loader.exec_module(s)
A,B=s.A,s.B
RPC='public.revise_recurring_rule(uuid,uuid,bigint,date,jsonb)'
MIGRATION=ROOT/'supabase/migrations/20261203060000_add_fixed_recurring_rule_revision.sql'


def run(lab,node):
    prior=s.run(lab,node)
    for connection in lab.connections:
        if connection is not lab.admin: connection.close()
    admin=lab.connect(); result=lab.raw('hierarchy',MIGRATION.read_text(encoding='utf-8'),check=False)
    assert result.returncode==0,result.stdout
    checks=[]
    def passed(name): checks.append(name); print('PASS: '+name,flush=True)
    def ident(): return str(uuid.uuid4())
    def literal(value): return s.p.r.o.c.literal(value)
    def fixture(sql):
        if sql.lstrip().startswith(('INSERT','UPDATE','DELETE','BEGIN;')): sql='SET ROLE postgres; '+sql
        result=lab.docker('exec','-i',lab.container,'psql','-XqAt','-v','ON_ERROR_STOP=1','-U','fixture_admin','-d','hierarchy',input=sql,check=False)
        assert result.returncode==0,result.stdout
        return result.stdout.strip()
    fixture(f"INSERT INTO auth.users VALUES ('{A}') ON CONFLICT DO NOTHING")
    user=lab.connect(role='authenticated',owner=A); other=lab.connect(role='authenticated',owner=B)
    anon=lab.connect(role='anon'); anon.execute("SET request.jwt.claim.sub=''")
    def error(sql,state='42501',connection=user): return s.p.r.o.c.s.h.expect_error(connection,sql,state)
    def row(table,key): return json.loads(admin.scalar(f"SELECT to_jsonb(t) FROM {table} t WHERE id='{key}'"))
    def tasks(sid): return json.loads(admin.scalar(f"SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY id),'[]') FROM public.tasks t WHERE recurring_series_id='{sid}'"))
    def rules(sid): return json.loads(admin.scalar(f"SELECT jsonb_agg(to_jsonb(r) ORDER BY version_no) FROM public.recurring_rule_versions r WHERE series_id='{sid}'"))
    def revision(sid): return row('public.recurring_series',sid)['generation_revision']
    def definition(**changes):
        value=dict(mode='fixed',frequency='week',interval=1,date_field='planned_date',timezone='UTC',unfinished_policy='replace')
        value.update(changes); return value
    def command(sid,first='2040-01-05',rule=None,request=None,version=None):
        date='NULL' if first is None else literal(first)+'::date'
        return f"SELECT public.revise_recurring_rule('{sid}','{request or ident()}',{revision(sid) if version is None else version},{date},{literal(json.dumps(definition() if rule is None else rule))}::jsonb)"
    def revise(sid,**kwargs): return json.loads(user.scalar(command(sid,**kwargs)))
    def convert(owner=A,mode='fixed',frequency='week',anchor='2040-01-06',policy='replace'):
        tid=ident(); actor=user if owner==A else other
        actor.execute(f"INSERT INTO public.tasks(id,user_id,title,description,planned_date,due_date) VALUES('{tid}','{owner}','Revision fixture','**Keep content**','{anchor}','2040-02-09')")
        stamp=admin.scalar(f"SELECT updated_at::text FROM public.tasks WHERE id='{tid}'")
        rule=dict(mode=mode,frequency=frequency,interval=1,anchor_date=anchor,date_field='planned_date',timezone='UTC',unfinished_policy=policy if mode=='fixed' else None)
        data=json.loads(actor.scalar(f"SELECT public.convert_task_to_recurring('{tid}','{ident()}','{stamp}',{literal(json.dumps(rule))}::jsonb)"))
        return data['series_id'],data['rule_id'],tid
    def historical(policy='replace',anchor='2000-01-01',ending='2000-01-05',zone='UTC'):
        sid,rid,tid=ident(),ident(),ident()
        fixture(f"""BEGIN;
            INSERT INTO public.recurring_series(id,user_id,mode,template_title,current_rule_id,generation_revision,last_generated_rule_id,last_generated_index)
                VALUES('{sid}','{A}','fixed','Historical revision fixture','{rid}',1,'{rid}',0);
            INSERT INTO public.recurring_rule_versions(id,user_id,series_id,version_no,mode,frequency,interval,anchor_date,end_date,date_field,timezone,unfinished_policy,generation_from)
                VALUES('{rid}','{A}','{sid}',1,'fixed','day',1,'{anchor}','{ending}','planned_date','{zone}','{policy}','{anchor}T00:00Z');
            INSERT INTO public.tasks(id,user_id,title,recurring_series_id,recurrence_rule_id,recurrence_index,original_scheduled_date,original_available_at,
                original_expires_on,original_expires_at,recurrence_policy,keep_outstanding_override,recurrence_outcome,recurrence_revision,recurrence_calendar_anchor_date,planned_date)
                SELECT '{tid}','{A}','Old occurrence','{sid}','{rid}',0,'{anchor}',recurrence_private.resolve_boundary('{anchor}','{zone}'),
                    CASE WHEN '{policy}'='replace' THEN n.scheduled_date END,CASE WHEN '{policy}'='replace' THEN n.available_at END,
                    '{policy}',false,'pending',1,'{anchor}','{anchor}' FROM (SELECT 1) d LEFT JOIN LATERAL
                    recurrence_private.next_conversion_slot((SELECT r FROM public.recurring_rule_versions r WHERE r.id='{rid}'),'{anchor}T00:00Z') n ON true; COMMIT;""")
        return sid,rid,tid
    def state(operation,sid): return f"SELECT public.{operation}_recurring_series('{sid}','{ident()}',{revision(sid)})"
    def outcome(operation,tid):
        task=row('public.tasks',tid); version=revision(task['recurring_series_id'])
        if operation=='reschedule': return f"SELECT public.reschedule_recurring_occurrence('{tid}','{ident()}',{task['recurrence_revision']},{version},'planned_date','2040-01-04',false)"
        return f"SELECT public.{operation}_recurring_occurrence('{tid}','{ident()}',{task['recurrence_revision']},{version})"

    for role in ['anon','authenticated','service_role']:
        for function in [RPC,'recurrence_private.revise_fixed_rule(uuid,uuid,bigint,date,jsonb)','recurrence_private.normalize_fixed_revision(jsonb,date)']:
            assert admin.scalar(f"SELECT NOT has_function_privilege('{role}','{function}','EXECUTE')")=='t'
        assert admin.scalar(f"SELECT NOT pg_has_role('{role}','recurrence_rule_editor','SET') AND NOT pg_has_role('{role}','recurrence_rule_editor','USAGE')")=='t'
    assert admin.scalar("SELECT NOT rolcanlogin AND NOT rolbypassrls AND NOT rolsuper FROM pg_roles WHERE rolname='recurrence_rule_editor'")=='t'
    assert admin.scalar("SELECT NOT has_table_privilege('recurrence_rule_editor','public.tasks','INSERT') AND NOT has_table_privilege('recurrence_rule_editor','public.tasks','DELETE') AND NOT has_column_privilege('recurrence_rule_editor','public.tasks','title','SELECT') AND NOT has_column_privilege('recurrence_rule_editor','public.tasks','is_done','UPDATE') AND NOT has_column_privilege('recurrence_rule_editor','public.recurring_series','state','UPDATE') AND NOT has_column_privilege('recurrence_rule_editor','public.recurring_rule_versions','frequency','UPDATE')")=='t'
    assert admin.scalar(f"SELECT prosecdef AND proowner='recurrence_rule_editor'::regrole AND proconfig @> ARRAY['search_path=\"\"','row_security=on'] FROM pg_proc WHERE oid='{RPC}'::regprocedure")=='t'
    assert admin.scalar("SELECT NOT pg_has_role('postgres','recurrence_rule_editor','SET') AND NOT has_column_privilege('recurrence_rule_editor','public.recurring_rule_versions','generation_until','INSERT') AND NOT has_table_privilege('recurrence_rule_editor','recurrence_private.generation_progress','UPDATE') AND NOT has_table_privilege('recurrence_rule_editor','recurrence_private.reconciliation_turns','UPDATE')")=='t'
    fixture(f"GRANT EXECUTE ON FUNCTION {RPC},{s.p.r.o.c.RPC},{','.join(s.SIGNATURES)} TO authenticated; GRANT recurrence_test_job TO postgres WITH SET TRUE,INHERIT FALSE")
    worker=lab.connect(); worker.execute('SET ROLE recurrence_test_job'); worker.execute("SET request.jwt.claim.sub=''")
    def work(): return json.loads(worker.scalar('SELECT recurrence_private.run_reconciliation_batch(100,32)'))
    passed('non-superuser install and closed RPC; separate editor has no task mutation/content access, state powers or definition UPDATE rights')

    sid,old,tid=convert(); before=tasks(sid); old_rule=row('public.recurring_rule_versions',old)
    request=ident(); sql=command(sid,request=request); edited=json.loads(user.scalar(sql))
    new=row('public.recurring_rule_versions',edited['rule_id']); closed=row('public.recurring_rule_versions',old)
    assert edited['series_id']==sid and edited['rule_version_no']==2 and edited['current_series_revision']==2
    assert new['anchor_date']=='2040-01-05' and new['weekdays']==[4] and old_rule['weekdays']==[5]
    assert closed['generation_until']==edited['cutover_at'] and new['generation_from']>closed['generation_until'] and tasks(sid)==before
    assert {k:v for k,v in closed.items() if k!='generation_until'}=={k:v for k,v in old_rule.items() if k!='generation_until'}
    assert admin.scalar(f"SELECT recurrence_private.first_required_index(r)=0 FROM public.recurring_rule_versions r WHERE id='{new['id']}'")=='t'
    assert admin.scalar(f"SELECT count(*) FROM recurrence_private.generation_progress WHERE rule_id='{new['id']}'")=='0'
    assert json.loads(user.scalar(sql))['rule_id']==new['id'] and len(rules(sid))==2
    later=revise(sid,first='2040-01-31',rule=definition(frequency='month',date_field='due_date',unfinished_policy='keep'))
    replay=json.loads(user.scalar(sql)); assert replay['rule_id']==new['id'] and replay['current_rule_id']==later['rule_id'] and replay['current_series_revision']==3
    assert row('public.recurring_rule_versions',old)==closed and tasks(sid)==before
    assert row('public.recurring_rule_versions',new['id'])['generation_until']==new['generation_from']
    error(command(sid,request=request,first='2040-01-12',version=1),'22023')
    error(command(sid,version=1),'PT409')
    passed('Friday-to-Thursday editing, atomic cutover, lazy slot zero, canonical retry and later edits preserve old rules/tasks while returning fresh current pointers')

    cases=[('2040-01-05',definition(frequency='day',interval=3),'2040-01-08'),
        ('2040-01-05',definition(interval=2,weekdays=[6,4]),'2040-01-07'),
        ('2040-01-31',definition(frequency='month'),'2040-02-29'),
        ('2040-01-31',definition(frequency='month',interval=2),'2040-03-31'),
        ('2040-02-29',definition(frequency='year'),'2041-02-28'),
        ('2040-02-29',definition(frequency='year',interval=4),'2044-02-29')]
    for first,rule,expected in cases:
        sid,_,_=convert(); result=revise(sid,first=first,rule=rule); rid=result['rule_id']
        assert admin.scalar(f"SELECT recurrence_private.fixed_slot_date(anchor_date,frequency,interval,weekdays,1,end_date)::text FROM public.recurring_rule_versions WHERE id='{rid}'")==expected
    for anchor,first,freq,expected in [('2040-01-31','2040-02-29','month','2040-03-31'),('2040-02-29','2041-02-28','year','2042-02-28')]:
        sid,_,_=convert(); result=revise(sid,first=first,rule=definition(frequency=freq,anchor_date=anchor)); rid=result['rule_id']
        assert admin.scalar(f"SELECT recurrence_private.first_required_index(r) FROM public.recurring_rule_versions r WHERE id='{rid}'")=='1'
        assert admin.scalar(f"SELECT recurrence_private.fixed_slot_date(anchor_date,frequency,interval,weekdays,2,end_date)::text FROM public.recurring_rule_versions WHERE id='{rid}'")==expected
    sid,_,_=convert(policy='keep'); result=revise(sid,rule=definition(date_field='due_date',unfinished_policy='replace',timezone='America/New_York',end_date='2040-01-05'))
    rule=row('public.recurring_rule_versions',result['rule_id']); assert rule['date_field']=='due_date' and rule['unfinished_policy']=='replace'
    assert admin.scalar(f"SELECT recurrence_private.fixed_slot_date(anchor_date,frequency,interval,weekdays,1,end_date) IS NULL FROM public.recurring_rule_versions WHERE id='{rule['id']}'")=='t'
    result=revise(sid,rule=definition(date_field='planned_date',unfinished_policy='keep'))
    assert result['rule_version_no']==3 and row('public.recurring_rule_versions',result['rule_id'])['date_field']=='planned_date'
    passed('installed daily/weekly/every-N/month-end/leap evaluation, inclusive ends, timezone, Planned/Due and Replace/Keep changes produce ordered immutable versions')

    sid,_,_=convert(); snapshot=rules(sid)
    invalid=[definition(mode='after_completion'),definition(interval=0),definition(interval=1.5),definition(interval=2147483648),definition(weekdays=[]),definition(weekdays=[4,4]),definition(weekdays=[5]),definition(timezone='Not/Zone'),definition(end_date='2039-01-01'),definition(anchor_date='2040-01-06'),definition(extra=True)]
    for rule in invalid: error(command(sid,rule=rule),'22023')
    error(command(sid,first='2000-01-01',rule=definition(frequency='day')),'22023')
    error(command(sid,first='2011-12-30',rule=definition(frequency='day',timezone='Pacific/Apia')),'23514')
    error(command(sid,first='infinity',rule=definition(frequency='day')),'22023')
    error(command(sid,first=None),'22023')
    error(command(sid),'42501',other)
    fixture(f'GRANT EXECUTE ON FUNCTION {RPC} TO anon'); error(command(sid),'42501',anon); fixture(f'REVOKE EXECUTE ON FUNCTION {RPC} FROM anon')
    error(f"UPDATE public.recurring_rule_versions SET frequency='day' WHERE series_id='{sid}'")
    assert rules(sid)==snapshot
    for operation in ['pause','end']:
        target,_,_=convert(); user.execute(state(operation,target)); error(command(target),'23514')
    target,_,_=convert(mode='after_completion'); error(command(target),'23514')
    passed('past/incompatible/nonexistent/empty/invalid rules, inactive/completion modes, anonymous/cross-owner calls and direct rule writes fail without partial edits')

    sid,old,tid=historical(); edited=revise(sid,rule=definition(frequency='day'))
    assert len(tasks(sid))==1
    work(); history=tasks(sid); assert len(history)==5 and all(t['recurrence_rule_id']==old for t in history)
    assert row('public.tasks',tid)['recurrence_outcome']=='missed' and row('public.tasks',tid)['outcome_effective_at']==row('public.tasks',tid)['original_expires_at']
    progress=admin.scalar(f"SELECT to_jsonb(p) FROM recurrence_private.generation_progress p WHERE rule_id='{old}'")
    fixture(f"UPDATE public.tasks SET recurrence_outcome='completed',status='done',is_done=true,outcome_effective_at=statement_timestamp(),outcome_recorded_at=statement_timestamp() WHERE recurring_series_id='{sid}' AND recurrence_index=1")
    fixture(f"UPDATE public.tasks SET recurrence_outcome='skipped',status='cancelled',is_done=false,completed_at=NULL,outcome_effective_at=clock_timestamp(),outcome_recorded_at=clock_timestamp() WHERE recurring_series_id='{sid}' AND recurrence_index=2")
    fixture(f"UPDATE public.tasks SET recurrence_outcome='pending',status='todo',outcome_effective_at=NULL,outcome_recorded_at=NULL,keep_outstanding_override=true,planned_date='2040-01-01' WHERE recurring_series_id='{sid}' AND recurrence_index=3")
    snapshot=tasks(sid); revise(sid,rule=definition(frequency='month',unfinished_policy='keep')); assert tasks(sid)==snapshot
    assert admin.scalar(f"SELECT to_jsonb(p) FROM recurrence_private.generation_progress p WHERE rule_id='{old}'")==progress
    work(); assert tasks(sid)==snapshot
    sid,old,tid=historical(); historical_rule=ident()
    fixture(f"""BEGIN; UPDATE public.recurring_rule_versions SET generation_until='2000-01-03T00:00Z' WHERE id='{old}';
        INSERT INTO public.recurring_rule_versions(id,user_id,series_id,version_no,mode,frequency,interval,anchor_date,end_date,date_field,timezone,unfinished_policy,generation_from)
            VALUES('{historical_rule}','{A}','{sid}',2,'fixed','day',1,'2000-01-02','2000-01-05','due_date','UTC','keep','2000-01-02T00:00Z');
        UPDATE public.recurring_series SET current_rule_id='{historical_rule}' WHERE id='{sid}'; COMMIT;""")
    revised=revise(sid); work(); history=tasks(sid)
    assert len([t for t in history if t['original_scheduled_date']=='2000-01-02'])==2
    assert not any(t['recurrence_rule_id']==revised['rule_id'] for t in history)
    passed('unreconciled pre-cutover slots remain discoverable; historical Missed/Completed/Skipped/Pending and sticky dates/cursors survive further edits')

    sid,old,tid=convert(frequency='day',anchor='2040-01-05'); edited=revise(sid,rule=definition(frequency='day'))
    extra=ident(); fixture(f"""INSERT INTO public.tasks(id,user_id,title,recurring_series_id,recurrence_rule_id,recurrence_index,original_scheduled_date,original_available_at,
        original_expires_on,original_expires_at,recurrence_policy,keep_outstanding_override,recurrence_outcome,recurrence_revision,recurrence_calendar_anchor_date,planned_date)
        VALUES('{extra}','{A}','Synthetic materialized new slot','{sid}','{edited['rule_id']}',0,'2040-01-05','2040-01-05T00:00Z','2040-01-06','2040-01-06T00:00Z','replace',false,'pending',1,'2040-01-05','2040-01-05');""")
    before=tasks(sid); revise(sid,first='2040-02-05',rule=definition(frequency='day')); work()
    assert tasks(sid)==before and len(before)==2 and before[0]['original_scheduled_date']==before[1]['original_scheduled_date']
    passed('future materialized slots from different rule versions can share a date and survive later edits without deduplication or replacement')

    # A historical window ending before Apia's missing date has no obligation
    # on that date. Both cursor and no-cursor discovery must exclude it first.
    sid,rid,tid=historical(policy='keep',anchor='2011-12-28',ending='2011-12-31',zone='Pacific/Apia')
    fixture(f"UPDATE public.recurring_rule_versions SET generation_until='2011-12-29T00:00Z' WHERE id='{rid}'")
    assert admin.scalar(f"SELECT recurrence_private.rule_next_work(r) IS NULL FROM public.recurring_rule_versions r WHERE id='{rid}'")=='t'
    fixture(f"INSERT INTO recurrence_private.generation_progress(series_id,rule_id,user_id,next_index,updated_at) VALUES('{sid}','{rid}','{A}',2,clock_timestamp())")
    assert admin.scalar(f"SELECT recurrence_private.rule_next_work(r) IS NULL FROM public.recurring_rule_versions r WHERE id='{rid}'")=='t'
    work(); assert len(tasks(sid))==1
    user.execute(state('end',sid))
    passed('closed windows are excluded before later civil-date resolution, without waiving any eligible pre-cutover slot')

    for isolation in ['READ COMMITTED','REPEATABLE READ','SERIALIZABLE']:
        for contender in ['edit','pause','end','complete','skip','restore','reschedule','worker']:
            for first in ['edit','other']:
                sid,rid,tid=historical() if contender=='worker' else convert()
                if contender=='restore': user.execute(outcome('complete',tid))
                edit=command(sid); other_sql=command(sid,first='2040-02-02') if contender=='edit' else state(contender,sid) if contender in ['pause','end'] else outcome(contender,tid) if contender!='worker' else 'SELECT recurrence_private.run_reconciliation_batch(100,32)'
                editor=lab.connect(role='authenticated',owner=A)
                actor=lab.connect() if contender=='worker' else lab.connect(role='authenticated',owner=A)
                if contender=='worker': actor.execute('SET ROLE recurrence_test_job')
                editor.execute(f'BEGIN ISOLATION LEVEL {isolation}'); actor.execute(f'BEGIN ISOLATION LEVEL {isolation}')
                if contender=='worker' and first=='edit':
                    editor.execute(edit)
                    assert json.loads(actor.scalar(other_sql))['catch_up_required']
                    actor.execute('COMMIT'); editor.execute('COMMIT')
                else:
                    one,two,first_sql,second_sql=(editor,actor,edit,other_sql) if first=='edit' else (actor,editor,other_sql,edit)
                    one.execute(first_sql)
                    with concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
                        pending=pool.submit(two.execute,second_sql); lab.blocked(two,one); one.execute('COMMIT')
                        try: pending.result(timeout=10)
                        except s.p.r.o.c.s.h.SqlError as failure: assert failure.state in ('PT409','40001')
                        else:
                            assert contender=='reschedule' and first=='other', 'Stale conflicting action unexpectedly succeeded'
                    if contender=='reschedule' and first=='other':
                        # A reschedule changes the task revision, not the series
                        # revision. READ COMMITTED may validly commit both.
                        try: two.execute('COMMIT')
                        except s.p.r.o.c.s.h.SqlError as failure: assert failure.state in ('PT409','40001')
                    else: two.execute('ROLLBACK')
                editor.close(); actor.close()
                if contender=='worker': work(); assert len(tasks(sid))==5
                if contender in ['pause','end'] and first=='other': assert row('public.recurring_series',sid)['state']!='active'
                if contender=='reschedule' and first=='other': assert row('public.tasks',tid)['planned_date']=='2040-01-04'
    passed('series-first edit races against edits, Pause/End, Complete/Skip/Restore/Reschedule and workers serialize at all three isolation levels')

    sid,rid,tid=convert(); request=ident(); sql=command(sid,request=request)
    one=lab.connect(role='authenticated',owner=A); two=lab.connect(role='authenticated',owner=A); one.execute('BEGIN'); one.execute(sql)
    with concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
        pending=pool.submit(two.scalar,sql); lab.blocked(two,one); one.execute('COMMIT'); assert json.loads(pending.result(timeout=10))['rule_version_no']==2
    one.close(); two.close(); assert len(rules(sid))==2
    for stage in ['rule','receipt']:
        sid,rid,tid=convert(); before=rules(sid); original=row('public.recurring_series',sid); snapshot=tasks(sid)
        table='public.recurring_rule_versions' if stage=='rule' else 'recurrence_private.action_receipts'
        fixture(f"CREATE FUNCTION recurrence_private.fail_revision() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Injected revision failure' USING ERRCODE='P0001'; END $$; CREATE TRIGGER fail_revision BEFORE INSERT ON {table} FOR EACH ROW EXECUTE FUNCTION recurrence_private.fail_revision()")
        error(command(sid),'P0001'); assert rules(sid)==before and row('public.recurring_series',sid)==original and tasks(sid)==snapshot
        fixture(f'DROP TRIGGER fail_revision ON {table}; DROP FUNCTION recurrence_private.fail_revision()'); revise(sid)
    passed('simultaneous duplicate requests create one rule; failures after old-window closure or pointer update roll back the complete edit')

    pid,child=ident(),ident(); fixture(f"INSERT INTO public.projects(id,user_id,name) VALUES('{pid}','{A}','Rule project'); INSERT INTO public.projects(id,user_id,name,parent_project_id) VALUES('{child}','{A}','Child','{pid}')")
    sid,rid,tid=convert(); fixture(f"UPDATE public.tasks SET project_id='{pid}' WHERE id='{tid}'; UPDATE public.recurring_series SET template_project_id='{pid}' WHERE id='{sid}'")
    revise(sid); user.execute(f"SELECT public.delete_project('{pid}')"); revise(sid)
    assert row('public.tasks',tid)['project_id'] is None and row('public.recurring_series',sid)['template_project_id'] is None and row('public.projects',child)['parent_project_id'] is None
    ordinary=ident(); user.execute(f"INSERT INTO public.tasks(id,user_id,title) VALUES('{ordinary}','{A}','One-off')"); user.execute(f"UPDATE public.tasks SET is_done=true,status='done' WHERE id='{ordinary}'"); assert row('public.tasks',ordinary)['completed_at'] is not None; user.execute(f"DELETE FROM public.tasks WHERE id='{ordinary}'")
    for first in ['edit','delete']:
        pid,child=ident(),ident(); fixture(f"INSERT INTO public.projects(id,user_id,name) VALUES('{pid}','{A}','Concurrent rule project'); INSERT INTO public.projects(id,user_id,name,parent_project_id) VALUES('{child}','{A}','Child','{pid}')")
        sid,rid,tid=convert(); fixture(f"UPDATE public.tasks SET project_id='{pid}' WHERE id='{tid}'; UPDATE public.recurring_series SET template_project_id='{pid}' WHERE id='{sid}'")
        edit_sql=command(sid); delete_sql=f"SELECT public.delete_project('{pid}')"
        editor=lab.connect(role='authenticated',owner=A); deleter=lab.connect(role='authenticated',owner=A)
        editor.execute('BEGIN'); deleter.execute('BEGIN')
        one,two,first_sql,second_sql=(editor,deleter,edit_sql,delete_sql) if first=='edit' else (deleter,editor,delete_sql,edit_sql)
        one.execute(first_sql)
        with concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
            pending=pool.submit(two.execute,second_sql); lab.blocked(two,one); one.execute('COMMIT'); pending.result(timeout=10)
        two.execute('COMMIT'); editor.close(); deleter.close()
        assert row('public.tasks',tid)['project_id'] is None and row('public.recurring_series',sid)['template_project_id'] is None
        assert row('public.projects',child)['parent_project_id'] is None
    passed('project promotion/Inbox/template semantics and ordinary task creation/completion/deletion remain unchanged')

    sid,rid,tid=historical(policy='keep',anchor='2011-12-28',ending='2011-12-31',zone='Pacific/Apia'); work()
    marker=admin.scalar(f"SELECT to_jsonb(t) FROM recurrence_private.reconciliation_turns t WHERE series_id='{sid}'"); before=rules(sid); snapshot=tasks(sid)
    error(command(sid),'55000')
    assert rules(sid)==before and tasks(sid)==snapshot and admin.scalar(f"SELECT to_jsonb(t) FROM recurrence_private.reconciliation_turns t WHERE series_id='{sid}'")==marker
    b_sid,_,_=convert(owner=B); other_before=tasks(b_sid)
    fixture(f"DELETE FROM auth.users WHERE id='{A}'")
    for table in ['public.tasks','public.recurring_series','public.recurring_rule_versions','recurrence_private.action_receipts','recurrence_private.generation_progress','recurrence_private.reconciliation_turns']:
        assert admin.scalar(f"SELECT count(*) FROM {table} WHERE user_id='{A}'")=='0'
    assert tasks(b_sid)==other_before
    passed('quarantined edits fail without clearing diagnostics; Auth cascade removes revised histories and receipts while preserving another account')
    return dict(postgres=lab.version,checks=checks,prior=prior)


def main():
    parser=argparse.ArgumentParser(description=__doc__); parser.add_argument('--node',default='node'); parser.add_argument('--image',default='public.ecr.aws/supabase/postgres:17.11.0.004'); parser.add_argument('--report',type=pathlib.Path)
    args=parser.parse_args(); lab=s.p.r.o.c.s.SchemaLab(args.image)
    try:
        lab.start(); report=run(lab,args.node)
        if args.report: args.report.parent.mkdir(parents=True,exist_ok=True); args.report.write_text(json.dumps(report,indent=2)+'\n')
        print(f"PASS: {len(report['checks'])} fixed-rule editing groups plus complete Phase 2-6A regressions",flush=True)
    finally: lab.stop()

if __name__=='__main__': main()
