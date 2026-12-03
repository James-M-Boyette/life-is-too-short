-- Inactive bounded recurrence engine. No job, browser grant or Broadcast dependency.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
DO $$ BEGIN IF current_user<>'postgres' THEN RAISE EXCEPTION 'Reconciliation installation requires postgres'; END IF; END $$;
CREATE ROLE recurrence_reconciler NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
GRANT recurrence_reconciler TO postgres WITH SET TRUE, INHERIT FALSE;
SET LOCAL ROLE recurrence_reconciler;
ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
RESET ROLE;
GRANT USAGE ON SCHEMA public,recurrence_private TO recurrence_reconciler;
GRANT SELECT ON public.tasks,public.recurring_series,public.recurring_rule_versions TO recurrence_reconciler;
GRANT UPDATE (is_done,status,recurrence_outcome,outcome_effective_at,outcome_recorded_at) ON public.tasks TO recurrence_reconciler;
GRANT INSERT (id,user_id,title,description,project_id,planned_date,due_date,project_position,planned_position,
    recurring_series_id,recurrence_rule_id,recurrence_index,original_scheduled_date,original_available_at,
    original_expires_on,original_expires_at,recurrence_policy,keep_outstanding_override,recurrence_outcome,
    recurrence_revision,recurrence_calendar_anchor_date,status,is_done,outcome_effective_at,outcome_recorded_at)
    ON public.tasks TO recurrence_reconciler;
GRANT UPDATE (generation_revision,last_generated_rule_id,last_generated_index,reconciled_through,next_work_at,updated_at)
    ON public.recurring_series TO recurrence_reconciler;
CREATE POLICY reconciliation_task_read ON public.tasks FOR SELECT TO recurrence_reconciler USING (true);
CREATE POLICY reconciliation_task_expire ON public.tasks FOR UPDATE TO recurrence_reconciler
    USING (recurring_series_id IS NOT NULL AND recurrence_outcome='pending' AND recurrence_policy='replace'
        AND NOT keep_outstanding_override AND original_expires_at<=clock_timestamp())
    WITH CHECK (recurrence_outcome='missed' AND NOT is_done AND status='cancelled'
        AND NOT keep_outstanding_override AND outcome_effective_at=original_expires_at);
CREATE POLICY reconciliation_task_insert ON public.tasks FOR INSERT TO recurrence_reconciler
    WITH CHECK (recurring_series_id IS NOT NULL AND generated_from_task_id IS NULL AND recurrence_policy IS NOT NULL);
