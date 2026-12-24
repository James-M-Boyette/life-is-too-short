"""Completion Resume: incremental and fully installed disposable PostgreSQL tests."""
import argparse
import concurrent.futures
import importlib.util
import json
import pathlib
import subprocess
import sys
import uuid

sys.dont_write_bytecode=True
ROOT=pathlib.Path(__file__).resolve().parents[1]
spec=importlib.util.spec_from_file_location('completion_edit',ROOT/'scripts/test-recurring-completion-rule-editing.py')
e=importlib.util.module_from_spec(spec);spec.loader.exec_module(e)
b=e.b
A,B=e.A,e.B
MIGRATION=ROOT/'supabase/migrations/20261207000000_add_completion_recurring_series_resume.sql'
RPC='public.resume_completion_recurring_series(uuid,uuid,bigint,uuid,date,jsonb)'


def install_final(lab):
    lab.admin.execute('CREATE ROLE fixture_admin LOGIN SUPERUSER')
    result=lab.docker('exec','-i',lab.container,'psql','-XqAt','-v','ON_ERROR_STOP=1','-U','fixture_admin','-d','hierarchy',input="""
        ALTER ROLE postgres RENAME TO fixture_bootstrap;
        CREATE ROLE postgres LOGIN NOSUPERUSER CREATEROLE;
        ALTER DATABASE hierarchy OWNER TO postgres;
        CREATE SCHEMA auth AUTHORIZATION fixture_admin;
        CREATE TABLE auth.users(id uuid PRIMARY KEY);
        CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
        GRANT USAGE ON SCHEMA auth TO postgres,anon,authenticated,service_role;
        GRANT SELECT,INSERT,DELETE,REFERENCES ON auth.users TO postgres;
    """,check=False)
    assert result.returncode==0,result.stdout
    files=[]
    for path in sorted((ROOT/'supabase/migrations').glob('*.sql')):
        if path.name>MIGRATION.name or path.name=='20261109060000_add_private_task_broadcast.sql':continue
        result=lab.raw('hierarchy',path.read_text(encoding='utf-8'),check=False)
        assert result.returncode==0,(path.name,result.stdout)
        files.append(path.name)
    return dict(installed_before_cases=files)


