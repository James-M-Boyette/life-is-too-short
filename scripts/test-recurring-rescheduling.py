"""Occurrence-only rescheduling tests in fresh disposable local PostgreSQL."""
import argparse
import concurrent.futures
import importlib.util
import json
import pathlib
import sys
import uuid

sys.dont_write_bytecode=True
ROOT=pathlib.Path(__file__).resolve().parents[1]
spec=importlib.util.spec_from_file_location('outcome_tests',ROOT/'scripts/test-recurring-outcomes.py')
o=importlib.util.module_from_spec(spec); spec.loader.exec_module(o)
MIGRATION=ROOT/'supabase/migrations/20261203030000_add_recurring_task_rescheduling.sql'
RPC='public.reschedule_recurring_occurrence(uuid,uuid,bigint,bigint,text,date,boolean)'
A,B=o.A,o.B


def run(lab,node):
    prior=o.run(lab,node)
    # Earlier suites retain their connections for final lab cleanup. Their work
    # is finished: release idle sessions instead of raising database limits.
    for connection in lab.connections:
        if connection is not lab.admin: connection.close()
    admin=lab.connect()
    result=lab.raw('hierarchy',MIGRATION.read_text(),check=False)
    assert result.returncode==0,result.stdout
    admin.execute(f"INSERT INTO auth.users VALUES ('{A}')")
    user=lab.connect(role='authenticated',owner=A); other=lab.connect(role='authenticated',owner=B)
    anon=lab.connect(role='anon'); anon.execute("SET request.jwt.claim.sub=''")
    checks=[]; counter=70000

    def ident():
        nonlocal counter
        counter+=1
        return str(uuid.UUID(int=counter))

    def passed(name):
        checks.append(name); print('PASS: '+name,flush=True)

    def fixture(sql):
        return lab.docker('exec','-i',lab.container,'psql','-XqAt','-v','ON_ERROR_STOP=1','-U','fixture_admin','-d','hierarchy',input=sql)

    def error(sql,state='23514',connection=user):
        return o.c.s.h.expect_error(connection,sql,state)

    def row(table,key):
        return json.loads(admin.scalar(f"SELECT to_jsonb(t) FROM {table} t WHERE id='{key}'"))

    def converted(mode='fixed',**overrides):
        tid=ident()
        admin.execute(f"INSERT INTO public.tasks(id,user_id,title,description,planned_date,due_date,due_at,project_position,planned_position) VALUES ('{tid}','{A}','Reschedule','**Content**','2040-01-31','2040-02-09','2040-02-09T12:00Z',1000,2000)")
        token=admin.scalar(f"SELECT updated_at::text FROM public.tasks WHERE id='{tid}'")
        definition=dict(mode=mode,frequency='day',interval=1,anchor_date='2040-01-31',date_field='planned_date',timezone='UTC',unfinished_policy='replace' if mode=='fixed' else None)
        definition.update(overrides)
        data=json.loads(user.scalar(f"SELECT public.convert_task_to_recurring('{tid}','{ident()}','{token}',{o.c.literal(json.dumps(definition))}::jsonb)"))
        return tid,data['series_id']

    def versions(tid):
        return admin.scalar(f"SELECT t.recurrence_revision||','||s.generation_revision FROM public.tasks t JOIN public.recurring_series s ON s.id=t.recurring_series_id WHERE t.id='{tid}'").split(',')

    def schedule(tid,field='planned_date',date='2040-01-30',keep=False,request=None,expected=None):
        expected=versions(tid) if expected is None else expected
        value='NULL' if date is None else o.c.literal(date)+'::date'
        confirmation='NULL' if keep is None else str(keep).lower()
        return f"SELECT public.reschedule_recurring_occurrence('{tid}','{request or ident()}',{expected[0]},{expected[1]},{o.c.literal(field)},{value},{confirmation})"

    def outcome(operation,tid,expected=None):
        v=versions(tid) if expected is None else expected
        return f"SELECT public.{operation}_recurring_occurrence('{tid}','{ident()}',{v[0]},{v[1]})"

    def reschedule(tid,**kwargs): return json.loads(user.scalar(schedule(tid,**kwargs)))

    signatures=[f'public.{op}_recurring_occurrence(uuid,uuid,bigint,bigint)' for op in ['complete','skip','restore']]
    for role in ['anon','authenticated','service_role']:
        assert admin.scalar(f"SELECT NOT has_function_privilege('{role}','{RPC}','EXECUTE')")=='t'
        assert admin.scalar(f"SELECT NOT has_function_privilege('{role}','recurrence_private.reschedule_occurrence(uuid,uuid,bigint,bigint,text,date,boolean)','EXECUTE')")=='t'
    assert admin.scalar(f"SELECT prosecdef AND proowner='recurrence_outcome_executor'::regrole AND proconfig @> ARRAY['search_path=\"\"','row_security=on'] FROM pg_proc WHERE oid='{RPC}'::regprocedure")=='t'
    assert admin.scalar("SELECT NOT has_column_privilege('recurrence_converter','public.tasks','is_done','UPDATE') AND NOT has_column_privilege('recurrence_outcome_executor','public.tasks','original_scheduled_date','UPDATE')")=='t'
    fixture(f"GRANT EXECUTE ON FUNCTION {o.c.RPC},{RPC},{','.join(signatures)} TO authenticated")
    passed('inactive installation reuses the scoped executor; API/private grants remain closed')

    tid,sid=converted(); before=row('public.tasks',tid); series=row('public.recurring_series',sid)
    rule=row('public.recurring_rule_versions',before['recurrence_rule_id'])
    first=ident(); v=versions(tid)
    response=reschedule(tid,request=first,expected=v)
    after=row('public.tasks',tid)
    allowed={'planned_date','updated_at','recurrence_revision'}
    assert all(after[k]==value for k,value in before.items() if k not in allowed)
    assert after['planned_date']=='2040-01-30' and after['recurrence_revision']==before['recurrence_revision']+1
    assert row('public.recurring_series',sid)==series and row('public.recurring_rule_versions',rule['id'])==rule
    user.execute(f"UPDATE public.tasks SET title='Newer content' WHERE id='{tid}'")
    latest=row('public.tasks',tid)
    replay=reschedule(tid,request=first,expected=v)
    assert row('public.tasks',tid)==latest and replay['current_task_revision']==latest['recurrence_revision']
    error(schedule(tid,request=first,expected=v,date='2040-01-29'),'22023')
    error(schedule(tid,expected=v),'PT409')
    error(schedule(tid,expected=(latest['recurrence_revision'],999)),'PT409')
    reschedule(tid,field='due_date',date='2040-01-31')
    assert row('public.tasks',tid)['planned_date']=='2040-01-30'
    assert row('public.tasks',tid)['due_at']==before['due_at']
    user.execute(outcome('complete',tid))
    completed=row('public.tasks',tid)
    reschedule(tid,request=first,expected=v)
    assert row('public.tasks',tid)==completed
    passed('only the selected current date changes; UUID/provenance/companion/due_at/series/rule stay intact and retry returns fresh revisions')

    fresh,sid=converted(); snapshot=row('public.tasks',fresh)
    for date in ['2040-02-01','2040-03-01']:
        error(schedule(fresh,date=date),'22023')
        assert row('public.tasks',fresh)==snapshot
    reschedule(fresh,date='2040-02-01',keep=True)
    reschedule(fresh,date='2040-01-29')
    assert row('public.tasks',fresh)['keep_outstanding_override']
    assert row('public.tasks',fresh)['original_expires_on']=='2040-02-01'
    cleared,_=converted()
    error(schedule(cleared,date=None),'22023')
    reschedule(cleared,field='due_date',date=None)
    assert row('public.tasks',cleared)['planned_date']=='2040-01-31'
    reschedule(cleared,date=None,keep=True)
    assert row('public.tasks',cleared)['planned_date'] is None and row('public.tasks',cleared)['recurrence_outcome']=='pending'
    for mode,options in [('fixed',dict(unfinished_policy='keep')),('after_completion',{})]:
        target,_=converted(mode,**options)
        reschedule(target,date=None)
        assert row('public.tasks',target)['recurrence_outcome']=='pending'
        error(schedule(target,keep=True),'22023')
    final,_=converted(end_date='2040-01-31')
    reschedule(final,date=None)
    assert row('public.tasks',final)['original_expires_at'] is None and not row('public.tasks',final)['keep_outstanding_override']
    passed('boundary equality/beyond and controlling clear require explicit Keep; overrides persist; supported clearing never cancels work')

    # Construct a genuinely expired fixed fixture, rather than modifying provenance.
    rule_id=ident(); series_id=ident(); expired_id=ident()
    admin.execute(f"BEGIN; INSERT INTO public.recurring_series(id,user_id,mode,template_title,current_rule_id,generation_revision) VALUES ('{series_id}','{A}','fixed','Expired','{rule_id}',1); INSERT INTO public.recurring_rule_versions(id,user_id,series_id,mode,version_no,frequency,interval,anchor_date,date_field,timezone,unfinished_policy,generation_from) VALUES ('{rule_id}','{A}','{series_id}','fixed',1,'day',1,'2000-01-01','planned_date','UTC','replace','2000-01-01'); INSERT INTO public.tasks(id,user_id,title,recurring_series_id,recurrence_rule_id,recurrence_index,original_scheduled_date,original_available_at,original_expires_on,original_expires_at,recurrence_policy,keep_outstanding_override,recurrence_outcome,recurrence_revision,recurrence_calendar_anchor_date) VALUES ('{expired_id}','{A}','Expired','{series_id}','{rule_id}',0,'2000-01-01','2000-01-01','2000-01-02','2000-01-02','replace',false,'pending',1,'2000-01-01'); COMMIT;")
    error(schedule(expired_id,keep=True),'55000')
    admin.execute(f"UPDATE public.tasks SET is_done=true,status='done',recurrence_outcome='completed',outcome_effective_at=statement_timestamp(),outcome_recorded_at=statement_timestamp() WHERE id='{expired_id}'")
    user.execute(outcome('restore',expired_id))
    reschedule(expired_id,date='2040-04-01')
    assert row('public.tasks',expired_id)['keep_outstanding_override']
    passed('expired unprotected work conflicts even with confirmation; an existing restore-provided Keep override remains effective')

    pending,sid=converted('after_completion',frequency='month',anchor_date='2025-01-31')
    reschedule(pending,date='2040-05-12')
    user.execute(outcome('skip',pending))
    child=admin.scalar(f"SELECT id FROM public.tasks WHERE generated_from_task_id='{pending}'")
    assert row('public.tasks',child)['original_scheduled_date']=='2025-02-28'
    reschedule(child,date='2040-06-12')
    user.execute(outcome('complete',child))
    grandchild=admin.scalar(f"SELECT id FROM public.tasks WHERE generated_from_task_id='{child}'")
    assert admin.scalar(f"SELECT DATE '{row('public.tasks',grandchild)['original_scheduled_date']}'=((completed_at AT TIME ZONE 'UTC')::date+interval '1 month')::date FROM public.tasks WHERE id='{child}'")=='t'
    before_child=row('public.tasks',grandchild)
    user.execute(outcome('restore',child))
    reschedule(child,date='2040-07-12')
    assert row('public.tasks',grandchild)==before_child
    passed('rescheduling never advances a head or changes nominal Skip/actual-completion bases or independent successor rows')

    for state in ['completed','skipped','missed']:
        target,_=converted()
        if state=='missed':
            admin.execute(f"UPDATE public.tasks SET recurrence_outcome='missed',status='cancelled',outcome_effective_at=original_expires_at,outcome_recorded_at=statement_timestamp() WHERE id='{target}'")
        else: user.execute(outcome('complete' if state=='completed' else 'skip',target))
        error(schedule(target),'23514')
    target,_=converted()
    error(schedule(target),'42501',other)
    fixture(f'GRANT EXECUTE ON FUNCTION {RPC} TO anon')
    error(schedule(target),'42501',anon)
    fixture(f'REVOKE EXECUTE ON FUNCTION {RPC} FROM anon')
    error(schedule(target,field='due_at'),'22023'); error(schedule(target,keep=None),'22023')
    error(schedule(target,date='infinity'),'22023')
    error(f"UPDATE public.tasks SET planned_date='2040-03-01',keep_outstanding_override=true WHERE id='{target}'",'42501')
    missing,_=converted('after_completion',timezone='Pacific/Apia')
    error(schedule(missing,date='2011-12-30'),'23514')
    passed('terminal history, cross-account/anonymous requests, raw writes, invalid fields/dates and missing civil dates are denied')

    for isolation in ['READ COMMITTED','REPEATABLE READ','SERIALIZABLE']:
        for first_op,second_op in [('reschedule','complete'),('complete','reschedule'),('reschedule','skip'),('skip','reschedule'),('restore','reschedule'),('reschedule','restore')]:
            target,_=converted('after_completion')
            if first_op=='restore': user.execute(outcome('complete',target))
            v=versions(target)
            def command(op): return schedule(target,expected=v) if op=='reschedule' else outcome(op,target,expected=v)
            one,two=lab.connect(role='authenticated',owner=A),lab.connect(role='authenticated',owner=A)
            one.execute(f'BEGIN ISOLATION LEVEL {isolation}'); two.execute(f'BEGIN ISOLATION LEVEL {isolation}')
            one.execute(command(first_op))
            with concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
                pending=pool.submit(two.execute,command(second_op)); lab.blocked(two,one); one.execute('COMMIT')
                try: pending.result(timeout=10)
                except o.c.s.h.SqlError as failure: assert failure.state in ('PT409','40001')
                else: raise AssertionError('Stale racing mutation succeeded')
            two.execute('ROLLBACK')
            one.close(); two.close()
    passed('reschedule and Complete/Skip/Restore in both orders serialize at all three isolation levels')

    target,_=converted(); v=versions(target); rid=ident()
    one,two=lab.connect(role='authenticated',owner=A),lab.connect(role='authenticated',owner=A)
    one.execute('BEGIN'); first=json.loads(one.scalar(schedule(target,request=rid,expected=v)))
    with concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
        pending=pool.submit(two.scalar,schedule(target,request=rid,expected=v)); lab.blocked(two,one); one.execute('COMMIT')
        assert json.loads(pending.result(timeout=10))['current_task_revision']==first['current_task_revision']
    passed('simultaneous same-request retries apply one task revision and one receipt')

    admin.execute("CREATE FUNCTION recurrence_private.test_reschedule_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.operation='reschedule' THEN RAISE EXCEPTION 'Injected receipt failure' USING ERRCODE='P0001'; END IF; RETURN NEW; END $$")
    admin.execute('CREATE TRIGGER zz_reschedule_failure BEFORE INSERT ON recurrence_private.action_receipts FOR EACH ROW EXECUTE FUNCTION recurrence_private.test_reschedule_failure()')
    target,sid=converted(); before=row('public.tasks',target); series=row('public.recurring_series',sid)
    error(schedule(target,keep=True,date='2040-04-01'),'P0001')
    assert row('public.tasks',target)==before and row('public.recurring_series',sid)==series
    admin.execute('DROP TRIGGER zz_reschedule_failure ON recurrence_private.action_receipts'); admin.execute('DROP FUNCTION recurrence_private.test_reschedule_failure()')
    reschedule(target)
    passed('receipt failure rolls back date, Keep flag and revision; no series or other row changes leak')

    project=ident(); user.execute(f"INSERT INTO public.projects(id,user_id,name) VALUES ('{project}','{A}','Reschedule project')")
    user.execute(f"UPDATE public.tasks SET project_id='{project}' WHERE id='{target}'")
    user.execute(f"SELECT public.delete_project('{project}')")
    assert row('public.tasks',target)['project_id'] is None
    ordinary=ident(); user.execute(f"INSERT INTO public.tasks(id,user_id,title,planned_date,due_date) VALUES ('{ordinary}','{A}','ordinary','2040-01-01','2040-02-01')")
    user.execute(f"UPDATE public.tasks SET planned_date=NULL,due_date='2040-03-01' WHERE id='{ordinary}'")
    assert row('public.tasks',ordinary)['planned_date'] is None
    user.execute(f"DELETE FROM public.tasks WHERE id='{ordinary}'")
    fixture(f"DELETE FROM auth.users WHERE id='{A}'")
    for table in ['public.tasks','public.recurring_series','public.recurring_rule_versions','recurrence_private.action_receipts']:
        assert admin.scalar(f"SELECT count(*) FROM {table} WHERE user_id='{A}'")=='0'
    fixture(f"REVOKE EXECUTE ON FUNCTION {o.c.RPC},{RPC},{','.join(signatures)} FROM authenticated")
    passed('one-off scheduling/clearing/CRUD, project deletion and account cleanup remain intact')
    return dict(postgres=lab.version,checks=checks,outcome_groups=len(prior['checks']),conversion_groups=prior['conversion_groups'],schema_groups=prior['phase2_groups'])


def main():
    parser=argparse.ArgumentParser(description=__doc__); parser.add_argument('--node',default='node')
    parser.add_argument('--image',default='public.ecr.aws/supabase/postgres:17.11.0.004'); parser.add_argument('--report',type=pathlib.Path)
    args=parser.parse_args(); lab=o.c.s.SchemaLab(args.image)
    try:
        lab.start(); report=run(lab,args.node)
        if args.report:
            args.report.parent.mkdir(parents=True,exist_ok=True); args.report.write_text(json.dumps(report,indent=2)+'\n')
        print(f"PASS: {len(report['checks'])} reschedule groups + {report['outcome_groups']} outcome + {report['conversion_groups']} conversion + {report['schema_groups']} schema",flush=True)
    finally: lab.stop()


if __name__=='__main__': main()