CREATE POLICY reconciliation_series_read ON public.recurring_series FOR SELECT TO recurrence_reconciler USING (true);
CREATE POLICY reconciliation_series_update ON public.recurring_series FOR UPDATE TO recurrence_reconciler USING (true) WITH CHECK (true);
CREATE POLICY reconciliation_rule_read ON public.recurring_rule_versions FOR SELECT TO recurrence_reconciler USING (true);
-- Per-rule cursors distinguish required slots from the overdue-conversion gap.
CREATE TABLE recurrence_private.generation_progress (
    series_id uuid NOT NULL,rule_id uuid PRIMARY KEY,user_id uuid NOT NULL,
    next_index bigint CHECK (next_index BETWEEN 0 AND 3652059),
    updated_at timestamptz NOT NULL CHECK (isfinite(updated_at)),
    FOREIGN KEY (rule_id,series_id,user_id) REFERENCES public.recurring_rule_versions(id,series_id,user_id) ON DELETE CASCADE
);
CREATE TABLE recurrence_private.reconciliation_turns (
    series_id uuid PRIMARY KEY,user_id uuid NOT NULL,last_attempt timestamptz NOT NULL CHECK (isfinite(last_attempt)),
    boundary_blocked_at timestamptz CHECK (isfinite(boundary_blocked_at)),
    FOREIGN KEY (series_id,user_id) REFERENCES public.recurring_series(id,user_id) ON DELETE CASCADE
);
REVOKE ALL ON recurrence_private.generation_progress,recurrence_private.reconciliation_turns FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT,UPDATE ON recurrence_private.generation_progress,recurrence_private.reconciliation_turns TO recurrence_reconciler;
ALTER TABLE recurrence_private.generation_progress ENABLE ROW LEVEL SECURITY;
ALTER TABLE recurrence_private.reconciliation_turns ENABLE ROW LEVEL SECURITY;
CREATE POLICY reconciliation_progress ON recurrence_private.generation_progress TO recurrence_reconciler USING (true) WITH CHECK (true);
CREATE INDEX reconciliation_blocked ON recurrence_private.reconciliation_turns(user_id,series_id) WHERE boundary_blocked_at IS NOT NULL;
CREATE POLICY reconciliation_turns ON recurrence_private.reconciliation_turns TO recurrence_reconciler USING (true) WITH CHECK (true);
-- Transaction-wide accounting also bounds accidental repeated entry calls.
-- No caller-set GUC authorizes or resets this budget. Old committed counters
-- contain no account/task data and are pruned in bounded batches.
CREATE TABLE recurrence_private.reconciliation_budgets (
    transaction_id xid8 PRIMARY KEY,processed integer NOT NULL CHECK (processed BETWEEN 0 AND 100),
    recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
REVOKE ALL ON recurrence_private.reconciliation_budgets FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT,UPDATE,DELETE ON recurrence_private.reconciliation_budgets TO recurrence_reconciler;
ALTER TABLE recurrence_private.reconciliation_budgets ENABLE ROW LEVEL SECURITY;
CREATE POLICY reconciliation_budget ON recurrence_private.reconciliation_budgets TO recurrence_reconciler USING (true) WITH CHECK (true);
GRANT EXECUTE ON FUNCTION recurrence_private.request_owner(),recurrence_private.resolve_boundary(date,text),
    recurrence_private.fixed_slot_date(date,text,integer,smallint[],bigint,date),recurrence_private.valid_timezone(text),
    recurrence_private.valid_weekdays(smallint[]) TO recurrence_reconciler;

CREATE OR REPLACE FUNCTION recurrence_private.guard_task_recurrence()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
    rule public.recurring_rule_versions%ROWTYPE;
    metadata_changed boolean;
    is_conversion boolean := false;
    is_outcome boolean := current_user = 'recurrence_outcome_executor';
    is_reconciliation boolean := current_user = 'recurrence_reconciler';
BEGIN
    IF TG_OP = 'DELETE' THEN
        IF OLD.recurring_series_id IS NOT NULL THEN
            -- Separate branches: API callers must never need auth.users SELECT
            -- just to receive the lifecycle denial.
            IF current_user <> 'postgres' THEN
                RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Recurring task deletion requires a lifecycle operation';
            END IF;
            IF EXISTS (SELECT FROM auth.users WHERE id = OLD.user_id) THEN
                RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Recurring task deletion requires a lifecycle operation';
            END IF;
        END IF;
        RETURN OLD;
    END IF;

    IF TG_OP = 'INSERT' THEN
        IF NEW.recurrence_advanced_at IS NOT NULL AND current_user <> 'postgres' THEN
            RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Advancement marker is server-owned';
        END IF;
        IF is_outcome AND NEW.generated_from_task_id IS NULL THEN
            RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Outcome executor may insert successors only';
        END IF;
    ELSE
        IF NEW.recurrence_advanced_at IS DISTINCT FROM OLD.recurrence_advanced_at THEN
            IF OLD.recurrence_advanced_at IS NOT NULL THEN
                RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Advancement cannot be rewound';
            END IF;
            IF current_user <> 'postgres' AND NOT is_outcome THEN
                RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Advancement marker is server-owned';
            END IF;
        END IF;
    END IF;

    IF TG_OP = 'UPDATE' THEN
        IF is_reconciliation AND (
            OLD.recurring_series_id IS NULL OR OLD.recurrence_outcome<>'pending'
            OR OLD.recurrence_policy IS DISTINCT FROM 'replace' OR OLD.keep_outstanding_override
            OR OLD.original_expires_at IS NULL OR OLD.original_expires_at>clock_timestamp()
            OR NEW.recurrence_outcome<>'missed' OR NEW.is_done OR NEW.status<>'cancelled'
            OR NEW.outcome_effective_at IS DISTINCT FROM OLD.original_expires_at
            OR (to_jsonb(NEW)-ARRAY['is_done','status','recurrence_outcome','outcome_effective_at','outcome_recorded_at','updated_at'])
                IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['is_done','status','recurrence_outcome','outcome_effective_at','outcome_recorded_at','updated_at'])
        ) THEN
            RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Reconciler may only expire unprotected pending occurrences';
        END IF;
        is_conversion := current_user = 'recurrence_converter'
            AND OLD.recurring_series_id IS NULL AND NEW.recurring_series_id IS NOT NULL;
        metadata_changed := ROW(NEW.recurring_series_id, NEW.recurrence_rule_id, NEW.recurrence_index,
            NEW.original_scheduled_date, NEW.original_available_at, NEW.original_expires_on, NEW.original_expires_at,
            NEW.recurrence_policy, NEW.keep_outstanding_override, NEW.recurrence_outcome, NEW.outcome_effective_at,
            NEW.outcome_recorded_at, NEW.recurrence_revision, NEW.recurrence_calendar_anchor_date, NEW.generated_from_task_id)
            IS DISTINCT FROM ROW(OLD.recurring_series_id, OLD.recurrence_rule_id, OLD.recurrence_index,
            OLD.original_scheduled_date, OLD.original_available_at, OLD.original_expires_on, OLD.original_expires_at,
            OLD.recurrence_policy, OLD.keep_outstanding_override, OLD.recurrence_outcome, OLD.outcome_effective_at,
            OLD.outcome_recorded_at, OLD.recurrence_revision, OLD.recurrence_calendar_anchor_date, OLD.generated_from_task_id);
        IF current_user <> 'postgres' AND NOT is_conversion AND NOT is_outcome AND NOT is_reconciliation AND (metadata_changed OR (OLD.recurring_series_id IS NOT NULL
            AND ROW(NEW.is_done, NEW.status, NEW.planned_date, NEW.due_date, NEW.completed_at)
                IS DISTINCT FROM ROW(OLD.is_done, OLD.status, OLD.planned_date, OLD.due_date, OLD.completed_at))) THEN
            RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Recurring metadata and lifecycle require an authorized recurrence operation';
        END IF;
        IF OLD.recurring_series_id IS NOT NULL THEN
            IF ROW(NEW.id, NEW.user_id, NEW.recurring_series_id, NEW.recurrence_rule_id, NEW.recurrence_index,
                NEW.original_scheduled_date, NEW.original_available_at, NEW.original_expires_on, NEW.original_expires_at,
                NEW.recurrence_policy, NEW.recurrence_calendar_anchor_date, NEW.generated_from_task_id)
                IS DISTINCT FROM ROW(OLD.id, OLD.user_id, OLD.recurring_series_id, OLD.recurrence_rule_id, OLD.recurrence_index,
                OLD.original_scheduled_date, OLD.original_available_at, OLD.original_expires_on, OLD.original_expires_at,
                OLD.recurrence_policy, OLD.recurrence_calendar_anchor_date, OLD.generated_from_task_id) THEN
                RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Occurrence provenance is immutable';
            END IF;
            NEW.recurrence_revision := OLD.recurrence_revision + 1;
            RETURN NEW;
        END IF;
    END IF;

    IF NEW.recurring_series_id IS NOT NULL THEN
        IF current_user <> 'postgres' AND NOT is_conversion AND NOT is_outcome AND NOT is_reconciliation THEN
            RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Recurring creation requires an authorized recurrence operation';
        END IF;
        SELECT * INTO rule FROM public.recurring_rule_versions WHERE id = NEW.recurrence_rule_id
            AND series_id = NEW.recurring_series_id AND user_id = NEW.user_id;
        IF NOT FOUND THEN
            RAISE EXCEPTION USING ERRCODE = '23503', MESSAGE = 'Occurrence requires a rule in this owned series';
        END IF;
        -- Keep worker-only helper planning outside converter/outcome calls.
        IF is_reconciliation THEN
        IF (rule.mode<>'fixed' OR NEW.generated_from_task_id IS NOT NULL
            OR NEW.recurrence_index<recurrence_private.first_required_index(rule)
            OR NEW.original_scheduled_date IS DISTINCT FROM recurrence_private.fixed_slot_date(
                rule.anchor_date,rule.frequency,rule.interval,rule.weekdays,NEW.recurrence_index,rule.end_date)
            OR NEW.original_available_at<rule.generation_from
            OR (rule.generation_until IS NOT NULL AND NEW.original_available_at>=rule.generation_until)) THEN
            RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Reconciler may only insert required fixed slots in their original generation window';
        END IF;
        END IF;
        IF NEW.recurrence_policy IS DISTINCT FROM rule.unfinished_policy
           OR (rule.mode = 'fixed' AND NEW.recurrence_calendar_anchor_date IS DISTINCT FROM rule.anchor_date)
           OR NEW.original_available_at IS DISTINCT FROM recurrence_private.resolve_boundary(NEW.original_scheduled_date, rule.timezone)
           OR (NEW.original_expires_on IS NOT NULL AND NEW.original_expires_at IS DISTINCT FROM
                recurrence_private.resolve_boundary(NEW.original_expires_on, rule.timezone)) THEN
            RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Occurrence boundary or policy does not match its rule';
        END IF;
        -- An immediate predecessor must already exist: immutable links plus this
        -- check prohibit self-links and multi-row cyclic lineage at construction.
        IF NEW.generated_from_task_id IS NOT NULL AND NOT EXISTS (
            SELECT FROM public.tasks WHERE id = NEW.generated_from_task_id
                AND recurring_series_id = NEW.recurring_series_id AND user_id = NEW.user_id
        ) THEN
            RAISE EXCEPTION USING ERRCODE = '23503', MESSAGE = 'Occurrence predecessor must already exist in this owned series';
        END IF;
        IF NEW.generated_from_task_id IS NOT NULL AND (rule.mode <> 'after_completion' OR NOT EXISTS (
            SELECT FROM public.tasks WHERE id = NEW.generated_from_task_id
                AND recurrence_outcome IN ('completed', 'skipped')
        )) THEN
            RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Successor advancement requires a completed or skipped completion-based occurrence';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;