def run(lab,node,mode='final'):
    if mode=='incremental':
        prior=e.run(lab,node)
        result=lab.raw('hierarchy',MIGRATION.read_text(encoding='utf-8'),check=False);assert result.returncode==0,result.stdout
    else:prior=install_final(lab)
    for connection in lab.connections:
        if connection is not lab.admin:connection.close()
    admin=lab.connect();checks=[]
    def passed(name):checks.append(name);print('PASS: '+name,flush=True)
    def ident():return str(uuid.uuid4())
    def literal(value):return b.literal(value)
    def fixture(sql):
        result=lab.docker('exec','-i',lab.container,'psql','-XqAt','-v','ON_ERROR_STOP=1','-U','fixture_admin','-d','hierarchy',input=sql,check=False)
        assert result.returncode==0,result.stdout
        return result.stdout.strip()
    fixture(f"INSERT INTO auth.users VALUES ('{A}'),('{B}') ON CONFLICT DO NOTHING")
    assert admin.scalar("SELECT NOT rolsuper AND NOT rolbypassrls FROM pg_roles WHERE rolname=current_user")=='t'
    for role in ['anon','authenticated','service_role']:
        for function in [RPC,'recurrence_private.resume_completion_series(uuid,uuid,bigint,uuid,date,jsonb)','recurrence_private.completion_restart_date(date,text,timestamptz)']:
            assert admin.scalar(f"SELECT NOT has_function_privilege('{role}','{function}','EXECUTE')")=='t'
        assert admin.scalar(f"SELECT NOT pg_has_role('{role}','recurrence_completion_resumer','SET') AND NOT pg_has_role('{role}','recurrence_completion_resumer','USAGE') AND NOT has_table_privilege('{role}','recurrence_private.completion_restart_origins','SELECT')")=='t'
    assert admin.scalar("SELECT NOT has_any_column_privilege('recurrence_rule_editor','public.tasks','UPDATE') AND NOT has_table_privilege('recurrence_completion_resumer','public.tasks','UPDATE') AND NOT has_column_privilege('recurrence_completion_resumer','public.tasks','title','SELECT') AND NOT pg_has_role('postgres','recurrence_completion_resumer','SET')")=='t'
    assert admin.scalar(f"SELECT prosecdef AND proowner='recurrence_completion_resumer'::regrole AND proconfig @> ARRAY['search_path=\"\"','row_security=on'] FROM pg_proc WHERE oid='{RPC}'::regprocedure")=='t'
    signatures=[RPC,'public.convert_task_to_recurring(uuid,uuid,timestamptz,jsonb)',
        'public.complete_recurring_occurrence(uuid,uuid,bigint,bigint)','public.skip_recurring_occurrence(uuid,uuid,bigint,bigint)','public.restore_recurring_occurrence(uuid,uuid,bigint,bigint)',
        'public.reschedule_recurring_occurrence(uuid,uuid,bigint,bigint,text,date,boolean)','public.pause_recurring_series(uuid,uuid,bigint)','public.end_recurring_series(uuid,uuid,bigint)',
        'public.revise_recurring_rule(uuid,uuid,bigint,date,jsonb)','public.resume_recurring_series(uuid,uuid,bigint,date,jsonb)',
        'public.revise_completion_recurring_rule(uuid,uuid,bigint,jsonb)','public.catch_up_recurring_tasks(integer,integer)']
    fixture('GRANT EXECUTE ON FUNCTION '+','.join(signatures)+' TO authenticated')
    fixture("DO $$ BEGIN IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname='recurrence_test_job') THEN CREATE ROLE recurrence_test_job NOLOGIN; END IF; END $$; GRANT USAGE ON SCHEMA recurrence_private TO recurrence_test_job; GRANT EXECUTE ON FUNCTION recurrence_private.run_reconciliation_batch(integer,integer) TO recurrence_test_job; GRANT recurrence_test_job TO postgres WITH SET TRUE,INHERIT FALSE")
    user=lab.connect(role='authenticated',owner=A);other=lab.connect(role='authenticated',owner=B);anon=lab.connect(role='anon');anon.execute("SET request.jwt.claim.sub=''")
    def error(sql,state='42501',connection=user):return b.s.h.expect_error(connection,sql,state)
    def row(table,key):return json.loads(admin.scalar(f"SELECT to_jsonb(t) FROM {table} t WHERE id='{key}'"))
    def task(tid):return row('public.tasks',tid)
    def series(sid):return row('public.recurring_series',sid)
    def tasks(sid):return json.loads(admin.scalar(f"SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY id),'[]') FROM public.tasks t WHERE recurring_series_id='{sid}'"))
    def rules(sid):return json.loads(admin.scalar(f"SELECT jsonb_agg(to_jsonb(r) ORDER BY version_no) FROM public.recurring_rule_versions r WHERE series_id='{sid}'"))
    def progress(sid):return admin.scalar(f"SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY rule_id),'[]') FROM recurrence_private.generation_progress t WHERE series_id='{sid}'")
    def child(tid):
        value=admin.scalar(f"SELECT coalesce(min(id::text),'none') FROM public.tasks WHERE generated_from_task_id='{tid}'");return None if value=='none' else value
    def definition(**changes):
        rule=dict(mode='after_completion',frequency='month',interval=1,anchor_date='2040-01-31',date_field='planned_date',timezone='UTC',unfinished_policy=None);rule.update(changes);return rule
    def converted(rule=None,owner=A):
        tid=ident();connection=user if owner==A else other
        connection.execute(f"INSERT INTO public.tasks(id,user_id,title,description,planned_date,due_date,project_position) VALUES('{tid}','{owner}','Resume fixture','**Preserved**','2040-01-31','2040-02-09',123)")
        data=json.loads(connection.scalar(f"SELECT public.convert_task_to_recurring('{tid}','{ident()}','{task(tid)['updated_at']}',{literal(json.dumps(rule or definition()))}::jsonb)"));return data['series_id'],tid
    def state(op,sid):return f"SELECT public.{op}_recurring_series('{sid}','{ident()}',{series(sid)['generation_revision']})"
    def outcome(op,tid):
        t=task(tid);return f"SELECT public.{op}_recurring_occurrence('{tid}','{ident()}',{t['recurrence_revision']},{series(t['recurring_series_id'])['generation_revision']})"
    def act(op,tid):return json.loads(user.scalar(outcome(op,tid)))
    def command(sid,rule=None,date=None,request=None,revision=None,head='current'):
        s=series(sid);head=s['advancing_task_id'] if head=='current' else head
        return f"SELECT public.resume_completion_recurring_series('{sid}','{request or ident()}',{s['generation_revision'] if revision is None else revision},{'NULL' if head is None else literal(head)+'::uuid'},{'NULL' if date is None else literal(date)+'::date'},{literal(json.dumps(rule or definition()))}::jsonb)"
    def resume(sid,**kwargs):return json.loads(user.scalar(command(sid,**kwargs)))
    def paused(headless=False,rule=None):
        sid,tid=converted(rule);user.execute(state('pause',sid))
        if headless:act('complete',tid)
        return sid,tid
    def reschedule(tid):
        t=task(tid);return f"SELECT public.reschedule_recurring_occurrence('{tid}','{ident()}',{t['recurrence_revision']},{series(t['recurring_series_id'])['generation_revision']},'planned_date','2040-03-03',false)"
    def edit(sid):return f"SELECT public.revise_completion_recurring_rule('{sid}','{ident()}',{series(sid)['generation_revision']},{literal(json.dumps(definition()))}::jsonb)"
    passed('entire selected chain installed non-superuser; dedicated role has no existing-task mutation/content authority and all client/private defaults are closed')

    def history_snapshot(sid):
        values=[series(sid),tasks(sid),rules(sid)]
        for table,ordering in [('completion_restart_origins','task_id'),('action_receipts','request_id')]:
            values.append(admin.scalar(f"SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY {ordering}),'[]') FROM recurrence_private.{table} t WHERE series_id='{sid}' AND user_id='{A}'"))
        return values

    accepted=[];histories=[]
    for pruned in [False,True]:
        sid,first=paused(True)
        middle=resume(sid,date='2040-02-29')['created_task_id'];user.execute(state('pause',sid));act('skip',middle)
        latest=resume(sid,date='2040-03-31')['created_task_id'];user.execute(state('pause',sid));act('complete',latest)
        assert series(sid)['advancing_task_id'] is None and series(sid)['last_generated_rule_id']==task(latest)['recurrence_rule_id']
        if pruned:fixture(f"DELETE FROM recurrence_private.action_receipts WHERE series_id='{sid}' AND user_id='{A}'")
        fixture(f"SET ROLE postgres; UPDATE public.recurring_series SET last_generated_rule_id='{task(first)['recurrence_rule_id']}',last_generated_index={task(first)['recurrence_index']} WHERE id='{sid}'")
        histories.append((sid,first,middle,latest,pruned))
        before=history_snapshot(sid)
        try:result=resume(sid,date='2040-04-30')
        except b.s.h.SqlError as failure:
            assert failure.state=='55000';assert history_snapshot(sid)==before
        else:
            assert result['created_task_id'] not in [first,middle,latest]
            assert admin.scalar(f"SELECT count(*) FROM recurrence_private.completion_restart_origins WHERE handled_witness_id='{first}'")=='2'
            label='receipts pruned' if pruned else 'receipts retained';accepted.append(label)
            print('REPRODUCED: older consumed witness authorized another root ('+label+')',flush=True)
    assert not accepted,'Consumed historical restart witness accepted: '+', '.join(accepted)
    passed('rewound consumed cursor is rejected without changing tasks, rules, state, cursor, origins or receipts, both before and after receipt pruning')

    for sid,first,middle,latest,pruned in histories:
        act('restore',first)
        if pruned:fixture(f"DELETE FROM recurrence_private.action_receipts WHERE series_id='{sid}' AND user_id='{A}'")
        before=history_snapshot(sid);error(command(sid,date='2040-04-30'),'55000');assert history_snapshot(sid)==before
        # Unique witness consumption must also hold for a trusted INSERT that
        # bypasses RLS. The deferred missing-root FK must not mask uniqueness.
        rid=ident();admin.execute('BEGIN')
        admin.execute(f"INSERT INTO public.recurring_rule_versions(id,user_id,series_id,version_no,mode,frequency,interval,anchor_date,date_field,timezone,generation_from,generation_until) VALUES('{rid}','{A}','{sid}',4,'after_completion','month',1,'2040-01-31','planned_date','UTC','2040-01-01','2040-01-01')")
        error(f"INSERT INTO recurrence_private.completion_restart_origins VALUES('{ident()}','{A}','{sid}','{rid}','{ident()}','{first}','2040-01-01')",'23505',admin)
        admin.execute('ROLLBACK');assert history_snapshot(sid)==before
        # Correcting only the test-corrupted cursor makes the valid old roots
        # usable again, even with a restored independent witness and no receipts.
        fixture(f"SET ROLE postgres; UPDATE public.recurring_series SET last_generated_rule_id='{task(latest)['recurrence_rule_id']}',last_generated_index={task(latest)['recurrence_index']} WHERE id='{sid}'")
        before_task=task(first);resume(sid,date='2040-04-30');assert task(first)==before_task

    sid,first=converted();original=task(first)
    for _ in range(3):user.execute(edit(sid))
    assert len(tasks(sid))==1 and series(sid)['last_generated_rule_id']==original['recurrence_rule_id']
    user.execute(state('pause',sid));resume(sid);assert task(first)==original
    act('complete',first);second=child(first);assert task(second)['original_scheduled_date']<original['original_scheduled_date']
    assert series(sid)['last_generated_rule_id']==task(second)['recurrence_rule_id'] and series(sid)['last_generated_index']==task(second)['recurrence_index']
    user.execute(state('pause',sid));resume(sid,rule=definition(anchor_date=task(second)['recurrence_calendar_anchor_date']))
    act('skip',second);third=child(second);act('skip',third);latest=child(third)
    assert task(latest)['recurrence_index']==task(third)['recurrence_index']+1
    user.execute(state('pause',sid))
    fixture(f"SET ROLE postgres; UPDATE public.recurring_series SET last_generated_rule_id='{task(third)['recurrence_rule_id']}',last_generated_index={task(third)['recurrence_index']} WHERE id='{sid}'")
    before=history_snapshot(sid);error(command(sid,rule=definition(anchor_date=task(latest)['recurrence_calendar_anchor_date'])),'55000');assert history_snapshot(sid)==before
    fixture(f"SET ROLE postgres; UPDATE public.recurring_series SET last_generated_rule_id='{task(latest)['recurrence_rule_id']}',last_generated_index={task(latest)['recurrence_index']} WHERE id='{sid}'")
    before_task=task(latest);resume(sid,rule=definition(anchor_date=task(latest)['recurrence_calendar_anchor_date']));assert task(latest)==before_task
    passed('unique consumed witnesses, restored receipt-pruned history, rule-only edits, retained old-rule heads and early-date successors obey immutable version/slot materialization order')

    sid,tid=paused();before=tasks(sid);old=rules(sid);cursor=(series(sid)['last_generated_rule_id'],series(sid)['last_generated_index']);old_progress=progress(sid)
    request=ident();sql=command(sid,request=request);result=json.loads(user.scalar(sql));assert result['retained_head'] and result['created_task_id'] is None and result['affected_task_ids']==[]
    assert tasks(sid)==before and rules(sid)[:-1]==old and progress(sid)==old_progress
    assert (series(sid)['last_generated_rule_id'],series(sid)['last_generated_index'])==cursor
    assert rules(sid)[-1]['generation_from']==result['activation_at'] and series(sid)['state']=='active'
    assert json.loads(user.scalar(sql))['rule_id']==result['rule_id'];act('skip',tid);assert task(child(tid))['original_scheduled_date']=='2040-02-29'
    for changed in [command(sid,request=request,rule=definition(frequency='day')),command(sid,request=request,head=None,date='2040-02-29'),f"SELECT public.resume_completion_recurring_series('{ident()}','{request}',2,'{tid}',NULL,{literal(json.dumps(definition()))}::jsonb)"]:
        error(changed,'22023')
    user.execute(state('pause',sid));user.execute(state('end',sid));before_replay=tasks(sid);closed=rules(sid)
    acknowledged=json.loads(user.scalar(sql));assert acknowledged['rule_id']==result['rule_id'] and acknowledged['activation_at']==result['activation_at'] and acknowledged['current_state']=='ended'
    assert acknowledged['applied_revision']==result['applied_revision'] and acknowledged['current_series_revision']==series(sid)['generation_revision']
    assert tasks(sid)==before_replay and rules(sid)==closed
    passed('retained head activates immediately with no task writes, cursor/window changes or paused-gap rows; nominal Skip uses resumed rule')

    sid,tid=paused(True);old=tasks(sid);result=resume(sid,date='2040-02-29');root=task(result['created_task_id'])
    assert root['id']!=tid and root['generated_from_task_id'] is None and root['recurrence_index']==0 and root['recurrence_rule_id']==result['rule_id']
    assert root['title']=='Resume fixture' and root['description']=='**Preserved**' and root['due_date'] is None and root['planned_date']=='2040-02-29'
    assert task(tid)==old[0] and root['recurrence_advanced_at'] is None and root['completed_at'] is None and root['original_available_at']=='2040-02-29T00:00:00+00:00'
    act('skip',root['id']);march=task(child(root['id']));assert march['original_scheduled_date']=='2040-03-31'
    user.execute(state('pause',sid));act('skip',march['id']);result=resume(sid,date='2040-04-30');second_root=task(result['created_task_id'])
    assert second_root['id']!=root['id'] and second_root['generated_from_task_id'] is None
    fixture(f"DELETE FROM recurrence_private.action_receipts WHERE user_id='{A}' AND series_id='{sid}'")
    user.execute(state('pause',sid));resume(sid);assert admin.scalar(f"SELECT count(*) FROM recurrence_private.completion_restart_origins WHERE series_id='{sid}'")=='2'
    act('restore',tid);count=len(tasks(sid));act('complete',tid);assert len(tasks(sid))==count and series(sid)['advancing_task_id']==second_root['id']
    passed('multiple intentional roots survive receipt pruning; old handled/restored obligations remain independent and normal successors preserve monthly affinity')

    for zone in ['UTC','Pacific/Kiritimati','Etc/GMT+12']:
        today=admin.scalar(f"SELECT (clock_timestamp() AT TIME ZONE '{zone}')::date::text")
        sid,tid=paused(True);rule=definition(frequency='day',anchor_date=today,timezone=zone,date_field='due_date')
        error(command(sid,date=admin.scalar(f"SELECT DATE '{today}'-1"),rule=rule),'22023')
        result=resume(sid,date=today,rule=rule);root=task(result['created_task_id']);assert root['due_date']==today and root['planned_date'] is None
        assert root['original_available_at']==admin.scalar(f"SELECT to_jsonb(recurrence_private.resolve_boundary('{today}','{zone}'))#>>'{{}}'")
        act('complete',root['id']);done=task(root['id']);successor=task(child(root['id']))
        expected=admin.scalar(f"SELECT (('{done['completed_at']}'::timestamptz AT TIME ZONE '{zone}')::date+1)::text")
        assert successor['original_scheduled_date']==expected
    assert admin.scalar("SELECT (clock_timestamp() AT TIME ZONE 'UTC')::date<>(clock_timestamp() AT TIME ZONE 'Pacific/Kiritimati')::date OR (clock_timestamp() AT TIME ZONE 'UTC')::date<>(clock_timestamp() AT TIME ZONE 'Etc/GMT+12')::date")=='t'
    for nominal,zone,cutoff,accept in [('2026-01-01','Pacific/Kiritimati','2025-12-31T12:00Z',True),('2025-12-31','Pacific/Kiritimati','2025-12-31T12:00Z',False),('2025-12-31','Etc/GMT+12','2026-01-01T01:00Z',True),('2026-01-01','UTC','2026-01-02T00:00Z',False)]:
        query=f"SELECT recurrence_private.completion_restart_date('{nominal}','{zone}','{cutoff}')"
        if accept:admin.execute(query)
        else:error(query,'22023',admin)
    error("SELECT recurrence_private.completion_restart_date('2011-12-30','Pacific/Apia','2011-12-29T00:00Z')",'23514',admin)
    passed('today/past policy uses selected-zone post-lock cutoff, including UTC/local date differences; actual Complete uses its persisted timestamp and invalid civil dates reject')

    for frequency,step,anchor,nominal,expected in [('week',2,'2040-01-31','2040-01-31','2040-02-14'),('month',2,'2040-01-31','2040-02-29','2040-04-30'),('year',1,'2040-02-29','2041-02-28','2042-02-28')]:
        sid,tid=paused(True);result=resume(sid,date=nominal,rule=definition(frequency=frequency,interval=step,anchor_date=anchor));root=result['created_task_id'];act('skip',root)
        nxt=child(root);assert task(nxt)['original_scheduled_date']==expected and task(nxt)['recurrence_calendar_anchor_date']==anchor
        if frequency=='year':
            act('skip',nxt);nxt=child(nxt);act('skip',nxt);assert task(child(nxt))['original_scheduled_date']=='2044-02-29'
    passed('actual weekly/every-two-month/yearly Resume rules advance normal successors and recover retained leap anchors')

    sid,tid=converted(definition(anchor_date='2000-01-31'));user.execute(state('pause',sid));before=task(tid)
    resume(sid,rule=definition(anchor_date='2000-01-31'));assert task(tid)==before
    sid,tid=converted();act('skip',tid);head=child(tid)
    user.execute(f"SELECT public.revise_completion_recurring_rule('{sid}','{ident()}',{series(sid)['generation_revision']},{literal(json.dumps(definition(anchor_date='2040-01-30')))}::jsonb)")
    user.execute(state('pause',sid));before=task(head);resume(sid,rule=definition(anchor_date='2040-01-30'));assert task(head)==before
    act('skip',head);assert task(child(head))['original_scheduled_date']=='2040-03-30'
    sid,tid=paused(True);act('restore',tid);before=task(tid);result=resume(sid,date='2040-02-29');assert task(tid)==before
    root=task(result['created_task_id']);act('complete',root['id']);done=task(root['id']);new=task(child(root['id']))
    expected=admin.scalar(f"SELECT recurrence_private.completion_successor_date(r,('{done['completed_at']}'::timestamptz AT TIME ZONE r.timezone)::date,('{done['completed_at']}'::timestamptz AT TIME ZONE r.timezone)::date)::text FROM public.recurring_rule_versions r WHERE id='{result['rule_id']}'")
    assert new['original_scheduled_date']==expected and new['original_scheduled_date']<'2040-02-29'
    passed('overdue retained heads and prior prospective Skip affinity survive; restored headless witness stays independent and future root can Complete early')

    # Lock ownership is observed before sampling a barrier timestamp. Activation
    # must come after that barrier, not statement/transaction start.
    sid,tid=paused(True);one=lab.connect();two=lab.connect(role='authenticated',owner=A);one.execute('BEGIN');one.execute(f"SELECT id FROM public.recurring_series WHERE id='{sid}' FOR UPDATE")
    with concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
        pending=pool.submit(two.scalar,command(sid,date='2040-02-29'));lab.blocked(two,one)
        barrier=admin.scalar("SELECT clock_timestamp()::text");one.execute('COMMIT');result=json.loads(pending.result(timeout=10))
        assert admin.scalar(f"SELECT '{result['activation_at']}'::timestamptz>='{barrier}'::timestamptz")=='t'
    one.close();two.close()
    passed('actual blocked Resume samples its authoritative activation/validation cutoff only after the series lock is released')

    # A historical committed restart, constructed without changing a clock or
    # disabling any trigger, proves replay precedes today's eligibility check.
    sid,r1,r2,oldid,rootid,request=ident(),ident(),ident(),ident(),ident(),ident()
    rule=definition(frequency='day',anchor_date='2000-01-03');normalized=admin.scalar(f"SELECT recurrence_private.normalize_completion_revision({literal(json.dumps(rule))}::jsonb)::text")
    canonical=dict(mode='after_completion',series_id=sid,series_revision=2,expected_head_id=None,restart_date='2000-01-03',rule=json.loads(normalized))
    receipt=dict(input=canonical,rule_id=r2,activation_at='2000-01-01T00:00:00+00:00',applied_head_id=rootid,retained_head=False,witness_id=oldid)
    fixture(f"""SET ROLE postgres; BEGIN;
        INSERT INTO public.recurring_series(id,user_id,state,mode,template_title,current_rule_id,generation_revision,advancing_task_id,last_generated_rule_id,last_generated_index)
            VALUES('{sid}','{A}','active','after_completion','Historical restart','{r2}',3,'{rootid}','{r2}',0);
        INSERT INTO public.recurring_rule_versions(id,user_id,series_id,version_no,mode,frequency,interval,anchor_date,date_field,timezone,generation_from,generation_until)
            VALUES('{r1}','{A}','{sid}',1,'after_completion','day',1,'1999-01-01','planned_date','UTC','1999-01-01','1999-01-03'),
                ('{r2}','{A}','{sid}',2,'after_completion','day',1,'2000-01-03','planned_date','UTC','2000-01-01',NULL);
        INSERT INTO public.tasks(id,user_id,title,status,recurring_series_id,recurrence_rule_id,recurrence_index,original_scheduled_date,original_available_at,recurrence_policy,
            keep_outstanding_override,recurrence_outcome,recurrence_revision,recurrence_calendar_anchor_date,recurrence_advanced_at,outcome_effective_at,outcome_recorded_at)
            VALUES('{oldid}','{A}','Historical witness','cancelled','{sid}','{r1}',0,'1999-01-01','1999-01-01',NULL,false,'skipped',1,'1999-01-01','1999-01-02','1999-01-02','1999-01-02');
        INSERT INTO public.tasks(id,user_id,title,planned_date,recurring_series_id,recurrence_rule_id,recurrence_index,original_scheduled_date,original_available_at,
            keep_outstanding_override,recurrence_outcome,recurrence_revision,recurrence_calendar_anchor_date)
            VALUES('{rootid}','{A}','Historical root','2000-01-03','{sid}','{r2}',0,'2000-01-03','2000-01-03',false,'pending',1,'2000-01-03');
        INSERT INTO recurrence_private.completion_restart_origins VALUES('{rootid}','{A}','{sid}','{r2}','{request}','{oldid}','2000-01-01');
        INSERT INTO recurrence_private.action_receipts(user_id,request_id,operation,series_id,task_id,request,applied_revision,affected_task_ids)
            VALUES('{A}','{request}','resume','{sid}','{rootid}',{literal(json.dumps(receipt))}::jsonb,3,ARRAY['{rootid}']::uuid[]);COMMIT;""")
    before=tasks(sid);result=resume(sid,date='2000-01-03',head=None,revision=2,request=request,rule=rule)
    assert result['created_task_id']==rootid and tasks(sid)==before
    user.execute(state('pause',sid));act('skip',rootid);error(command(sid,date='2000-01-03',rule=rule),'22023')
    passed('identical uncertain retry of a historical committed restart succeeds after its nominal date passes; fresh past-date restart remains forbidden')

    sid,tid=paused();snapshot=tasks(sid)
    error(command(sid),'42501',other);fixture(f'GRANT EXECUTE ON FUNCTION {RPC} TO anon');error(command(sid),'42501',anon);fixture(f'REVOKE EXECUTE ON FUNCTION {RPC} FROM anon')
    for kwargs,code in [({'head':None,'date':None},'22023'),({'date':'2040-02-29'},'22023'),({'head':None,'date':'2040-02-29'},'PT409'),({'rule':definition(weekdays=[1])},'22023'),({'rule':definition(mode='fixed')},'22023'),({'rule':definition(owner_id=B)},'22023')]:
        error(command(sid,**kwargs),code)
    assert tasks(sid)==snapshot
    result=resume(sid);error(command(sid),'23514');user.execute(state('end',sid));error(command(sid),'23514')
    error(f"UPDATE public.recurring_series SET state='active' WHERE id='{sid}'",'23514',admin)
    sid,tid=converted(dict(mode='fixed',frequency='month',interval=1,anchor_date='2040-01-31',date_field='planned_date',timezone='UTC',unfinished_policy='keep'))
    user.execute(state('pause',sid));error(command(sid,head=None,date='2040-01-31'),'23514')
    # The expected fixed head is NULL; state/mode still rejects before history.
    sid,tid=paused(True);error(command(sid,date='2040-02-29',rule=definition(end_date='2040-02-28')),'22023')
    result=resume(sid,date='2040-02-29',rule=definition(end_date='2040-02-29'));act('skip',result['created_task_id']);assert child(result['created_task_id']) is None
    error(command(sid,head=None,date='2040-03-31'),'23514');user.execute(state('pause',sid));resume(sid,date='2040-03-31')
    passed('explicit intent, authentication, cross-owner, mode and terminal checks hold; inclusive exhaustion requires deliberate Pause before restart')

    for kind in ['missing_pointer','handled_pointer','missing_cursor','unclosed_window','unexplained_root']:
        sid,tid=paused(kind in ['handled_pointer','missing_cursor','unclosed_window','unexplained_root'])
        if kind=='missing_pointer':fixture(f"SET ROLE postgres; UPDATE public.recurring_series SET advancing_task_id=NULL WHERE id='{sid}'")
        if kind=='handled_pointer':fixture(f"SET ROLE postgres; UPDATE public.recurring_series SET advancing_task_id='{tid}' WHERE id='{sid}'")
        if kind=='missing_cursor':fixture(f"SET ROLE postgres; UPDATE public.recurring_series SET last_generated_rule_id=NULL,last_generated_index=NULL WHERE id='{sid}'")
        if kind in ['unclosed_window','unexplained_root']:
            rid=ident();rootid=ident();fixture(f"SET ROLE postgres; INSERT INTO public.recurring_rule_versions(id,user_id,series_id,version_no,mode,frequency,interval,anchor_date,date_field,timezone,generation_from,generation_until) VALUES('{rid}','{A}','{sid}',2,'after_completion','day',1,'2040-01-31','planned_date','UTC',clock_timestamp(),{ 'NULL' if kind=='unclosed_window' else 'clock_timestamp()'}); UPDATE public.recurring_series SET current_rule_id='{rid}' WHERE id='{sid}'")
            if kind=='unexplained_root':
                fixture(f"SET ROLE postgres; INSERT INTO public.tasks(id,user_id,title,recurring_series_id,recurrence_rule_id,recurrence_index,original_scheduled_date,original_available_at,keep_outstanding_override,recurrence_outcome,recurrence_revision,recurrence_calendar_anchor_date,recurrence_advanced_at) VALUES('{rootid}','{A}','Unexplained root','{sid}','{rid}',0,'2040-01-31','2040-01-31',false,'pending',1,'2040-01-31',clock_timestamp())")
        before=tasks(sid);old=rules(sid);error(command(sid,date='2040-02-29' if series(sid)['advancing_task_id'] is None else None),'55000');assert tasks(sid)==before and rules(sid)==old
    sid,tid=paused(True);result=resume(sid,date='2040-02-29');error(f"DELETE FROM recurrence_private.completion_restart_origins WHERE task_id='{result['created_task_id']}'",'23514',admin)
    sid,tid=paused();fixture(f"INSERT INTO recurrence_private.reconciliation_turns VALUES('{sid}','{A}',clock_timestamp(),clock_timestamp())")
    marker=admin.scalar(f"SELECT to_jsonb(t) FROM recurrence_private.reconciliation_turns t WHERE series_id='{sid}'");error(command(sid),'55000');assert admin.scalar(f"SELECT to_jsonb(t) FROM recurrence_private.reconciliation_turns t WHERE series_id='{sid}'")==marker
    passed('nil or corrupted head/cursor, unclosed history, unexplained roots fail unchanged; durable origins cannot be deleted; quarantine is preserved')

    # Force complete constructor context, then malformed inserts under the new
    # actor. No production policy/trigger is disabled to make fixtures pass.
    sid,witness=paused(True);rid=ident();stamp=admin.scalar("SELECT clock_timestamp()::text")
    fixture(f"SET ROLE postgres; INSERT INTO public.recurring_rule_versions(id,user_id,series_id,version_no,mode,frequency,interval,anchor_date,date_field,timezone,generation_from) VALUES('{rid}','{A}','{sid}',2,'after_completion','month',1,'2040-01-31','planned_date','UTC','{stamp}'); UPDATE public.recurring_series SET current_rule_id='{rid}' WHERE id='{sid}'; GRANT recurrence_completion_resumer,recurrence_outcome_executor,recurrence_converter,recurrence_reconciler TO postgres WITH SET TRUE,INHERIT FALSE")
    def insert_root(tid,**changes):
        fields=dict(id=tid,user_id=A,title='Resume fixture',description='**Preserved**',planned_date='2040-02-29',due_date=None,project_position=9999,planned_position=9999,
            recurring_series_id=sid,recurrence_rule_id=rid,recurrence_index=0,original_scheduled_date='2040-02-29',original_available_at='2040-02-29T00:00Z',
            keep_outstanding_override=False,recurrence_outcome='pending',recurrence_revision=1,recurrence_calendar_anchor_date='2040-01-31')
        fields.update(changes)
        def sqlvalue(v):return 'NULL' if v is None else str(v).lower() if isinstance(v,(bool,int)) else literal(v)
        return 'INSERT INTO public.tasks('+','.join(fields)+') VALUES('+','.join(map(sqlvalue,fields.values()))+')'
    for role in ['authenticated','service_role','recurrence_outcome_executor','recurrence_reconciler','recurrence_converter']:
        connection=lab.connect(role=role,owner=A) if role in ['authenticated','service_role'] else lab.connect()
        if role not in ['authenticated','service_role']:connection.execute(f"SET request.jwt.claim.sub='{A}'");connection.execute(f'SET ROLE {role}')
        try:connection.execute(insert_root(ident()))
        except b.s.h.SqlError as failure:assert failure.state in ['42501','23514']
        else:raise AssertionError('Unauthorized root actor succeeded: '+role)
        connection.close()
    actor=lab.connect();actor.execute(f"SET request.jwt.claim.sub='{A}'");actor.execute('SET ROLE recurrence_completion_resumer')
    for changes in [dict(title='Forged'),dict(description='Wrong'),dict(due_date='2040-03-01'),dict(recurrence_index=1),dict(recurrence_calendar_anchor_date='2040-01-30'),dict(project_position='NaN'),dict(generated_from_task_id=witness),dict(planned_date=None),dict(original_available_at='2040-02-28T00:00Z'),dict(keep_outstanding_override=True)]:
        rootid=ident();actor.execute('BEGIN')
        actor.execute(f"INSERT INTO recurrence_private.completion_restart_origins VALUES('{rootid}','{A}','{sid}','{rid}','{ident()}','{witness}','{stamp}')")
        error(insert_root(rootid,**changes),'23514',actor);actor.execute('ROLLBACK')
    error(f"INSERT INTO recurrence_private.completion_restart_origins VALUES('{ident()}','{A}','{sid}','{rid}','{ident()}','{witness}','2000-01-01')",'42501',actor)
    error(insert_root(ident()),'23514',actor)
    # A forged latest witness from a later rule cannot be consumed by an older
    # current rule, even with otherwise valid owner/cursor/clock metadata.
    later_rule,later_task=ident(),ident()
    fixture(f"SET ROLE postgres; INSERT INTO public.recurring_rule_versions(id,user_id,series_id,version_no,mode,frequency,interval,anchor_date,date_field,timezone,generation_from,generation_until) VALUES('{later_rule}','{A}','{sid}',3,'after_completion','month',1,'2040-01-31','planned_date','UTC','{stamp}','{stamp}'); INSERT INTO public.tasks(id,user_id,title,status,recurring_series_id,recurrence_rule_id,recurrence_index,original_scheduled_date,original_available_at,keep_outstanding_override,recurrence_outcome,recurrence_revision,recurrence_calendar_anchor_date,recurrence_advanced_at,outcome_effective_at,outcome_recorded_at) VALUES('{later_task}','{A}','Later trusted witness','cancelled','{sid}','{later_rule}',0,'2040-03-31','2040-03-31',false,'skipped',1,'2040-01-31','2020-01-01','2020-01-01','2020-01-01'); UPDATE public.recurring_series SET last_generated_rule_id='{later_rule}',last_generated_index=0 WHERE id='{sid}'")
    before=history_snapshot(sid)
    error(f"INSERT INTO recurrence_private.completion_restart_origins VALUES('{ident()}','{A}','{sid}','{rid}','{ident()}','{later_task}','{stamp}')",'42501',actor)
    assert history_snapshot(sid)==before
    ordinary=ident();error(f"INSERT INTO public.tasks(id,user_id,title) VALUES('{ordinary}','{A}','Not a restart')",'42501',actor)
    error(f"UPDATE public.tasks SET title='Forbidden' WHERE id='{witness}'",'42501',actor);actor.close()
    fixture(f"SET ROLE postgres; UPDATE public.recurring_rule_versions SET generation_until=generation_from WHERE id='{rid}'")
    fixture('GRANT recurrence_completion_resumer,recurrence_outcome_executor,recurrence_converter,recurrence_reconciler TO postgres WITH SET FALSE,INHERIT FALSE')
    passed('all raw root actors deny; dedicated constructor rejects forged content, companion dates, slot/anchor/ordering/lineage and cannot mutate existing or one-off tasks')

    # Both A and B use the same transaction boundary at each failure stage.
    for headless in [False,True]:
        for stage in ['rule','pointer','origin','root','active','receipt']:
            if not headless and stage in ['origin','root']:continue
            sid,tid=paused(headless);old=rules(sid);before=tasks(sid);original=series(sid);sql=command(sid,date='2040-02-29' if headless else None)
            if stage=='rule':table,event,condition='public.recurring_rule_versions','INSERT',f"NEW.series_id='{sid}'"
            elif stage=='pointer':table,event,condition='public.recurring_series','UPDATE',f"NEW.id='{sid}' AND NEW.current_rule_id<>OLD.current_rule_id"
            elif stage=='origin':table,event,condition='recurrence_private.completion_restart_origins','INSERT',f"NEW.series_id='{sid}'"
            elif stage=='root':table,event,condition='public.tasks','INSERT',f"NEW.recurring_series_id='{sid}'"
            elif stage=='active':table,event,condition='public.recurring_series','UPDATE',f"NEW.id='{sid}' AND NEW.state='active'"
            else:table,event,condition='recurrence_private.action_receipts','INSERT',f"NEW.series_id='{sid}'"
            fixture(f"CREATE FUNCTION recurrence_private.fail_resume_stage() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF {condition} THEN RAISE EXCEPTION 'Injected stage failure' USING ERRCODE='P0001'; END IF; RETURN NEW; END $$; CREATE TRIGGER fail_resume_stage BEFORE {event} ON {table} FOR EACH ROW EXECUTE FUNCTION recurrence_private.fail_resume_stage()")
            error(sql,'P0001');assert series(sid)==original and rules(sid)==old and tasks(sid)==before
            assert admin.scalar(f"SELECT count(*) FROM recurrence_private.completion_restart_origins WHERE series_id='{sid}'")=='0'
            fixture(f'DROP TRIGGER fail_resume_stage ON {table}; DROP FUNCTION recurrence_private.fail_resume_stage()');user.execute(sql)
    passed('faults at rule/pointer/origin/root/Active/receipt stages roll back all effects in A and B; identical request retry then succeeds once')

    for isolation in ['READ COMMITTED','REPEATABLE READ','SERIALIZABLE']:
        for operation in ['resume','pause','end','complete','skip','restore','reschedule']:
            for first in ['resume','other']:
                sid,tid=converted();historic=None
                if operation=='restore':act('complete',tid);historic=tid;tid=child(tid)
                user.execute(state('pause',sid))
                rule=definition(frequency='day',anchor_date=task(tid)['recurrence_calendar_anchor_date'])
                starting=command(sid,rule=rule)
                competing=command(sid,rule=rule) if operation=='resume' else state(operation,sid) if operation in ['pause','end'] else reschedule(tid) if operation=='reschedule' else outcome(operation,historic or tid)
                one=lab.connect(role='authenticated',owner=A);two=lab.connect(role='authenticated',owner=A)
                one.execute(f'BEGIN ISOLATION LEVEL {isolation}');two.execute(f'BEGIN ISOLATION LEVEL {isolation}')
                one.execute(starting if first=='resume' else competing);success=False
                with concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
                    pending=pool.submit(two.execute,competing if first=='resume' else starting);lab.blocked(two,one);one.execute('COMMIT')
                    try:pending.result(timeout=10);success=True
                    except b.s.h.SqlError as failure:assert failure.state in ('PT409','40001')
                    else:assert first=='other' and operation in ['pause','reschedule']
                two.execute('COMMIT' if success else 'ROLLBACK');one.close();two.close()
                assert len(rules(sid))<=2 and admin.scalar(f"SELECT count(*) FROM recurrence_private.completion_restart_origins WHERE series_id='{sid}'")=='0'
                if operation in ['complete','skip'] and first=='other':
                    assert series(sid)['advancing_task_id'] is None and len(rules(sid))==1 and not child(tid)
                    # Reusing the losing A intent must still not become B.
                    error(starting,'PT409');resume(sid,date='2040-02-29',rule=definition())
                if operation=='reschedule' and first=='other':assert task(tid)['planned_date']=='2040-03-03'
    passed('A versus Resume/Pause/End/Complete/Skip/Restore/Reschedule in both observed orders and all isolation levels: stale retained-head requests never manufacture restart roots')

    for isolation in ['READ COMMITTED','REPEATABLE READ','SERIALIZABLE']:
        for operation in ['complete','restore','reschedule','pause','end']:
            for first in ['resume','other']:
                sid,tid=paused(True)
                if operation in ['complete','reschedule']:act('restore',tid)
                starting=command(sid,date='2040-02-29')
                competing=state(operation,sid) if operation in ['pause','end'] else reschedule(tid) if operation=='reschedule' else outcome(operation,tid)
                one=lab.connect(role='authenticated',owner=A);two=lab.connect(role='authenticated',owner=A)
                one.execute(f'BEGIN ISOLATION LEVEL {isolation}');two.execute(f'BEGIN ISOLATION LEVEL {isolation}')
                one.execute(starting if first=='resume' else competing);success=False
                with concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
                    pending=pool.submit(two.execute,competing if first=='resume' else starting);lab.blocked(two,one);one.execute('COMMIT')
                    try:pending.result(timeout=10);success=True
                    except b.s.h.SqlError as failure:assert failure.state in ('PT409','40001')
                    else:assert first=='other' and operation in ['pause','reschedule']
                two.execute('COMMIT' if success else 'ROLLBACK');one.close();two.close()
                roots=int(admin.scalar(f"SELECT count(*) FROM recurrence_private.completion_restart_origins WHERE series_id='{sid}'"));assert roots<=1 and not child(tid)
                if first=='resume':assert roots==1 and series(sid)['advancing_task_id']!=tid
                elif operation not in ['pause','reschedule']:assert roots==0
    passed('headless restart versus historical Complete/Restore/reschedule and Pause/End at all isolation levels never promotes history or duplicates a root')

    for first in ['resume','other']:
        sid,tid=paused(True);one=lab.connect(role='authenticated',owner=A);two=lab.connect(role='authenticated',owner=A)
        sql=command(sid,date='2040-02-29');second=command(sid,date='2040-02-29');one.execute('BEGIN');one.execute(sql if first=='resume' else second)
        with concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
            pending=pool.submit(two.execute,second if first=='resume' else sql);lab.blocked(two,one);one.execute('COMMIT')
            try:pending.result(timeout=10)
            except b.s.h.SqlError as failure:assert failure.state in ('PT409','40001')
            else:raise AssertionError('Distinct stale restart request succeeded')
        one.close();two.close();assert admin.scalar(f"SELECT count(*) FROM recurrence_private.completion_restart_origins WHERE series_id='{sid}'")=='1'
    sid,tid=paused(True);sql=command(sid,date='2040-02-29');one=lab.connect(role='authenticated',owner=A);two=lab.connect(role='authenticated',owner=A);one.execute('BEGIN');first=json.loads(one.scalar(sql))
    with concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
        pending=pool.submit(two.scalar,sql);lab.blocked(two,one);one.execute('COMMIT');assert json.loads(pending.result(timeout=10))['created_task_id']==first['created_task_id']
    one.close();two.close();assert len(tasks(sid))==2
    # An edit waiting behind Resume uses the old coordination token and fails.
    sid,tid=paused();editing=edit(sid);error(editing,'23514');one=lab.connect(role='authenticated',owner=A);two=lab.connect(role='authenticated',owner=A);one.execute('BEGIN');one.execute(command(sid))
    with concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
        pending=pool.submit(two.execute,editing);lab.blocked(two,one);one.execute('COMMIT')
        try:pending.result(timeout=10)
        except b.s.h.SqlError as failure:assert failure.state in ('PT409','40001')
        else:raise AssertionError('Stale edit succeeded')
    one.close();two.close();user.execute(edit(sid))
    worker=lab.connect();worker.execute('SET ROLE recurrence_test_job');worker.execute('SELECT recurrence_private.run_reconciliation_batch(100,32)');worker.close()
    for headless in [False,True]:
        for first in ['resume','worker']:
            sid,tid=paused(headless);before=tasks(sid);owner=lab.connect(role='authenticated',owner=A);worker=lab.connect();worker.execute('SET ROLE recurrence_test_job');owner.execute('BEGIN');worker.execute('BEGIN')
            if first=='resume':owner.execute(command(sid,date='2040-02-29' if headless else None));worker.execute('SELECT recurrence_private.run_reconciliation_batch(100,32)')
            else:worker.execute('SELECT recurrence_private.run_reconciliation_batch(100,32)');owner.execute(command(sid,date='2040-02-29' if headless else None))
            worker.execute('COMMIT');owner.execute('COMMIT');owner.close();worker.close()
            assert len(tasks(sid))==len(before)+(1 if headless else 0)
            assert all(task(t['id'])==t for t in before)
    passed('B distinct requests create one root, concurrent identical requests share it; paused edits deny and stale post-Resume edits conflict; healthy completion heads have no worker generation')

    for isolation in ['READ COMMITTED','REPEATABLE READ','SERIALIZABLE']:
        for first in ['resume','delete']:
            sid,tid=paused(True);pid,childid=ident(),ident()
            fixture(f"SET ROLE postgres; INSERT INTO public.projects(id,user_id,name) VALUES('{pid}','{A}','Resume project'); INSERT INTO public.projects(id,user_id,name,parent_project_id) VALUES('{childid}','{A}','Child','{pid}'); UPDATE public.tasks SET project_id='{pid}' WHERE id='{tid}'; UPDATE public.recurring_series SET template_project_id='{pid}' WHERE id='{sid}'")
            starting=command(sid,date='2040-02-29');deleting=f"SELECT public.delete_project('{pid}')"
            one=lab.connect(role='authenticated',owner=A);two=lab.connect(role='authenticated',owner=A);one.execute(f'BEGIN ISOLATION LEVEL {isolation}');two.execute(f'BEGIN ISOLATION LEVEL {isolation}')
            one.execute(starting if first=='resume' else deleting)
            with concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
                pending=pool.submit(two.execute,deleting if first=='resume' else starting);lab.blocked(two,one);one.execute('COMMIT')
                try:pending.result(timeout=10)
                except b.s.h.SqlError as failure:
                    assert failure.state in ('PT409','40001') or (first=='resume' and isolation!='READ COMMITTED' and failure.state=='23503'),(isolation,first,failure.state,str(failure))
                    two.execute('ROLLBACK')
                    if first=='resume':
                        # RESTRICT can reject deletion of a new root unseen by
                        # the older snapshot. The failed RPC must undo promotion
                        # and assignment changes too, before a fresh transaction.
                        assert row('public.projects',childid)['parent_project_id']==pid
                        assert all(t['project_id']==pid for t in tasks(sid)) and series(sid)['template_project_id']==pid
                        assert len(tasks(sid))==2 and len(rules(sid))==2
                    else:
                        assert admin.scalar(f"SELECT count(*) FROM public.projects WHERE id='{pid}'")=='0'
                        assert len(tasks(sid))==1 and len(rules(sid))==1
                    # Explicit fresh transaction after the verified rollback.
                    user.execute(deleting if first=='resume' else command(sid,date='2040-02-29'))
                else:two.execute('COMMIT')
            one.close();two.close()
            assert all(t['project_id'] is None for t in tasks(sid)) and series(sid)['template_project_id'] is None and row('public.projects',childid)['parent_project_id'] is None
    passed('project deletion and new-root Resume in both observed orders at all isolation levels preserve Inbox/template semantics and child promotion')

    # Real lock failures under the final wrapper, not injected SQLSTATEs.
    for deadline,code in [(False,'55P03'),(True,'57014')]:
        sid,tid=paused(True);before=series(sid);old=rules(sid);original=tasks(sid);sql=command(sid,date='2040-02-29')
        blocker=lab.connect();blocker.execute('BEGIN');blocker.execute(f"SELECT id FROM public.recurring_series WHERE id='{sid}' FOR UPDATE")
        contender=lab.connect(role='authenticated',owner=A)
        if deadline:contender.execute("SET statement_timeout='100ms'")
        error(sql,code,contender);blocker.execute('ROLLBACK');blocker.close();contender.close()
        assert series(sid)==before and rules(sid)==old and tasks(sid)==original
        assert admin.scalar(f"SELECT count(*) FROM recurrence_private.completion_restart_origins WHERE series_id='{sid}'")=='0'
        user.execute(sql)
    # Controlled cycle: first has already resumed S1 and waits for S2; second
    # holds S2 and waits for S1. Either deadlock victim must roll back fully.
    s1,t1=paused(True);s2,t2=paused(True);request1,request2=ident(),ident()
    start=command(s1,date='2040-02-29',request=request1);rival=command(s1,date='2040-02-29',request=request2)
    one=lab.connect(role='authenticated',owner=A);two=lab.connect(role='authenticated',owner=A)
    one.execute('BEGIN');two.execute('BEGIN');one.execute(start)
    two.execute(state('pause',s2))  # An authorized Paused no-op retains the S2 lock.
    with concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
        pending=pool.submit(two.execute,rival);lab.blocked(two,one)
        try:one.execute(command(s2,date='2040-02-29'))
        except b.s.h.SqlError as failure:
            assert failure.state=='40P01';one.execute('ROLLBACK');pending.result(timeout=10);two.execute('COMMIT');victim=request1
        else:
            try:pending.result(timeout=10)
            except b.s.h.SqlError as failure:assert failure.state=='40P01'
            else:raise AssertionError('Expected real deadlock victim')
            two.execute('ROLLBACK');one.execute('COMMIT');victim=request2
    one.close();two.close()
    assert admin.scalar(f"SELECT count(*) FROM recurrence_private.action_receipts WHERE user_id='{A}' AND request_id='{victim}'")=='0'
    assert admin.scalar(f"SELECT count(*) FROM recurrence_private.completion_restart_origins WHERE series_id='{s1}'")=='1'
    assert len(tasks(s1))==2 and len(rules(s1))==2
    assert len(tasks(s2))==(1 if victim==request1 else 2) and len(rules(s2))==(1 if victim==request1 else 2)
    passed('actual lock timeout, caller statement deadline and controlled deadlock roll back partial effects; unchanged same-ID lock-failure retry succeeds')

    legacy_start=len(checks)
    ordinary=ident();user.execute(f"INSERT INTO public.tasks(id,user_id,title) VALUES('{ordinary}','{A}','Legacy one-off')")
    user.execute(f"UPDATE public.tasks SET title='Content',description='**Safe**',planned_date='2040-02-01',due_date='2040-02-02',project_position=2048,planned_position=4096,is_done=true,status='done' WHERE id='{ordinary}'")
    assert task(ordinary)['completed_at'] is not None
    assert other.scalar(f"WITH changed AS (UPDATE public.tasks SET title='Wrong' WHERE id='{ordinary}' RETURNING id) SELECT count(*) FROM changed")=='0'
    assert task(ordinary)['title']=='Content' and other.scalar(f"SELECT count(*) FROM public.tasks WHERE id='{ordinary}'")=='0'
    assert other.scalar(f"WITH removed AS (DELETE FROM public.tasks WHERE id='{ordinary}' RETURNING id) SELECT count(*) FROM removed")=='0'
    error(f"INSERT INTO public.tasks(user_id,title) VALUES('{B}','Forbidden')")
    error('TRUNCATE public.tasks');user.execute(f"UPDATE public.tasks SET is_done=false,status='todo' WHERE id='{ordinary}'");assert task(ordinary)['completed_at'] is None
    user.execute(f"DELETE FROM public.tasks WHERE id='{ordinary}'")
    passed('FINAL STACK: one-off content/CRUD/completed_at/restore/dates/order, cross-account zero-row writes and whole-table denial')

    sid,tid=converted();act('skip',tid);feb=child(tid);assert task(feb)['original_scheduled_date']=='2040-02-29'
    rule=definition(interval=2,anchor_date='2040-01-31',date_field='due_date')
    edited=json.loads(user.scalar(f"SELECT public.revise_completion_recurring_rule('{sid}','{ident()}',{series(sid)['generation_revision']},{literal(json.dumps(rule))}::jsonb)"))
    act('skip',feb);april=task(child(feb));assert april['original_scheduled_date']=='2040-04-30' and april['planned_date'] is None and april['due_date']=='2040-04-30'
    act('complete',april['id']);nextid=child(april['id']);act('restore',april['id']);act('complete',april['id']);assert child(april['id'])==nextid
    user.execute(reschedule(nextid));user.execute(state('pause',sid));user.execute(state('end',sid));error(command(sid),'23514')
    sid,tid=converted(dict(mode='fixed',frequency='month',interval=1,anchor_date='2040-01-31',date_field='planned_date',timezone='UTC',unfinished_policy='replace'))
    root=task(tid);act('complete',tid);act('restore',tid);assert task(tid)['keep_outstanding_override']==root['keep_outstanding_override']
    user.execute(f"SELECT public.revise_recurring_rule('{sid}','{ident()}',{series(sid)['generation_revision']},'2040-02-29',{literal(json.dumps(dict(mode='fixed',frequency='month',interval=1,anchor_date='2040-01-31',date_field='due_date',timezone='UTC',unfinished_policy='keep')))}::jsonb)")
    user.execute(state('pause',sid));fixed_rule=dict(mode='fixed',frequency='month',interval=1,anchor_date='2040-01-31',date_field='planned_date',timezone='UTC',unfinished_policy='keep')
    json.loads(user.scalar(f"SELECT public.resume_recurring_series('{sid}','{ident()}',{series(sid)['generation_revision']},'2040-03-31',{literal(json.dumps(fixed_rule))}::jsonb)"))
    assert len(tasks(sid))==1 and task(tid)['recurrence_rule_id']==root['recurrence_rule_id']
    act('skip',tid);assert not child(tid)
    passed('FINAL STACK: conversion, fixed/completion outcomes and edits, sticky history, rescheduling, Pause/End and unchanged fixed Resume')

    cohorts=[]
    for owner,policy in [(A,'keep'),(A,'replace'),(B,'keep')]:
        sid,rid,tid=ident(),ident(),ident();cohorts.append((sid,rid,tid,owner,policy))
        fixture(f"""SET ROLE postgres; BEGIN;
            INSERT INTO public.recurring_series(id,user_id,state,mode,template_title,current_rule_id,generation_revision,last_generated_rule_id,last_generated_index)
                VALUES('{sid}','{owner}','paused','fixed','Final historical window','{rid}',1,'{rid}',0);
            INSERT INTO public.recurring_rule_versions(id,user_id,series_id,version_no,mode,frequency,interval,anchor_date,end_date,date_field,timezone,unfinished_policy,generation_from,generation_until)
                VALUES('{rid}','{owner}','{sid}',1,'fixed','day',1,'2000-01-01','2000-01-10','planned_date','UTC','{policy}','2000-01-01','2000-01-05');
            INSERT INTO public.tasks(id,user_id,title,planned_date,recurring_series_id,recurrence_rule_id,recurrence_index,original_scheduled_date,original_available_at,
                original_expires_on,original_expires_at,recurrence_policy,keep_outstanding_override,recurrence_outcome,recurrence_revision,recurrence_calendar_anchor_date)
                VALUES('{tid}','{owner}','Imported historical slot','2000-01-01','{sid}','{rid}',0,'2000-01-01','2000-01-01',
                CASE WHEN '{policy}'='replace' THEN DATE '2000-01-02' END,CASE WHEN '{policy}'='replace' THEN TIMESTAMPTZ '2000-01-02' END,'{policy}',false,'pending',1,'2000-01-01');COMMIT;""")
    user.execute('SELECT public.catch_up_recurring_tasks(100,32)')
    assert len(tasks(cohorts[2][0]))==1
    for sid,rid,tid,owner,policy in cohorts[:2]:
        items=tasks(sid);assert len(items)==4 and all(t['recurrence_rule_id']==rid for t in items)
        assert all(t['recurrence_outcome']==('missed' if policy=='replace' else 'pending') and not t['is_done'] and t['completed_at'] is None for t in items)
    worker=lab.connect();worker.execute('SET ROLE recurrence_test_job');worker.execute('SELECT recurrence_private.run_reconciliation_batch(100,32)');worker.close()
    assert len(tasks(cohorts[2][0]))==4
    before=tasks(cohorts[0][0]);user.execute('SELECT public.catch_up_recurring_tasks(100,32)');assert tasks(cohorts[0][0])==before
    passed('FINAL STACK: owner/private-worker closed fixed windows, frozen Missed versus Keep, honest quarantine and repeated catch-up uniqueness under the final guard')

    # Reuse all Phase 1 golden assertions after the complete stack is installed.
    js="import {pathToFileURL} from 'node:url';const g=await import(pathToFileURL(process.cwd()+'/src/app/features/tasks/recurrence/recurrence-date.golden.ts'));console.log(JSON.stringify({fixed:g.fixedGoldenCases,completion:g.completionGoldenCases}));"
    vectors=json.loads(subprocess.run([node,'--input-type=module','-'],input=js,cwd=ROOT,text=True,encoding='utf-8',capture_output=True,check=True).stdout)
    for case in vectors['fixed']:
        r=case['rule'];days='NULL' if 'weekdays' not in r else 'ARRAY['+','.join(map(str,r['weekdays']))+']::smallint[]';end='NULL' if not r.get('endDate') else literal(r['endDate'])+'::date'
        actual=admin.scalar(f"SELECT coalesce(recurrence_private.fixed_slot_date('{r['anchorDate']}','{r['frequency']}',{r['interval']},{days},{case['index']},{end})::text,'null')");assert actual==(case['date'] or 'null'),case['name']
    for case in vectors['completion']:
        r,event=case['rule'],case['event'];record=dict(mode='after_completion',frequency=r['frequency'],interval=r['interval'],end_date=r.get('endDate'))
        if event['kind']=='completed':base=f"(TIMESTAMPTZ {literal(event['completedAt'])} AT TIME ZONE {literal(r['timeZone'])})::date";anchor=base
        else:base=f"DATE '{event['expectedDate']}'";anchor=f"DATE '{event['calendarAnchorDate']}'"
        actual=admin.scalar(f"SELECT coalesce(recurrence_private.completion_successor_date(jsonb_populate_record(NULL::public.recurring_rule_versions,{literal(json.dumps(record))}::jsonb),{base},{anchor})::text,'null')");assert actual==(case['date'] or 'null'),case['name']
    assert len(vectors['fixed'])==22 and len(vectors['completion'])==11
    passed('FINAL STACK: all 22 fixed and 11 completion calendar goldens agree with the shared Phase 1 contracts after final installation')

    # Multiple roots are present throughout A's graph. Both lock orders must
    # cascade all certificates without requiring temporary receipts to exist.
    for isolation in ['READ COMMITTED','REPEATABLE READ','SERIALIZABLE']:
        for first in ['resume','cleanup']:
            fixture(f"INSERT INTO auth.users VALUES('{A}') ON CONFLICT DO NOTHING")
            sid,tid=paused(True);r=resume(sid,date='2040-02-29');user.execute(state('pause',sid));act('skip',r['created_task_id']);resume(sid,date='2040-03-31');user.execute(state('pause',sid))
            one=lab.connect(role='authenticated',owner=A);two=lab.connect();one.execute(f'BEGIN ISOLATION LEVEL {isolation}');two.execute(f'BEGIN ISOLATION LEVEL {isolation}');starting=command(sid);deleting=f"DELETE FROM auth.users WHERE id='{A}'"
            a,d,sql1,sql2=(one,two,starting,deleting) if first=='resume' else (two,one,deleting,starting);a.execute(sql1)
            with concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
                pending=pool.submit(d.execute,sql2);lab.blocked(d,a);a.execute('COMMIT')
                try:pending.result(timeout=10)
                except b.s.h.SqlError as failure:
                    assert failure.state in (['42501','40001'] if first=='cleanup' else ['40001'])
                    d.execute('ROLLBACK')
                    if first=='resume':admin.execute(deleting)
                else:assert first=='resume';d.execute('COMMIT')
            one.close();two.close()
            for table in ['public.tasks','public.recurring_series','public.recurring_rule_versions','recurrence_private.action_receipts','recurrence_private.completion_restart_origins','recurrence_private.generation_progress','recurrence_private.reconciliation_turns']:
                assert admin.scalar(f"SELECT count(*) FROM {table} WHERE user_id='{A}'")=='0'
    assert admin.scalar(f"SELECT count(*) FROM auth.users WHERE id='{B}'")=='1' and len(tasks(cohorts[2][0]))==4
    passed('FINAL STACK: Auth cleanup versus Resume in both observed orders at all isolation levels removes multiple roots, permanent origins and all owned history while preserving B')
    fixture('REVOKE EXECUTE ON FUNCTION '+','.join(signatures)+' FROM authenticated; GRANT recurrence_test_job TO postgres WITH SET FALSE,INHERIT FALSE')
    return dict(postgres=lab.version,mode=mode,resume_checks=checks[:legacy_start],final_stack_legacy_checks=checks[legacy_start:],prior=prior)


def main():
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('--node',default='node');parser.add_argument('--image',default='public.ecr.aws/supabase/postgres:17.11.0.004');parser.add_argument('--mode',choices=['final','incremental'],default='final');parser.add_argument('--report',type=pathlib.Path)
    args=parser.parse_args();lab=b.s.SchemaLab(args.image)
    try:
        lab.start();report=run(lab,args.node,args.mode)
        if args.report:args.report.parent.mkdir(parents=True,exist_ok=True);args.report.write_text(json.dumps(report,indent=2)+'\n',encoding='utf-8')
        print(f"PASS: {len(report['resume_checks'])} Resume groups and {len(report['final_stack_legacy_checks'])} final-schema legacy groups; mode={args.mode}",flush=True)
    finally:lab.stop()

if __name__=='__main__':main()
