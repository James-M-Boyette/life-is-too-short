"""Bounded reconciliation tests: disposable PostgreSQL only, no hosted access."""
import argparse
import concurrent.futures
import importlib.util
import json
import pathlib
import sys
import time
import uuid

sys.dont_write_bytecode=True
ROOT=pathlib.Path(__file__).resolve().parents[1]
spec=importlib.util.spec_from_file_location('reschedule_tests',ROOT/'scripts/test-recurring-rescheduling.py')
r=importlib.util.module_from_spec(spec); spec.loader.exec_module(r)
MIGRATION=ROOT/'supabase/migrations/20261203040000_add_recurring_task_reconciliation.sql'
A,B=r.A,r.B
OWNER_RPC='public.catch_up_recurring_tasks(integer,integer)'
WORKER_RPC='recurrence_private.run_reconciliation_batch(integer,integer)'


def run(lab,node):
    prior=r.run(lab,node)
    for connection in lab.connections:
        if connection is not lab.admin: connection.close()
    admin=lab.connect(); admin.execute('SET statement_timeout=\'30s\'')
    result=lab.raw('hierarchy',MIGRATION.read_text(),check=False)
    assert result.returncode==0,result.stdout
    checks=[]
    def passed(name): checks.append(name); print('PASS: '+name,flush=True)
    def ident(): return str(uuid.uuid4())
    def fixture(sql):
        if sql.lstrip().startswith(('INSERT','UPDATE','DELETE','BEGIN;')): sql='SET ROLE postgres; '+sql
        result=lab.docker('exec','-i',lab.container,'psql','-XqAt','-v','ON_ERROR_STOP=1','-U','fixture_admin','-d','hierarchy',input=sql,check=False)
        assert result.returncode==0,result.stdout
        return result.stdout.strip()
    def error(sql,state='42501',connection=None): return r.o.c.s.h.expect_error(connection or user,sql,state)
    def row(table,key): return json.loads(admin.scalar(f"SELECT to_jsonb(t) FROM {table} t WHERE id='{key}'"))
    def audit(sid):
        return json.loads(admin.scalar(f"SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY recurrence_rule_id,recurrence_index),'[]') FROM public.tasks t WHERE recurring_series_id='{sid}'"))
    fixture(f"INSERT INTO auth.users VALUES ('{A}') ON CONFLICT DO NOTHING")
    user=lab.connect(role='authenticated',owner=A); other=lab.connect(role='authenticated',owner=B)
    anonymous=lab.connect(role='anon'); anonymous.execute("SET request.jwt.claim.sub=''")
    for role in ['anon','authenticated','service_role']:
        for function in [OWNER_RPC,WORKER_RPC,'recurrence_private.reconcile_batch(uuid,integer,integer)','recurrence_private.reconciliation_boundary(date,text)']:
            assert admin.scalar(f"SELECT NOT has_function_privilege('{role}','{function}','EXECUTE')")=='t'
        assert admin.scalar(f"SELECT NOT pg_has_role('{role}','recurrence_reconciler','SET') AND NOT pg_has_role('{role}','recurrence_reconciler','USAGE')")=='t'
    assert admin.scalar("SELECT NOT rolcanlogin AND NOT rolbypassrls AND NOT rolsuper FROM pg_roles WHERE rolname='recurrence_reconciler'")=='t'
    assert admin.scalar("SELECT NOT has_column_privilege('recurrence_reconciler','public.tasks','title','UPDATE') AND NOT has_column_privilege('recurrence_reconciler','public.tasks','keep_outstanding_override','UPDATE') AND NOT has_table_privilege('recurrence_reconciler','public.tasks','DELETE')")=='t'
    fixture(f"CREATE ROLE recurrence_test_job NOLOGIN; GRANT USAGE ON SCHEMA recurrence_private TO recurrence_test_job; GRANT EXECUTE ON FUNCTION {WORKER_RPC} TO recurrence_test_job; GRANT EXECUTE ON FUNCTION {OWNER_RPC} TO authenticated; GRANT recurrence_test_job TO postgres WITH SET TRUE,INHERIT FALSE")
    worker=lab.connect(); worker.execute('SET ROLE recurrence_test_job'); worker.execute("SET request.jwt.claim.sub=''")
    error("SELECT * FROM public.tasks",connection=worker)
    error("SELECT * FROM recurrence_private.generation_progress")
    error("SELECT * FROM recurrence_private.reconciliation_budgets")
    assert admin.scalar("SELECT NOT pg_has_role('recurrence_test_job','recurrence_reconciler','SET') AND NOT pg_has_role('recurrence_test_job','recurrence_reconciler','USAGE')")=='t'
    passed('non-superuser installation; closed client/private access, no helper membership, bounded worker entry without JWT or direct task powers')

    # Synthetic trusted historical fixtures model closed-app elapsed time without
    # exposing a caller-controlled clock in either production entry point.
    def series(anchor='2000-01-01',frequency='day',step=1,days=None,policy='replace',ending='2000-01-05',zone='UTC',field='planned_date',owner=A,state='active',generation_from=None):
        sid,rid,tid=ident(),ident(),ident()
        weekdays='NULL' if days is None else 'ARRAY['+','.join(map(str,days))+']::smallint[]'
        end='NULL' if ending is None else f"DATE '{ending}'"
        start=generation_from or anchor+'T00:00:00Z'
        fixture(f"""BEGIN;
            INSERT INTO public.recurring_series(id,user_id,state,mode,template_title,template_description,current_rule_id,generation_revision,last_generated_rule_id,last_generated_index)
                VALUES('{sid}','{owner}','{state}','fixed','Generated','**Synthetic**','{rid}',1,'{rid}',0);
            INSERT INTO public.recurring_rule_versions(id,user_id,series_id,version_no,mode,frequency,interval,weekdays,anchor_date,end_date,date_field,timezone,unfinished_policy,generation_from)
                VALUES('{rid}','{owner}','{sid}',1,'fixed','{frequency}',{step},{weekdays},'{anchor}',{end},'{field}','{zone}','{policy}','{start}');
            INSERT INTO public.tasks(id,user_id,title,recurring_series_id,recurrence_rule_id,recurrence_index,original_scheduled_date,original_available_at,
                original_expires_on,original_expires_at,recurrence_policy,keep_outstanding_override,recurrence_outcome,recurrence_revision,recurrence_calendar_anchor_date,planned_date,due_date)
                SELECT '{tid}','{owner}','Imported','{sid}','{rid}',0,'{anchor}',recurrence_private.resolve_boundary('{anchor}','{zone}'),
                    CASE WHEN '{policy}'='replace' THEN n.scheduled_date END,CASE WHEN '{policy}'='replace' THEN n.available_at END,
                    '{policy}',false,'pending',1,'{anchor}',CASE WHEN '{field}'='planned_date' THEN DATE '{anchor}' END,CASE WHEN '{field}'='due_date' THEN DATE '{anchor}' END
                FROM (SELECT 1) dummy LEFT JOIN LATERAL recurrence_private.next_conversion_slot((SELECT t FROM public.recurring_rule_versions t WHERE t.id='{rid}'),'{start}') n ON true;
            COMMIT;""")
        return sid,rid,tid
    def batch(limit=100,scope=user,series_limit=32):
        fn=WORKER_RPC.split('(')[0] if scope is worker else OWNER_RPC.split('(')[0]
        return json.loads(scope.scalar(f'SELECT {fn}({limit},{series_limit})'))
    def drain(scope=user,limit=100,max_batches=100):
        results=[]
        for _ in range(max_batches):
            result=batch(limit,scope); results.append(result)
            assert result['processed_slots']<=limit and len(result['affected_task_ids'])<=limit
            if not result['catch_up_required']: return results
        raise AssertionError('Bounded test fixture did not drain')
    def version(tid):
        return admin.scalar(f"SELECT t.recurrence_revision||','||s.generation_revision FROM public.tasks t JOIN public.recurring_series s ON s.id=t.recurring_series_id WHERE t.id='{tid}'").split(',')
    def action(op,tid,v=None):
        v=v or version(tid)
        if op=='reschedule': return f"SELECT public.reschedule_recurring_occurrence('{tid}','{ident()}',{v[0]},{v[1]},'planned_date','2040-02-01',true)"
        return f"SELECT public.{op}_recurring_occurrence('{tid}','{ident()}',{v[0]},{v[1]})"
    # Re-run conversion after installation: invoker-trigger dependencies must
    # preserve the existing conversion role as well as the new worker.
    fixture(f'GRANT EXECUTE ON FUNCTION {r.o.c.RPC} TO authenticated')
    one_off=ident(); admin.execute(f"INSERT INTO public.tasks(id,user_id,title) VALUES('{one_off}','{A}','Conversion after reconciliation install')")
    stamp=admin.scalar(f"SELECT updated_at::text FROM public.tasks WHERE id='{one_off}'")
    definition=json.dumps(dict(mode='fixed',frequency='day',interval=1,anchor_date='2040-01-01',date_field='planned_date',timezone='UTC',unfinished_policy='replace'))
    user.execute(f"SELECT public.convert_task_to_recurring('{one_off}','{ident()}','{stamp}',{r.o.c.literal(definition)}::jsonb)")

    signatures=[r.RPC]+[f'public.{op}_recurring_occurrence(uuid,uuid,bigint,bigint)' for op in ['complete','skip','restore']]
    fixture(f"GRANT EXECUTE ON FUNCTION {','.join(signatures)} TO authenticated")

    cases=[('2000-01-01','day',1,None,'2000-01-05',['2000-01-01','2000-01-02','2000-01-03','2000-01-04','2000-01-05']),
        ('2000-01-03','week',2,[1,3],'2000-01-19',['2000-01-03','2000-01-05','2000-01-17','2000-01-19']),
        ('2000-01-31','month',1,None,'2000-04-30',['2000-01-31','2000-02-29','2000-03-31','2000-04-30']),
        ('2000-02-29','year',1,None,'2004-02-29',['2000-02-29','2001-02-28','2002-02-28','2003-02-28','2004-02-29'])]
    for anchor,freq,step,days,end,expected in cases:
        sid,rid,tid=series(anchor,freq,step,days,ending=end); drain()
        rows=audit(sid); assert [t['original_scheduled_date'] for t in rows]==expected
        assert [t['recurrence_index'] for t in rows]==list(range(len(expected)))
        for t in rows[:-1]:
            assert t['recurrence_outcome']=='missed' and not t['is_done'] and t['completed_at'] is None
            assert t['outcome_effective_at']==t['original_expires_at'] and t['outcome_recorded_at']>=t['original_expires_at']
        assert rows[-1]['recurrence_outcome']=='pending' and rows[-1]['original_expires_at'] is None
        before=audit(sid); assert batch()['processed_slots']==0 and audit(sid)==before
    passed('installed Daily/alternating selected weekdays/Monthly/Yearly generation clamps correctly, records Missed at frozen expiry and preserves final pending slots idempotently')

    sid,rid,tid=series(anchor='2000-03-11',ending='2000-03-14',zone='America/New_York',field='due_date')
    drain(); rows=audit(sid)
    assert all(t['planned_date'] is None and t['due_date']==t['original_scheduled_date'] and t['due_at'] is None for t in rows)
    assert admin.scalar(f"SELECT bool_and(original_available_at=recurrence_private.resolve_boundary(original_scheduled_date,'America/New_York')) FROM public.tasks WHERE recurring_series_id='{sid}'")=='t'
    assert admin.scalar("SELECT recurrence_private.resolve_boundary('2024-03-11','America/New_York')-recurrence_private.resolve_boundary('2024-03-10','America/New_York')=interval '23 hours'")=='t'
    passed('original IANA-zone boundaries and selected Due-only date field preserved across DST; no companion dates invented')

    assert admin.scalar("SELECT recurrence_private.replace_expired('replace',false,'2000-01-02T00:00Z','2000-01-02T00:00Z')")=='t'
    # No automatic chains for completion-based overdue heads.
    completion_id=ident(); admin.execute(f"INSERT INTO public.tasks(id,user_id,title) VALUES('{completion_id}','{A}','Completion head')")
    stamp=admin.scalar(f"SELECT updated_at::text FROM public.tasks WHERE id='{completion_id}'")
    definition=json.dumps(dict(mode='after_completion',frequency='month',interval=1,anchor_date='2000-01-31',date_field='planned_date',timezone='UTC',unfinished_policy=None))
    user.execute(f"SELECT public.convert_task_to_recurring('{completion_id}','{ident()}','{stamp}',{r.o.c.literal(definition)}::jsonb)")
    before=row('public.tasks',completion_id); drain(); assert row('public.tasks',completion_id)==before
    assert len(audit(before['recurring_series_id']))==1
    passed('exact expiry comparison is inclusive; overdue completion-based heads never auto-expire or create Missed chains')

    sid,rid,tid=series(policy='keep'); drain(); assert all(t['recurrence_outcome']=='pending' for t in audit(sid))
    protected,rid,tid=series(); fixture(f"UPDATE public.tasks SET keep_outstanding_override=true WHERE id='{tid}'")
    user.execute(action('reschedule',tid))
    drain(); assert row('public.tasks',tid)['recurrence_outcome']=='pending' and row('public.tasks',tid)['keep_outstanding_override']
    # Restored expired task receives Keep through the actual lifecycle RPC.
    restored,rid,tid=series(); fixture(f"UPDATE public.tasks SET recurrence_outcome='completed',is_done=true,status='done',outcome_effective_at=statement_timestamp(),outcome_recorded_at=statement_timestamp() WHERE id='{tid}'")
    user.execute(action('restore',tid)); drain(); assert row('public.tasks',tid)['recurrence_outcome']=='pending' and row('public.tasks',tid)['keep_outstanding_override']
    passed('Keep policy, rescheduled sticky Keep and actual Restore protect old obligations while later fixed slots still generate')

    for state in ['paused','ended']:
        sid,rid,tid=series(state=state); drain(); rows=audit(sid)
        assert len(rows)==1 and rows[0]['recurrence_outcome']=='missed'
    sid,old,tid=series(); new=ident()
    fixture(f"""BEGIN; UPDATE public.recurring_rule_versions SET generation_until='2000-01-03T00:00Z' WHERE id='{old}';
        INSERT INTO public.recurring_rule_versions(id,user_id,series_id,version_no,mode,frequency,interval,anchor_date,end_date,date_field,timezone,unfinished_policy,generation_from)
            VALUES('{new}','{A}','{sid}',2,'fixed','day',1,'2000-01-01','2000-01-05','due_date','UTC','keep','2000-01-02T00:00Z');
        UPDATE public.recurring_series SET current_rule_id='{new}' WHERE id='{sid}'; COMMIT;""")
    drain(); rows=audit(sid)
    assert len([t for t in rows if t['original_scheduled_date']=='2000-01-02'])==2
    assert len([t for t in rows if t['recurrence_rule_id']==old])==2
    assert row('public.tasks',tid)['recurrence_outcome']=='missed'
    passed('paused/ended and historical originating rules expire independently; distinct rule slots may share dates without rewriting old provenance')

    sid,rid,tid=series(anchor='1990-01-01',ending='2000-01-01',generation_from='1999-12-29T12:00Z')
    drain(); rows=audit(sid)
    assert [t['original_scheduled_date'] for t in rows]==['1990-01-01','1999-12-30','1999-12-31','2000-01-01']
    assert rows[1]['recurrence_index']>3000
    sid,rid,tid=series(anchor='2000-01-01',ending='2001-01-01',policy='keep')
    first=batch(7); assert first['processed_slots']==7 and first['limit_reached'] and first['catch_up_required']
    assert len(audit(sid))==8
    drain(limit=100); rows=audit(sid); assert len(rows)==367 and [t['recurrence_index'] for t in rows]==list(range(367))
    assert admin.scalar(f"SELECT coalesce(next_index::text,'exhausted') FROM recurrence_private.generation_progress WHERE rule_id='{rid}'") in ('367','exhausted')
    error('SELECT public.catch_up_recurring_tasks(101,32)','22023')
    passed('overdue conversion skips only pre-conversion gaps; long inactivity advances in honest bounded batches without lost required slots')

    sid,rid,tid=series(policy='keep',ending='2000-06-01')
    user.execute('BEGIN')
    first=batch(60); second=batch(60); third=batch(60)
    assert [x['processed_slots'] for x in [first,second,third]]==[60,40,0]
    assert third['transaction_budget_remaining']==0 and third['catch_up_required'] and third['limit_reached']
    user.execute('COMMIT'); drain(); assert len(audit(sid))==153
    passed('transaction-wide private budget caps repeated calls at 100 slots; a fresh transaction resumes without losing slots')

    # Discovery itself must tolerate an invalid next boundary, not just a
    # failure reached after generation has started inside a selected series.
    bad,bad_rule,bad_task=series(anchor='2011-12-28',ending='2011-12-31',zone='Pacific/Apia',policy='keep')
    prior_slot=ident()
    fixture(f"""INSERT INTO public.tasks(id,user_id,title,recurring_series_id,recurrence_rule_id,recurrence_index,
        original_scheduled_date,original_available_at,recurrence_policy,keep_outstanding_override,recurrence_outcome,
        recurrence_revision,recurrence_calendar_anchor_date,planned_date)
        VALUES('{prior_slot}','{A}','Prior durable slot','{bad}','{bad_rule}',1,'2011-12-29',
            recurrence_private.resolve_boundary('2011-12-29','Pacific/Apia'),'keep',false,'pending',1,'2011-12-28','2011-12-29');
        INSERT INTO recurrence_private.generation_progress(series_id,rule_id,user_id,next_index,updated_at)
            VALUES('{bad}','{bad_rule}','{A}',2,clock_timestamp());
        UPDATE public.recurring_series SET last_generated_index=1 WHERE id='{bad}';""")
    bad_series_before=row('public.recurring_series',bad)
    bad_rows=audit(bad); bad_rule_before=row('public.recurring_rule_versions',bad_rule)
    cursor_before=admin.scalar(f"SELECT to_jsonb(p) FROM recurrence_private.generation_progress p WHERE rule_id='{bad_rule}'")
    # Here discovery is valid, but creating its next Replace slot would need
    # the nonexistent next-day expiry. Its frozen existing expiry is still safe.
    during,during_rule,during_task=series(anchor='2011-12-28',ending='2011-12-31',zone='Pacific/Apia')
    healthy_a,_,_=series(policy='keep'); healthy_b,_,_=series(policy='keep',owner=B)
    paused,_,paused_task=series(state='paused')
    other_before=audit(healthy_b)
    owner_result=batch()
    assert owner_result['catch_up_required'] and owner_result['blocked_series_count']==2
    assert owner_result['blocked_attempt_units']==2
    assert owner_result['processed_slots']+owner_result['blocked_attempt_units']<=100
    assert set(owner_result['blocked_series_ids'])=={bad,during}
    assert audit(healthy_b)==other_before and len(audit(healthy_a))==5
    assert audit(bad)==bad_rows and row('public.recurring_rule_versions',bad_rule)==bad_rule_before
    assert all(row('public.recurring_series',bad)[key]==bad_series_before[key] for key in ['last_generated_rule_id','last_generated_index','reconciled_through'])
    assert admin.scalar(f"SELECT to_jsonb(p) FROM recurrence_private.generation_progress p WHERE rule_id='{bad_rule}'")==cursor_before
    assert len(audit(during))==1 and row('public.tasks',during_task)['recurrence_outcome']=='missed'
    assert row('public.tasks',during_task)['outcome_effective_at']==row('public.tasks',during_task)['original_expires_at']
    assert admin.scalar(f"SELECT count(*) FROM recurrence_private.generation_progress WHERE rule_id='{during_rule}'")=='0'
    assert row('public.tasks',paused_task)['recurrence_outcome']=='missed'
    result=batch(scope=worker)
    assert result['catch_up_required'] and result['blocked_series_count']==2 and len(audit(healthy_b))==5
    more=[series(policy='keep')[0] for _ in range(3)]
    for _ in range(6):
        result=batch(scope=worker,series_limit=1)
        assert result['catch_up_required'] and result['blocked_series_count']==2
    assert all(len(audit(key))==5 for key in more)
    assert audit(bad)==bad_rows and len(audit(during))==1
    assert batch(scope=worker)['processed_slots']==0
    # Repeated entry does not retry quarantined generation or duplicate work.
    retry=batch(scope=worker)
    assert retry['catch_up_required'] and retry['blocked_series_count']==2 and audit(bad)==bad_rows
    assert admin.scalar(f"SELECT to_jsonb(p) FROM recurrence_private.generation_progress p WHERE rule_id='{bad_rule}'")==cursor_before
    # Retire only these synthetic fixtures for subsequent independent scenarios;
    # this is not a production repair or a claim the invalid dates were resolved.
    fixture(f"UPDATE public.recurring_series SET state='ended' WHERE id IN ('{bad}','{during}'); DELETE FROM recurrence_private.reconciliation_turns WHERE series_id IN ('{bad}','{during}')")
    passed('invalid Apia discovery and mid-generation boundaries remain explicitly blocked without starving healthy accounts; frozen expiry, cursors and identities preserved')

    sid,rid,tid=series()
    for op in ['complete','skip','reschedule']: error(action(op,tid),'55000')
    old_version=version(tid); drain()
    for op in ['complete','skip','reschedule']: error(action(op,tid,old_version),'PT409')
    passed('expired unprotected late actions conflict before catch-up, and stale lifecycle revisions fail after Missed reconciliation')

    sid,rid,tid=series(owner=B); before=audit(sid); drain(); assert audit(sid)==before
    drain(scope=worker); assert len(audit(sid))==5
    fixture(f'GRANT EXECUTE ON FUNCTION {OWNER_RPC} TO anon')
    error('SELECT public.catch_up_recurring_tasks()','42501',anonymous)
    fixture(f'REVOKE EXECUTE ON FUNCTION {OWNER_RPC} FROM anon')
    error("SELECT recurrence_private.reconcile_batch(NULL,100,32)")
    passed('owner catch-up cannot touch another account; private worker runs without auth.uid; anonymous/internal escalation denied')

    # Raise after generated task insert, before durable cursor update: transaction
    # rollback must include expiry, inserted rows and all series/progress writes.
    sid,rid,tid=series(); before=audit(sid); series_before=row('public.recurring_series',sid)
    fixture("CREATE FUNCTION recurrence_private.fail_progress() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Injected cursor failure' USING ERRCODE='P0001'; END $$; CREATE TRIGGER fail_progress BEFORE INSERT OR UPDATE ON recurrence_private.generation_progress FOR EACH ROW EXECUTE FUNCTION recurrence_private.fail_progress()")
    error('SELECT public.catch_up_recurring_tasks()','P0001')
    assert audit(sid)==before and row('public.recurring_series',sid)==series_before
    fixture('DROP TRIGGER fail_progress ON recurrence_private.generation_progress; DROP FUNCTION recurrence_private.fail_progress()')
    drain(); assert len(audit(sid))==5
    passed('injected interruption before cursor advancement rolls back expiry, generated tasks, task/series revisions and progress atomically')

    healthy_one,_,_=series(); healthy_two,_,_=series(owner=B)
    snapshots={key:(audit(key),row('public.recurring_series',key)) for key in [healthy_one,healthy_two]}
    fixture("CREATE FUNCTION recurrence_private.fail_integrity() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Synthetic unrelated check violation' USING ERRCODE='23514'; END $$; CREATE TRIGGER fail_integrity BEFORE INSERT OR UPDATE ON recurrence_private.generation_progress FOR EACH ROW EXECUTE FUNCTION recurrence_private.fail_integrity()")
    error('SELECT recurrence_private.run_reconciliation_batch(100,32)','23514',worker)
    assert all((audit(key),row('public.recurring_series',key))==snapshots[key] for key in snapshots)
    fixture('DROP TRIGGER fail_integrity ON recurrence_private.generation_progress; DROP FUNCTION recurrence_private.fail_integrity()')
    drain(scope=worker)
    passed('unrelated 23514 check violations are not misclassified; the entire multi-owner transaction rolls back atomically')

    sid,rid,tid=series(); before=audit(sid); series_before=row('public.recurring_series',sid)
    blocker=lab.connect(role='authenticated',owner=A); blocker.execute('BEGIN')
    blocker.execute(f"UPDATE public.tasks SET title=title WHERE id='{tid}'")
    waiting=lab.connect(); waiting.execute('SET ROLE recurrence_test_job')
    with concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
        pending=pool.submit(waiting.scalar,'SELECT recurrence_private.run_reconciliation_batch(100,32)')
        lab.blocked(waiting,blocker)
        try: pending.result(timeout=8)
        except r.o.c.s.h.SqlError as failure: assert failure.state=='55P03'
        else: raise AssertionError('Locked task ignored the bounded lock timeout')
    blocker.execute('ROLLBACK'); blocker.close(); waiting.close()
    assert audit(sid)==before and row('public.recurring_series',sid)==series_before
    drain()
    passed('observed task-lock timeout aborts the full batch without partial cursor/task changes; later invocation recovers')

    # Deterministically cross the engine deadline behind an observed barrier.
    # Only the disposable function's lock timeout is temporarily extended so
    # that the five-second cooperative deadline, rather than lock timeout, wins.
    sid,rid,tid=series(policy='keep')
    fixture(f"""ALTER FUNCTION {WORKER_RPC} SET lock_timeout='10s';
        CREATE FUNCTION recurrence_private.deadline_barrier() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
            IF NEW.recurring_series_id='{sid}' THEN
                PERFORM set_config('application_name',clock_timestamp()::text,true);
                PERFORM pg_advisory_xact_lock(850075);
            END IF; RETURN NEW; END $$;
        CREATE TRIGGER zz_deadline_barrier BEFORE INSERT ON public.tasks FOR EACH ROW EXECUTE FUNCTION recurrence_private.deadline_barrier();""")
    barrier=lab.connect(); barrier.execute('BEGIN'); barrier.execute('SELECT pg_advisory_xact_lock(850075)')
    waiting=lab.connect(); waiting.execute('SET ROLE recurrence_test_job')
    with concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
        pending=pool.submit(waiting.scalar,'SELECT recurrence_private.run_reconciliation_batch(100,32)')
        lab.blocked(waiting,barrier)
        observed=admin.scalar(f"SELECT application_name FROM pg_stat_activity WHERE pid={waiting.pid}")
        stop=time.monotonic()+10
        while admin.scalar(f"SELECT clock_timestamp()>={r.o.c.literal(observed)}::timestamptz+interval '5 seconds'")!='t':
            assert time.monotonic()<stop,'Deadline barrier observation did not complete'
        barrier.execute('COMMIT'); result=json.loads(pending.result(timeout=8))
    assert result['deadline_reached'] and result['catch_up_required'] and result['limit_reached']
    assert result['processed_slots']==1 and len(audit(sid))==2
    waiting.close(); barrier.close()
    fixture(f"DROP TRIGGER zz_deadline_barrier ON public.tasks; DROP FUNCTION recurrence_private.deadline_barrier(); ALTER FUNCTION {WORKER_RPC} SET lock_timeout='2s'")
    assert admin.scalar(f"SELECT proconfig @> ARRAY['lock_timeout=2s'] FROM pg_proc WHERE oid='{WORKER_RPC}'::regprocedure")=='t'
    drain()
    passed('observed server-clock barrier crosses the five-second deadline; honest partial progress stops without skipping required slots')

    # Worker-first: actual lifecycle RPC blocks on the worker's series lock;
    # observed pg_blocking_pids establishes the schedule, not a timing sleep.
    for isolation in ['READ COMMITTED','REPEATABLE READ','SERIALIZABLE']:
        for op in ['complete','skip','restore','reschedule']:
            for first in ['worker','action']:
                sid,rid,tid=series()
                if op=='restore':
                    fixture(f"UPDATE public.tasks SET recurrence_outcome='completed',is_done=true,status='done',outcome_effective_at=statement_timestamp(),outcome_recorded_at=statement_timestamp() WHERE id='{tid}'")
                else:
                    fixture(f"UPDATE public.tasks SET keep_outstanding_override=true WHERE id='{tid}'")
                v=version(tid)
                one=lab.connect(); one.execute('SET ROLE recurrence_test_job')
                two=lab.connect(role='authenticated',owner=A)
                one.execute(f'BEGIN ISOLATION LEVEL {isolation}'); two.execute(f'BEGIN ISOLATION LEVEL {isolation}')
                if first=='worker':
                    one.scalar('SELECT recurrence_private.run_reconciliation_batch(100,32)')
                    with concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
                        pending=pool.submit(two.execute,action(op,tid,v)); lab.blocked(two,one); one.execute('COMMIT')
                        try: pending.result(timeout=10)
                        except r.o.c.s.h.SqlError as failure: assert failure.state in ('PT409','40001')
                        else: raise AssertionError('Stale action unexpectedly committed after reconciliation')
                    two.execute('ROLLBACK')
                    user.execute(action(op,tid))
                else:
                    two.execute(action(op,tid,v))
                    result=json.loads(one.scalar('SELECT recurrence_private.run_reconciliation_batch(100,32)'))
                    assert result['catch_up_required'] and result['processed_slots']==0
                    one.execute('COMMIT'); two.execute('COMMIT')
                one.close(); two.close(); drain(scope=worker)
                expected='completed' if op=='complete' else 'skipped' if op=='skip' else 'pending'
                assert row('public.tasks',tid)['recurrence_outcome']==expected
    passed('actual Complete/Skip/Restore/Reschedule versus worker in both orders at all isolation levels: observed lock waits, stale conflicts and committed action preservation')

    sid,rid,tid=series(); one=lab.connect(); one.execute('SET ROLE recurrence_test_job'); one.execute('BEGIN')
    one.scalar('SELECT recurrence_private.run_reconciliation_batch(100,32)')
    assert batch()['catch_up_required'] and batch(scope=worker)['catch_up_required']
    one.execute('COMMIT'); one.close(); drain(); assert len(audit(sid))==5
    assert admin.scalar(f"SELECT count(*)=count(DISTINCT(recurrence_rule_id,recurrence_index)) FROM public.tasks WHERE recurring_series_id='{sid}'")=='t'
    passed('simultaneous worker/owner and duplicate worker execution preserve unique durable slots without false completion under contention')

    targets=[series(policy='keep',ending='2000-01-10')[0] for _ in range(3)]
    for _ in range(6):
        result=batch(1,series_limit=1); assert result['limit_reached'] and result['processed_slots']==1
    assert all(len(audit(sid))>=2 for sid in targets)
    drain()
    passed('bounded least-recently-attempted series selection makes fair durable progress rather than starving another backlog')

    for first in ['worker','delete']:
        pid=ident(); child=ident()
        fixture(f"INSERT INTO public.projects(id,user_id,name) VALUES('{pid}','{A}','Delete race'); INSERT INTO public.projects(id,user_id,name,parent_project_id) VALUES('{child}','{A}','Promoted','{pid}')")
        sid,rid,tid=series()
        fixture(f"UPDATE public.tasks SET project_id='{pid}' WHERE id='{tid}'; UPDATE public.recurring_series SET template_project_id='{pid}' WHERE id='{sid}'")
        one=lab.connect(); one.execute('SET ROLE recurrence_test_job'); one.execute('BEGIN')
        two=lab.connect(role='authenticated',owner=A); two.execute('BEGIN')
        if first=='worker':
            one.scalar('SELECT recurrence_private.run_reconciliation_batch(100,32)')
            with concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
                deleting=pool.submit(two.execute,f"SELECT public.delete_project('{pid}')")
                lab.blocked(two,one); one.execute('COMMIT'); deleting.result(timeout=10)
            two.execute('COMMIT')
        else:
            two.execute(f"SELECT public.delete_project('{pid}')")
            assert json.loads(one.scalar('SELECT recurrence_private.run_reconciliation_batch(100,32)'))['catch_up_required']
            one.execute('COMMIT'); two.execute('COMMIT')
        one.close(); two.close(); drain()
        assert all(t['project_id'] is None for t in audit(sid)) and row('public.recurring_series',sid)['template_project_id'] is None
        assert row('public.projects',child)['parent_project_id'] is None
    passed('actual project-deletion RPC versus worker in both orders promotes children and preserves old/generated tasks in Inbox')

    # Existing delete_project RPC: template and every occurrence move to Inbox.
    pid=ident(); fixture(f"INSERT INTO public.projects(id,user_id,name) VALUES('{pid}','{A}','Synthetic')")
    sid,rid,tid=series(); fixture(f"UPDATE public.tasks SET project_id='{pid}' WHERE id='{tid}'; UPDATE public.recurring_series SET template_project_id='{pid}' WHERE id='{sid}'")
    user.execute(f"SELECT public.delete_project('{pid}')"); drain()
    assert all(t['project_id'] is None for t in audit(sid)) and row('public.recurring_series',sid)['template_project_id'] is None
    ordinary=ident(); user.execute(f"INSERT INTO public.tasks(id,user_id,title) VALUES('{ordinary}','{A}','One off')")
    user.execute(f"UPDATE public.tasks SET is_done=true,status='done',planned_date='2040-01-01' WHERE id='{ordinary}'")
    assert row('public.tasks',ordinary)['completed_at'] is not None
    user.execute(f"DELETE FROM public.tasks WHERE id='{ordinary}'")
    fixture(f"DELETE FROM auth.users WHERE id='{A}'")
    for table in ['public.tasks','public.recurring_series','public.recurring_rule_versions','recurrence_private.generation_progress','recurrence_private.reconciliation_turns']:
        assert admin.scalar(f"SELECT count(*) FROM {table} WHERE user_id='{A}'")=='0'
    assert len(audit(sid))==0
    assert admin.scalar(f"SELECT count(*)>0 FROM public.tasks WHERE user_id='{B}'")=='t'
    fixture(f"REVOKE EXECUTE ON FUNCTION {OWNER_RPC} FROM authenticated; REVOKE recurrence_test_job FROM postgres")
    passed('project deletion preserves generated/old tasks in Inbox; one-off CRUD/completion and full Auth cleanup remain intact')
    return dict(postgres=lab.version,checks=checks,prior=prior)


def main():
    parser=argparse.ArgumentParser(description=__doc__); parser.add_argument('--node',default='node'); parser.add_argument('--image',default='public.ecr.aws/supabase/postgres:17.11.0.004'); parser.add_argument('--report',type=pathlib.Path)
    args=parser.parse_args(); lab=r.o.c.s.SchemaLab(args.image)
    try:
        lab.start(); report=run(lab,args.node)
        if args.report: args.report.parent.mkdir(parents=True,exist_ok=True); args.report.write_text(json.dumps(report,indent=2)+'\n')
        print(f"PASS: {len(report['checks'])} reconciliation groups plus complete Phase 2–4B regressions",flush=True)
    finally: lab.stop()

if __name__=='__main__': main()