-- Classify only the boundary validator's two explicit domain failures. All
-- other check violations, authorization errors, timeouts and infrastructure
-- failures retain their original error and abort the entire transaction.
CREATE FUNCTION recurrence_private.reconciliation_boundary(local_date date,zone text)
RETURNS timestamptz LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=''
AS $$
BEGIN
    RETURN recurrence_private.resolve_boundary(local_date,zone);
EXCEPTION WHEN check_violation THEN
    IF SQLERRM NOT IN ('Recurrence civil date does not exist in its timezone','Invalid recurrence date or timezone') THEN RAISE; END IF;
    RAISE EXCEPTION USING ERRCODE='P7501',MESSAGE='Recurrence boundary requires repair';
END;
$$;

-- First required index is derived from the immutable generation window, never
-- from today's date. Version one reserves the imported slot zero and skips
-- only pre-conversion history. Other versions begin at their window boundary.
CREATE FUNCTION recurrence_private.first_required_index(rule public.recurring_rule_versions)
RETURNS bigint LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=''
AS $$
DECLARE low bigint := CASE WHEN rule.version_no=1 THEN 1 ELSE 0 END;
    high bigint := 3652059; middle bigint; candidate date; instant timestamptz;
    local_start date := (rule.generation_from AT TIME ZONE rule.timezone)::date;
