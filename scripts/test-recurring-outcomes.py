"""Phase 4A atomic outcome tests in disposable local PostgreSQL only."""
import argparse
import concurrent.futures
import importlib.util
import json
import pathlib
import subprocess
import sys
import uuid

sys.dont_write_bytecode = True
ROOT = pathlib.Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('conversion_tests', ROOT / 'scripts/test-recurring-conversion.py')
c = importlib.util.module_from_spec(spec)
spec.loader.exec_module(c)
MIGRATION = ROOT / 'supabase/migrations/20261203020000_add_recurring_task_outcomes.sql'
A, B = c.A, c.B


def run(lab, node):
    prior = c.run(lab,node)
    admin = lab.connect()
    installed = lab.raw('hierarchy',MIGRATION.read_text(),check=False)
    assert installed.returncode == 0, installed.stdout
    admin.execute(f"INSERT INTO auth.users VALUES ('{A}')")
    user = lab.connect(role='authenticated',owner=A)
    other = lab.connect(role='authenticated',owner=B)
    anon = lab.connect(role='anon')
    anon.execute("SET request.jwt.claim.sub=''")
    counter = 50000
    checks = []

    def ident():
        nonlocal counter
        counter += 1
        return str(uuid.UUID(int=counter))

    def passed(name):
        checks.append(name)
        print('PASS: '+name,flush=True)

    def fixture(sql):
        return lab.docker('exec','-i',lab.container,'psql','-XqAt','-v','ON_ERROR_STOP=1',
            '-U','fixture_admin','-d','hierarchy',input=sql)

    def error(sql,state='23514',connection=user):
        return c.s.h.expect_error(connection,sql,state)

    signatures = [f'public.{op}_recurring_occurrence(uuid,uuid,bigint,bigint)' for op in ['complete','skip','restore']]
    for signature in signatures:
        for role in ['anon','authenticated','service_role']:
            assert admin.scalar(f"SELECT NOT has_function_privilege('{role}','{signature}','EXECUTE')") == 't'
            assert admin.scalar(f"SELECT NOT pg_has_role('{role}','recurrence_outcome_executor','SET') AND NOT pg_has_role('{role}','recurrence_outcome_executor','USAGE')") == 't'
        assert admin.scalar(f"SELECT prosecdef AND proowner='recurrence_outcome_executor'::regrole AND proconfig @> ARRAY['search_path=\"\"','row_security=on'] FROM pg_proc WHERE oid='{signature}'::regprocedure") == 't'
    assert admin.scalar("SELECT NOT pg_has_role('postgres','recurrence_outcome_executor','SET') AND NOT pg_has_role('postgres','recurrence_outcome_executor','USAGE')") == 't'
    assert admin.scalar("SELECT NOT rolcanlogin AND NOT rolsuper AND NOT rolbypassrls AND NOT rolcreaterole AND NOT rolcreatedb AND NOT rolinherit FROM pg_roles WHERE rolname='recurrence_outcome_executor'") == 't'
    assert admin.scalar("SELECT NOT has_schema_privilege('recurrence_outcome_executor','public','CREATE') AND NOT has_schema_privilege('recurrence_outcome_executor','recurrence_private','CREATE') AND NOT has_schema_privilege('recurrence_outcome_executor','auth','USAGE')") == 't'
    for role in ['recurrence_converter','recurrence_outcome_executor']:
        assert admin.scalar(f"SELECT NOT has_table_privilege('{role}','public.tasks','DELETE')") == 't'
    assert admin.scalar("SELECT NOT has_column_privilege('recurrence_converter','public.tasks','is_done','UPDATE')") == 't'
    for column in ['user_id','title','recurring_series_id','original_scheduled_date','completed_at']:
        assert admin.scalar(f"SELECT NOT has_column_privilege('recurrence_outcome_executor','public.tasks','{column}','UPDATE')") == 't'
    for role in ['anon','authenticated','service_role']:
        for function in ['replace_expired(text,boolean,timestamptz,timestamptz)',
                         'completion_successor_date(public.recurring_rule_versions,date,date)',
                         'apply_occurrence_outcome(text,uuid,uuid,bigint,bigint)']:
            assert admin.scalar(f"SELECT NOT has_function_privilege('{role}','recurrence_private.{function}','EXECUTE')") == 't'
    fixture(f"GRANT EXECUTE ON FUNCTION {c.RPC},{','.join(signatures)} TO authenticated;")
    passed('non-superuser installation, closed API defaults and separate bounded executor without conversion-role expansion')

    def converted(mode='after_completion', **overrides):
        tid = ident()
        admin.execute(f"INSERT INTO public.tasks(id,user_id,title,description,planned_date,due_date,project_position,planned_position) VALUES ('{tid}','{A}','Outcome task','**Body**','2040-01-31','2040-02-09',1000,2000)")
        token = admin.scalar(f"SELECT updated_at::text FROM public.tasks WHERE id='{tid}'")
        definition = dict(mode=mode,frequency='day',interval=1,anchor_date='2040-01-31',timezone='UTC',
                          date_field='planned_date',unfinished_policy=None if mode=='after_completion' else 'replace')
        definition.update(overrides)
        result = json.loads(user.scalar(f"SELECT public.convert_task_to_recurring('{tid}','{ident()}','{token}',{c.literal(json.dumps(definition))}::jsonb)"))
        return tid,result['series_id']

    def row(tid):
        return json.loads(admin.scalar(f"SELECT to_jsonb(t) FROM public.tasks t WHERE id='{tid}'"))

    def sql(op,tid,request=None,versions=None):
        if versions is None:
            versions = admin.scalar(f"SELECT t.recurrence_revision||','||s.generation_revision FROM public.tasks t JOIN public.recurring_series s ON s.id=t.recurring_series_id WHERE t.id='{tid}'").split(',')
        return f"SELECT public.{op}_recurring_occurrence('{tid}','{request or ident()}',{versions[0]},{versions[1]})"

    def act(op,tid,**kwargs):
        return json.loads(user.scalar(sql(op,tid,**kwargs)))

    def child(tid):
        return admin.scalar(f"SELECT id FROM public.tasks WHERE generated_from_task_id='{tid}'")

    fixed,sid = converted('fixed')
    before = row(fixed)
    act('complete',fixed)
    assert row(fixed)['is_done'] and row(fixed)['completed_at']
    assert admin.scalar(f"SELECT count(*) FROM public.tasks WHERE recurring_series_id='{sid}'") == '1'
    for field in ['original_scheduled_date','original_available_at','original_expires_on','original_expires_at']:
        assert row(fixed)[field] == before[field]
    act('restore',fixed)
    assert not row(fixed)['is_done'] and row(fixed)['completed_at'] is None
    act('skip',fixed)
    assert row(fixed)['recurrence_outcome']=='skipped' and row(fixed)['completed_at'] is None
    today=admin.scalar("SELECT (clock_timestamp() AT TIME ZONE 'UTC')::date")
    current,_=converted('fixed',frequency='day',anchor_date=today)
    act('complete',current)
    kept,_=converted('fixed',anchor_date='2000-01-01',unfinished_policy='keep')
    act('complete',kept)
    passed('fixed early completion/restore/skip retain schedule, UUID and no extra fixed tasks')

    early,sid = converted(frequency='month')
    versions = (row(early)['recurrence_revision'],1)
    request = ident()
    response = act('complete',early,request=request,versions=versions)
    successor = child(early)
    original_successor = row(successor)
    assert original_successor['due_date'] is None
    assert admin.scalar(f"SELECT (completed_at AT TIME ZONE 'UTC')::date+interval '1 month' = DATE '{original_successor['original_scheduled_date']}' FROM public.tasks WHERE id='{early}'") == 't'
    assert act('complete',early,request=request,versions=versions)['affected_task_ids'] == response['affected_task_ids']
    error(sql('skip',early,request=request,versions=versions),'22023')
    act('restore',early)
    assert row(successor) == original_successor
    reopened=row(early)
    replay=act('complete',early,request=request,versions=versions)
    assert row(early)==reopened and replay['current_task_revision']==reopened['recurrence_revision']
    marker = row(early)['recurrence_advanced_at']
    act('complete',early)
    assert child(early)==successor and row(early)['recurrence_advanced_at']==marker
    assert row(successor)==original_successor
    late,_ = converted(anchor_date='2000-01-01',frequency='week',interval=2)
    act('complete',late)
    assert admin.scalar(f"SELECT c.original_scheduled_date=(p.completed_at AT TIME ZONE 'UTC')::date+14 FROM public.tasks p JOIN public.tasks c ON c.generated_from_task_id=p.id WHERE p.id='{late}'") == 't'
    passed('actual completed_at drives early/late successors; restore and re-completion preserve successor and idempotent receipt')

    skipped,sid = converted(anchor_date='2025-01-31',frequency='month')
    act('skip',skipped)
    feb = child(skipped)
    assert row(feb)['original_scheduled_date']=='2025-02-28'
    act('skip',feb)
    march = child(feb)
    assert row(march)['original_scheduled_date']=='2025-03-31'
    assert row(march)['recurrence_calendar_anchor_date']=='2025-01-31' and row(march)['recurrence_outcome']=='pending'
    yearly,_ = converted(anchor_date='2024-02-29',frequency='year')
    for expected_date in ['2025-02-28','2026-02-28','2027-02-28','2028-02-29']:
        act('skip',yearly)
        yearly=child(yearly)
        assert row(yearly)['original_scheduled_date']==expected_date
    passed('completion skips retain overdue successors and original month/leap anchors through repeated clamping')

    final,sid = converted(anchor_date='2000-01-01',end_date='2000-01-01')
    act('complete',final)
    assert row(final)['recurrence_advanced_at'] is not None
    act('restore',final)
    # A test-only new version simulates a later end-date edit; restore must not restart it.
    oldrule=row(final)['recurrence_rule_id']; newrule=ident()
    admin.execute(f"INSERT INTO public.recurring_rule_versions(id,user_id,series_id,mode,version_no,frequency,interval,anchor_date,end_date,date_field,timezone,generation_from) VALUES ('{newrule}','{A}','{sid}','after_completion',2,'day',1,'2000-01-01','2040-01-01','planned_date','UTC',statement_timestamp())")
    admin.execute(f"UPDATE public.recurring_series SET current_rule_id='{newrule}',generation_revision=generation_revision+1 WHERE id='{sid}'")
    act('complete',final)
    assert admin.scalar(f"SELECT count(*) FROM public.tasks WHERE recurring_series_id='{sid}'") == '1'
    assert admin.scalar(f"SELECT advancing_task_id IS NULL FROM public.recurring_series WHERE id='{sid}'") == 't'
    passed('end-date exhaustion is durably handled without a successor; restore never restarts advancement')

    target,sid=converted()
    current_rule=ident()
    admin.execute(f"INSERT INTO public.recurring_rule_versions(id,user_id,series_id,mode,version_no,frequency,interval,anchor_date,date_field,timezone,generation_from) VALUES ('{current_rule}','{A}','{sid}','after_completion',2,'day',3,'2040-01-31','due_date','UTC',statement_timestamp())")
    admin.execute(f"UPDATE public.recurring_series SET current_rule_id='{current_rule}',generation_revision=generation_revision+1 WHERE id='{sid}'")
    act('complete',target)
    next_task=row(child(target))
    assert next_task['recurrence_rule_id']==current_rule and next_task['planned_date'] is None
    assert admin.scalar(f"SELECT DATE '{next_task['due_date']}'=(completed_at AT TIME ZONE 'UTC')::date+3 FROM public.tasks WHERE id='{target}'")=='t'
    passed('advancement uses the current applicable rule and its explicit date field while retaining the old occurrence rule')

    def expired():
        tid,series,rule = ident(),ident(),ident()
        admin.execute(f"BEGIN; INSERT INTO public.recurring_series(id,user_id,mode,template_title,current_rule_id,generation_revision) VALUES ('{series}','{A}','fixed','Expired','{rule}',1); INSERT INTO public.recurring_rule_versions(id,user_id,series_id,mode,version_no,frequency,interval,anchor_date,date_field,timezone,unfinished_policy,generation_from) VALUES ('{rule}','{A}','{series}','fixed',1,'day',1,'2000-01-01','planned_date','UTC','replace','2000-01-01'); INSERT INTO public.tasks(id,user_id,title,recurring_series_id,recurrence_rule_id,recurrence_index,original_scheduled_date,original_available_at,original_expires_on,original_expires_at,recurrence_policy,keep_outstanding_override,recurrence_outcome,recurrence_revision,recurrence_calendar_anchor_date) VALUES ('{tid}','{A}','Expired','{series}','{rule}',0,'2000-01-01','2000-01-01','2000-01-02','2000-01-02','replace',false,'pending',1,'2000-01-01'); COMMIT;")
        return tid

    expired_task=expired(); untouched=row(expired_task)
    error(sql('complete',expired_task),'55000'); error(sql('skip',expired_task),'55000')
    assert row(expired_task)==untouched
    admin.execute(f"UPDATE public.tasks SET is_done=true,status='done',recurrence_outcome='completed',outcome_effective_at=statement_timestamp(),outcome_recorded_at=statement_timestamp() WHERE id='{expired_task}'")
    act('restore',expired_task)
    assert row(expired_task)['keep_outstanding_override'] and row(expired_task)['original_expires_on']=='2000-01-02'
    act('complete',expired_task)
    for delta,result in [('-1 microsecond','f'),('0 seconds','t'),('1 microsecond','t')]:
        assert admin.scalar(f"SELECT recurrence_private.replace_expired('replace',false,'2000-01-02','2000-01-02'::timestamptz+interval '{delta}')") == result
    passed('expired Replace returns catch-up conflict without writes; exact expiry wins; restore supplies occurrence-only Keep override')

    for isolation in ['READ COMMITTED','REPEATABLE READ','SERIALIZABLE']:
        for ops in [('complete','complete'),('complete','skip'),('skip','complete'),('restore','complete'),('complete','restore')]:
            tid,sid=converted()
            if ops[0]=='restore': act('complete',tid)
            versions=admin.scalar(f"SELECT t.recurrence_revision||','||s.generation_revision FROM public.tasks t JOIN public.recurring_series s ON s.id=t.recurring_series_id WHERE t.id='{tid}'").split(',')
            one,two=lab.connect(role='authenticated',owner=A),lab.connect(role='authenticated',owner=A)
            one.execute(f'BEGIN ISOLATION LEVEL {isolation}'); two.execute(f'BEGIN ISOLATION LEVEL {isolation}'); one.execute(sql(ops[0],tid,versions=versions))
            with concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
                pending=pool.submit(two.execute,sql(ops[1],tid,versions=versions))
                lab.blocked(two,one); one.execute('COMMIT')
                try: pending.result(timeout=10)
                except c.s.h.SqlError as failure: assert failure.state in ('PT409','40001')
                else: raise AssertionError('Competing stale outcome succeeded')
            two.execute('ROLLBACK')
            assert admin.scalar(f"SELECT count(*) FROM public.tasks WHERE generated_from_task_id='{tid}'")=='1'
    tid,_=converted(); v=(1,1); rid=ident()
    one,two=lab.connect(role='authenticated',owner=A),lab.connect(role='authenticated',owner=A)
    one.execute('BEGIN'); first=json.loads(one.scalar(sql('complete',tid,request=rid,versions=v)))
    with concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
        pending=pool.submit(two.scalar,sql('complete',tid,request=rid,versions=v))
        lab.blocked(two,one); one.execute('COMMIT')
        assert json.loads(pending.result(timeout=10))['affected_task_ids']==first['affected_task_ids']
    passed('simultaneous Complete/Complete, Complete/Skip, Restore/Complete and same-request retry serialize deterministically')

    tid,_=converted()
    error(sql('complete',tid),'42501',other)
    fixture(f"GRANT EXECUTE ON FUNCTION {signatures[0]} TO anon")
    error(sql('complete',tid),'42501',anon)
    fixture(f"REVOKE EXECUTE ON FUNCTION {signatures[0]} FROM anon")
    user.execute(f"SET request.jwt.claim.sub='{B}'")
    error(sql('complete',tid),'42501')
    user.execute(f"SET request.jwt.claim.sub='{A}'")
    error(f"UPDATE public.tasks SET is_done=true,status='done' WHERE id='{tid}'",'42501')
    error(f"UPDATE public.tasks SET recurrence_advanced_at=statement_timestamp() WHERE id='{tid}'",'42501')
    error(sql('complete',tid,versions=(999,999)),'PT409')
    passed('cross-account and switched-session requests, anonymous callers, direct writes and stale revisions are denied')

    admin.execute("CREATE FUNCTION recurrence_private.test_successor_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.generated_from_task_id IS NOT NULL THEN RAISE EXCEPTION 'Injected successor failure' USING ERRCODE='P0001'; END IF; RETURN NEW; END $$")
    admin.execute('CREATE TRIGGER zz_test_successor_failure BEFORE INSERT ON public.tasks FOR EACH ROW EXECUTE FUNCTION recurrence_private.test_successor_failure()')
    tid,sid=converted(); before=row(tid)
    error(sql('complete',tid),'P0001')
    assert row(tid)==before
    assert admin.scalar(f"SELECT generation_revision FROM public.recurring_series WHERE id='{sid}'")=='1'
    assert admin.scalar(f"SELECT count(*) FROM recurrence_private.action_receipts WHERE task_id='{tid}' AND operation='complete'")=='0'
    admin.execute('DROP TRIGGER zz_test_successor_failure ON public.tasks'); admin.execute('DROP FUNCTION recurrence_private.test_successor_failure()')
    act('complete',tid)
    passed('failure between outcome update and successor insert rolls back task, marker, head, revision and receipt')

    missing,_=converted(anchor_date='2011-12-29',timezone='Pacific/Apia')
    snapshot=row(missing)
    error(sql('skip',missing),'23514')
    assert row(missing)==snapshot
    passed('nonexistent successor civil date rejects the whole action without skipping history or leaking partial writes')

    javascript="""import {pathToFileURL} from 'node:url';const g=await import(pathToFileURL(process.cwd()+'/src/app/features/tasks/recurrence/recurrence-date.golden.ts'));console.log(JSON.stringify(g.completionGoldenCases));"""
    data=subprocess.run([node,'--input-type=module','-'],input=javascript,cwd=ROOT,text=True,encoding='utf-8',capture_output=True,check=True)
    for case in json.loads(data.stdout):
        rule=case['rule']; event=case['event']
        record=dict(mode='after_completion',frequency=rule['frequency'],interval=rule['interval'],end_date=rule.get('endDate'))
        if event['kind']=='completed':
            base=f"(TIMESTAMPTZ {c.literal(event['completedAt'])} AT TIME ZONE {c.literal(rule['timeZone'])})::date"
            anchor=base
        else: base=f"DATE '{event['expectedDate']}'"; anchor=f"DATE '{event['calendarAnchorDate']}'"
        actual=admin.scalar(f"SELECT coalesce(recurrence_private.completion_successor_date(jsonb_populate_record(NULL::public.recurring_rule_versions,{c.literal(json.dumps(record))}::jsonb),{base},{anchor})::text,'null')")
        assert actual==(case['date'] or 'null'),case['name']
    passed('installed completion calendar helper matches all 11 Phase 1 completion/skip goldens')

    project=ident(); user.execute(f"INSERT INTO public.projects(id,user_id,name) VALUES ('{project}','{A}','Outcome project')")
    user.execute(f"UPDATE public.tasks SET project_id='{project}' WHERE id='{tid}'")
    admin.execute(f"UPDATE public.recurring_series SET template_project_id='{project}' WHERE id='{sid}'")
    user.execute(f"SELECT public.delete_project('{project}')")
    assert row(tid)['project_id'] is None
    assert admin.scalar(f"SELECT template_project_id IS NULL FROM public.recurring_series WHERE id='{sid}'")=='t'
    ordinary=ident(); user.execute(f"INSERT INTO public.tasks(id,user_id,title) VALUES ('{ordinary}','{A}','One-off')")
    user.execute(f"UPDATE public.tasks SET is_done=true,status='done' WHERE id='{ordinary}'")
    assert row(ordinary)['completed_at'] is not None
    user.execute(f"UPDATE public.tasks SET is_done=false,status='todo' WHERE id='{ordinary}'")
    assert row(ordinary)['completed_at'] is None
    fixture(f"DELETE FROM auth.users WHERE id='{A}'")
    for table in ['public.tasks','public.recurring_series','public.recurring_rule_versions','recurrence_private.action_receipts']:
        assert admin.scalar(f"SELECT count(*) FROM {table} WHERE user_id='{A}'")=='0'
    fixture(f"REVOKE EXECUTE ON FUNCTION {c.RPC},{','.join(signatures)} FROM authenticated")
    passed('one-off completion/restoration, project deletion and full account cleanup remain functional')
    return dict(postgres=lab.version,checks=checks,conversion_groups=len(prior['checks']),phase2_groups=prior['phase2_groups'])


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--image',default='public.ecr.aws/supabase/postgres:17.11.0.004')
    parser.add_argument('--node',default='node')
    parser.add_argument('--report',type=pathlib.Path)
    args=parser.parse_args(); lab=c.s.SchemaLab(args.image)
    try:
        lab.start(); report=run(lab,args.node)
        if args.report:
            args.report.parent.mkdir(parents=True,exist_ok=True)
            args.report.write_text(json.dumps(report,indent=2)+'\n')
        print(f"PASS: {len(report['checks'])} outcome groups + {report['conversion_groups']} conversion + {report['phase2_groups']} schema",flush=True)
    finally: lab.stop()


if __name__=='__main__': main()