BEGIN
    WHILE low<high LOOP
        middle := (low+high)/2;
        candidate := recurrence_private.fixed_slot_date(rule.anchor_date,rule.frequency,rule.interval,rule.weekdays,middle,rule.end_date);
        IF candidate IS NULL OR candidate>=local_start THEN high:=middle; ELSE low:=middle+1; END IF;
    END LOOP;
    candidate := recurrence_private.fixed_slot_date(rule.anchor_date,rule.frequency,rule.interval,rule.weekdays,low,rule.end_date);
    IF candidate IS NULL THEN RETURN NULL; END IF;
    instant := recurrence_private.reconciliation_boundary(candidate,rule.timezone);
    IF instant<rule.generation_from OR (rule.version_no=1 AND instant=rule.generation_from) THEN low:=low+1; END IF;
    RETURN low;
END;
$$;

CREATE FUNCTION recurrence_private.rule_next_work(rule public.recurring_rule_versions)
RETURNS timestamptz LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=''
AS $$
DECLARE slot bigint; nominal date; instant timestamptz;
BEGIN
    SELECT p.next_index INTO slot FROM recurrence_private.generation_progress p WHERE p.rule_id=rule.id;
    IF NOT FOUND THEN slot:=recurrence_private.first_required_index(rule); END IF;
    IF slot IS NULL THEN RETURN NULL; END IF;
    nominal:=recurrence_private.fixed_slot_date(rule.anchor_date,rule.frequency,rule.interval,rule.weekdays,slot,rule.end_date);
    IF nominal IS NULL THEN RETURN NULL; END IF;
    instant:=recurrence_private.reconciliation_boundary(nominal,rule.timezone);
    IF rule.generation_until IS NOT NULL AND instant>=rule.generation_until THEN RETURN NULL; END IF;
    RETURN instant;
EXCEPTION WHEN SQLSTATE 'P7501' THEN
    -- Query-only sentinel: unresolved work, never a persisted task boundary.
    RETURN '-infinity'::timestamptz;
END;
$$;

CREATE FUNCTION recurrence_private.series_next_work(series public.recurring_series)
RETURNS timestamptz LANGUAGE sql STABLE SECURITY INVOKER SET search_path=''
AS $$
    SELECT min(work_at) FROM (
        SELECT min(t.original_expires_at) AS work_at FROM public.tasks t
            WHERE t.recurring_series_id=series.id AND t.user_id=series.user_id AND t.recurrence_outcome='pending'
                AND t.recurrence_policy='replace' AND NOT t.keep_outstanding_override
        UNION ALL
        SELECT min(recurrence_private.rule_next_work(r)) FROM public.recurring_rule_versions r
            WHERE r.series_id=series.id AND r.user_id=series.user_id AND r.mode='fixed'
                AND series.state='active' AND series.mode='fixed'
    ) candidates
$$;

-- Shared engine accepts an owner only from its closed, separately authorized
-- wrappers. NULL is the private worker scope, not an authenticated API option.
CREATE FUNCTION recurrence_private.reconcile_batch(owner_id uuid,slot_limit integer,series_limit integer)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=''
AS $$
<<batch_state>>
DECLARE
    cutoff timestamptz:=clock_timestamp(); series public.recurring_series%ROWTYPE;
    rule public.recurring_rule_versions%ROWTYPE; task public.tasks%ROWTYPE;
    slot bigint; nominal date; activation timestamptz; expiry_date date; expiry timestamptz;
    next_work timestamptz; generated integer:=0; expired integer:=0; processed integer:=0;
    series_count integer:=0; rules_seen integer:=0; project_order numeric; planned_order numeric;
    transaction_used integer; requested_limit integer:=slot_limit; transaction_id xid8:=pg_current_xact_id();
    deadline timestamptz:=clock_timestamp()+interval '5 seconds'; deadline_reached boolean:=false;
    blocked_attempt_units integer:=0; series_blocked boolean; processed_before_generation integer; generated_before integer;
    affected_before uuid[]; progress_before jsonb; blocked_ids jsonb; blocked_count bigint;
    task_id uuid; affected uuid[]:='{}'; progress jsonb:='[]'; remaining boolean;
BEGIN
    IF slot_limit IS NULL OR slot_limit NOT BETWEEN 1 AND 100 OR series_limit IS NULL OR series_limit NOT BETWEEN 1 AND 32 THEN
        RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Reconciliation limits must be 1..100 slots and 1..32 series';
    END IF;
    DELETE FROM recurrence_private.reconciliation_budgets b WHERE b.transaction_id IN (
        SELECT old.transaction_id FROM recurrence_private.reconciliation_budgets old
        WHERE old.recorded_at<cutoff-interval '1 day' AND old.transaction_id<>batch_state.transaction_id
        ORDER BY old.recorded_at,old.transaction_id LIMIT 100);
    INSERT INTO recurrence_private.reconciliation_budgets(transaction_id,processed) VALUES(transaction_id,0)
        ON CONFLICT DO NOTHING;
    SELECT b.processed INTO transaction_used FROM recurrence_private.reconciliation_budgets b
        WHERE b.transaction_id=batch_state.transaction_id FOR UPDATE;
    slot_limit:=least(slot_limit,100-transaction_used);
    FOR series IN
        SELECT s.* FROM public.recurring_series s LEFT JOIN recurrence_private.reconciliation_turns turn ON turn.series_id=s.id
        WHERE slot_limit>0 AND (owner_id IS NULL OR s.user_id=owner_id) AND (
            EXISTS(SELECT FROM public.tasks t WHERE t.recurring_series_id=s.id AND t.user_id=s.user_id
                AND t.recurrence_outcome='pending' AND t.recurrence_policy='replace' AND NOT t.keep_outstanding_override AND t.original_expires_at<=cutoff)
            OR (turn.boundary_blocked_at IS NULL AND recurrence_private.series_next_work(s)<=cutoff))
        ORDER BY coalesce(turn.last_attempt,s.created_at),s.id LIMIT series_limit FOR UPDATE OF s SKIP LOCKED
    LOOP
        IF clock_timestamp()>=deadline THEN deadline_reached:=true; EXIT; END IF;
        EXIT WHEN processed+blocked_attempt_units>=slot_limit;
        series_count:=series_count+1;
        SELECT EXISTS(SELECT FROM recurrence_private.reconciliation_turns t WHERE t.series_id=series.id AND t.boundary_blocked_at IS NOT NULL) INTO series_blocked;
        -- The acquired series lock serializes against all lifecycle actions;
        -- stable task-ID locking re-reads Keep/outcome before any expiry write.
        FOR task IN SELECT t.* FROM public.tasks t WHERE t.recurring_series_id=series.id AND t.user_id=series.user_id
            AND t.recurrence_outcome='pending' AND t.recurrence_policy='replace' AND NOT t.keep_outstanding_override
            AND t.original_expires_at<=cutoff ORDER BY t.id LIMIT (slot_limit-processed-blocked_attempt_units) FOR UPDATE
        LOOP
            IF clock_timestamp()>=deadline THEN deadline_reached:=true; EXIT; END IF;
            UPDATE public.tasks t SET is_done=false,status='cancelled',recurrence_outcome='missed',
                outcome_effective_at=t.original_expires_at,outcome_recorded_at=clock_timestamp() WHERE t.id=task.id;
            affected:=array_append(affected,task.id); processed:=processed+1; expired:=expired+1;
        END LOOP;
        IF series.state='active' AND series.mode='fixed' AND processed+blocked_attempt_units<slot_limit AND NOT deadline_reached AND NOT series_blocked THEN
            processed_before_generation:=processed; generated_before:=generated;
            affected_before:=affected; progress_before:=progress;
            BEGIN
            FOR rule IN SELECT r.* FROM public.recurring_rule_versions r WHERE r.series_id=series.id AND r.user_id=series.user_id
                AND r.mode='fixed' AND recurrence_private.rule_next_work(r)<=cutoff
                ORDER BY r.generation_from,r.id LIMIT 32
            LOOP
                IF clock_timestamp()>=deadline THEN deadline_reached:=true; EXIT; END IF;
                rules_seen:=rules_seen+1;
                EXIT WHEN processed+blocked_attempt_units>=slot_limit;
                SELECT p.next_index INTO slot FROM recurrence_private.generation_progress p WHERE p.rule_id=rule.id;
                IF NOT FOUND THEN slot:=recurrence_private.first_required_index(rule); END IF;
                WHILE slot IS NOT NULL AND processed+blocked_attempt_units<slot_limit LOOP
                    IF clock_timestamp()>=deadline THEN deadline_reached:=true; EXIT; END IF;
                    nominal:=recurrence_private.fixed_slot_date(rule.anchor_date,rule.frequency,rule.interval,rule.weekdays,slot,rule.end_date);
                    IF nominal IS NULL THEN slot:=NULL; EXIT; END IF;
                    activation:=recurrence_private.reconciliation_boundary(nominal,rule.timezone);
                    IF rule.generation_until IS NOT NULL AND activation>=rule.generation_until THEN slot:=NULL; EXIT; END IF;
                    EXIT WHEN activation>cutoff;
                    -- Account for existing slots too: no cursor jumps over gaps.
                    SELECT t.id INTO task_id FROM public.tasks t WHERE t.recurring_series_id=series.id
                        AND t.recurrence_rule_id=rule.id AND t.recurrence_index=slot;
                    IF NOT FOUND THEN
                        expiry_date:=CASE WHEN rule.unfinished_policy='replace' THEN recurrence_private.fixed_slot_date(
                            rule.anchor_date,rule.frequency,rule.interval,rule.weekdays,slot+1,rule.end_date) ELSE NULL END;
                        expiry:=CASE WHEN expiry_date IS NOT NULL THEN recurrence_private.reconciliation_boundary(expiry_date,rule.timezone) ELSE NULL END;
                        SELECT coalesce(max(t.project_position),0)+1024 INTO project_order FROM public.tasks t
                            WHERE t.user_id=series.user_id AND t.project_id IS NOT DISTINCT FROM series.template_project_id;
                        SELECT coalesce(max(t.planned_position),0)+1024 INTO planned_order FROM public.tasks t
                            WHERE t.user_id=series.user_id AND coalesce(t.planned_date,t.due_date)=nominal;
                        task_id:=gen_random_uuid();
                        INSERT INTO public.tasks(id,user_id,title,description,project_id,planned_date,due_date,project_position,planned_position,
                            recurring_series_id,recurrence_rule_id,recurrence_index,original_scheduled_date,original_available_at,
                            original_expires_on,original_expires_at,recurrence_policy,keep_outstanding_override,recurrence_outcome,
                            recurrence_revision,recurrence_calendar_anchor_date,status,is_done,outcome_effective_at,outcome_recorded_at)
                        VALUES(task_id,series.user_id,series.template_title,series.template_description,series.template_project_id,
                            CASE WHEN rule.date_field='planned_date' THEN nominal ELSE NULL END,
                            CASE WHEN rule.date_field='due_date' THEN nominal ELSE NULL END,project_order,planned_order,
                            series.id,rule.id,slot,nominal,activation,expiry_date,expiry,rule.unfinished_policy,false,
                            CASE WHEN expiry<=cutoff THEN 'missed' ELSE 'pending' END,1,rule.anchor_date,
                            CASE WHEN expiry<=cutoff THEN 'cancelled' ELSE 'todo' END,false,
                            CASE WHEN expiry<=cutoff THEN expiry ELSE NULL END,CASE WHEN expiry<=cutoff THEN clock_timestamp() ELSE NULL END);
                        generated:=generated+1; affected:=array_append(affected,task_id);
                    END IF;
                    processed:=processed+1;
                    UPDATE public.recurring_series s SET last_generated_rule_id=rule.id,last_generated_index=slot WHERE s.id=series.id;
                    slot:=slot+1;
                END LOOP;
                INSERT INTO recurrence_private.generation_progress(series_id,rule_id,user_id,next_index,updated_at)
                    VALUES(series.id,rule.id,series.user_id,slot,clock_timestamp())
                    ON CONFLICT(rule_id) DO UPDATE SET next_index=excluded.next_index,updated_at=excluded.updated_at;
                progress:=progress||jsonb_build_array(jsonb_build_object('series_id',series.id,'rule_id',rule.id,'next_index',slot));
            END LOOP;
            EXCEPTION WHEN SQLSTATE 'P7501' THEN
                -- This subtransaction rolls back only this series's generation.
                -- PL/pgSQL counters survive rollback and must be restored too.
                blocked_attempt_units:=blocked_attempt_units+least(slot_limit-processed_before_generation-blocked_attempt_units,
                    processed-processed_before_generation+1);
                processed:=processed_before_generation; generated:=generated_before;
                affected:=affected_before; progress:=progress_before; series_blocked:=true;
            END;
        END IF;
        next_work:=recurrence_private.series_next_work(series);
        IF next_work='-infinity'::timestamptz THEN
            series_blocked:=true;
            -- Frozen expiry does not require resolving any new civil boundary.
            SELECT min(t.original_expires_at) INTO next_work FROM public.tasks t
                WHERE t.recurring_series_id=series.id AND t.user_id=series.user_id
                    AND t.recurrence_outcome='pending' AND t.recurrence_policy='replace' AND NOT t.keep_outstanding_override;
        END IF;
        UPDATE public.recurring_series s SET generation_revision=s.generation_revision+1,updated_at=clock_timestamp(),
            next_work_at=next_work,reconciled_through=CASE WHEN NOT series_blocked AND (next_work IS NULL OR next_work>cutoff) THEN cutoff ELSE s.reconciled_through END
            WHERE s.id=series.id;
        INSERT INTO recurrence_private.reconciliation_turns(series_id,user_id,last_attempt,boundary_blocked_at)
            VALUES(series.id,series.user_id,clock_timestamp(),CASE WHEN series_blocked THEN clock_timestamp() END)
            ON CONFLICT(series_id) DO UPDATE SET last_attempt=excluded.last_attempt,
                boundary_blocked_at=coalesce(reconciliation_turns.boundary_blocked_at,excluded.boundary_blocked_at);
    END LOOP;
    -- Includes locked/skipped candidates: contention never reports false completion.
    SELECT EXISTS(SELECT FROM public.recurring_series s WHERE (owner_id IS NULL OR s.user_id=owner_id)
        AND recurrence_private.series_next_work(s)<=cutoff) INTO remaining;
    SELECT count(*) INTO blocked_count FROM recurrence_private.reconciliation_turns t
        WHERE t.boundary_blocked_at IS NOT NULL AND (owner_id IS NULL OR t.user_id=owner_id);
    SELECT coalesce(jsonb_agg(t.series_id),'[]'::jsonb) INTO blocked_ids FROM (
        SELECT b.series_id FROM recurrence_private.reconciliation_turns b
        WHERE b.boundary_blocked_at IS NOT NULL AND (owner_id IS NULL OR b.user_id=owner_id)
        ORDER BY b.series_id LIMIT 32) t;
    remaining:=remaining OR blocked_count>0;
    UPDATE recurrence_private.reconciliation_budgets b SET processed=transaction_used+batch_state.processed+blocked_attempt_units
        WHERE b.transaction_id=batch_state.transaction_id;
    RETURN jsonb_build_object('cutoff',cutoff,'processed_slots',processed,'generated',generated,'expired_existing',expired,
        'selected_series',series_count,'visited_rules',rules_seen,'affected_task_ids',affected,'progress',progress,
        'blocked_attempt_units',blocked_attempt_units,'transaction_budget_remaining',100-transaction_used-processed-blocked_attempt_units,'requested_slot_limit',requested_limit,
        'blocked_series_count',blocked_count,'blocked_series_ids',blocked_ids,
        'blocked_reason',CASE WHEN blocked_count>0 THEN 'invalid_boundary_requires_repair' END,
        'catch_up_required',remaining,'deadline_reached',deadline_reached,
        'limit_reached',remaining AND (processed+blocked_attempt_units>=slot_limit OR series_count>=series_limit OR rules_seen>=32 OR deadline_reached),
        'contention_or_remaining_work',remaining,'refresh_required',true);
END;
$$;

CREATE FUNCTION public.catch_up_recurring_tasks(p_slot_limit integer DEFAULT 100,p_series_limit integer DEFAULT 32)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' SET row_security=on SET timezone='UTC' SET lock_timeout='2s'
AS $$
DECLARE owner_id uuid:=recurrence_private.request_owner();
BEGIN
    IF owner_id IS NULL THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Not authenticated'; END IF;
    RETURN recurrence_private.reconcile_batch(owner_id,p_slot_limit,p_series_limit);
END;
$$;
CREATE FUNCTION recurrence_private.run_reconciliation_batch(p_slot_limit integer DEFAULT 100,p_series_limit integer DEFAULT 32)
RETURNS jsonb LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path='' SET row_security=on SET timezone='UTC' SET lock_timeout='2s'
AS $$ SELECT recurrence_private.reconcile_batch(NULL,p_slot_limit,p_series_limit) $$;

REVOKE ALL ON FUNCTION recurrence_private.reconciliation_boundary(date,text),recurrence_private.first_required_index(public.recurring_rule_versions),
    recurrence_private.rule_next_work(public.recurring_rule_versions),recurrence_private.series_next_work(public.recurring_series),
    recurrence_private.reconcile_batch(uuid,integer,integer),recurrence_private.run_reconciliation_batch(integer,integer),
    public.catch_up_recurring_tasks(integer,integer) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION recurrence_private.reconciliation_boundary(date,text),recurrence_private.first_required_index(public.recurring_rule_versions),
    recurrence_private.rule_next_work(public.recurring_rule_versions),recurrence_private.series_next_work(public.recurring_series),
    recurrence_private.reconcile_batch(uuid,integer,integer) TO recurrence_reconciler;
GRANT CREATE ON SCHEMA public,recurrence_private TO recurrence_reconciler;
ALTER FUNCTION public.catch_up_recurring_tasks(integer,integer) OWNER TO recurrence_reconciler;
ALTER FUNCTION recurrence_private.run_reconciliation_batch(integer,integer) OWNER TO recurrence_reconciler;
REVOKE CREATE ON SCHEMA public,recurrence_private FROM recurrence_reconciler;
SET LOCAL ROLE recurrence_reconciler;
REVOKE ALL ON FUNCTION public.catch_up_recurring_tasks(integer,integer),recurrence_private.run_reconciliation_batch(integer,integer)
    FROM PUBLIC,anon,authenticated,service_role;
RESET ROLE;
REVOKE recurrence_reconciler FROM postgres;
COMMIT;
