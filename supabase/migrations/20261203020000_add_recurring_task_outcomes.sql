-- Inactive outcome operations only. No worker, materialization API or client grant.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';
DO $$ BEGIN IF current_user <> 'postgres' THEN RAISE EXCEPTION 'Outcome installation requires postgres'; END IF; END $$;

ALTER TABLE public.tasks ADD COLUMN recurrence_advanced_at timestamptz
    CHECK (isfinite(recurrence_advanced_at)),
    ADD CONSTRAINT tasks_advancement_is_recurring CHECK (recurrence_advanced_at IS NULL OR recurring_series_id IS NOT NULL);

CREATE ROLE recurrence_outcome_executor NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
GRANT recurrence_outcome_executor TO postgres WITH SET TRUE, INHERIT FALSE;
SET LOCAL ROLE recurrence_outcome_executor;
ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
ALTER DEFAULT PRIVILEGES REVOKE ALL ON TABLES FROM PUBLIC, anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES REVOKE ALL ON SEQUENCES FROM PUBLIC, anon, authenticated, service_role;
RESET ROLE;
GRANT USAGE ON SCHEMA public, recurrence_private TO recurrence_outcome_executor;
GRANT SELECT ON public.tasks, public.recurring_series, public.recurring_rule_versions,
    recurrence_private.action_receipts TO recurrence_outcome_executor;
GRANT UPDATE (is_done,status,recurrence_outcome,outcome_effective_at,outcome_recorded_at,
    keep_outstanding_override,recurrence_advanced_at) ON public.tasks TO recurrence_outcome_executor;
GRANT INSERT (id,user_id,title,description,project_id,planned_date,due_date,project_position,planned_position,
    recurring_series_id,recurrence_rule_id,recurrence_index,original_scheduled_date,original_available_at,
    recurrence_policy,keep_outstanding_override,recurrence_outcome,recurrence_revision,
    recurrence_calendar_anchor_date,generated_from_task_id) ON public.tasks TO recurrence_outcome_executor;
GRANT UPDATE (generation_revision,advancing_task_id,next_work_at,last_generated_rule_id,last_generated_index,updated_at)
    ON public.recurring_series TO recurrence_outcome_executor;
GRANT INSERT ON recurrence_private.action_receipts TO recurrence_outcome_executor;
GRANT EXECUTE ON FUNCTION recurrence_private.request_owner(), recurrence_private.resolve_boundary(date,text), recurrence_private.valid_timezone(text)
    TO recurrence_outcome_executor;
CREATE POLICY recurrence_outcome_read ON public.tasks FOR SELECT TO recurrence_outcome_executor
    USING (user_id=(SELECT recurrence_private.request_owner()));
CREATE POLICY recurrence_outcome_update ON public.tasks FOR UPDATE TO recurrence_outcome_executor
    USING (user_id=(SELECT recurrence_private.request_owner()) AND recurring_series_id IS NOT NULL)
    WITH CHECK (user_id=(SELECT recurrence_private.request_owner()) AND recurring_series_id IS NOT NULL);
CREATE POLICY recurrence_outcome_insert ON public.tasks FOR INSERT TO recurrence_outcome_executor
    WITH CHECK (user_id=(SELECT recurrence_private.request_owner()) AND recurring_series_id IS NOT NULL AND generated_from_task_id IS NOT NULL);
CREATE POLICY recurrence_outcome_series_read ON public.recurring_series FOR SELECT TO recurrence_outcome_executor
    USING (user_id=(SELECT recurrence_private.request_owner()));
CREATE POLICY recurrence_outcome_series_update ON public.recurring_series FOR UPDATE TO recurrence_outcome_executor
    USING (user_id=(SELECT recurrence_private.request_owner())) WITH CHECK (user_id=(SELECT recurrence_private.request_owner()));
CREATE POLICY recurrence_outcome_rule_read ON public.recurring_rule_versions FOR SELECT TO recurrence_outcome_executor
    USING (user_id=(SELECT recurrence_private.request_owner()));
CREATE POLICY recurrence_outcome_receipt_read ON recurrence_private.action_receipts FOR SELECT TO recurrence_outcome_executor
    USING (user_id=(SELECT recurrence_private.request_owner()));
CREATE POLICY recurrence_outcome_receipt_insert ON recurrence_private.action_receipts FOR INSERT TO recurrence_outcome_executor
    WITH CHECK (user_id=(SELECT recurrence_private.request_owner()));

CREATE OR REPLACE FUNCTION recurrence_private.guard_task_recurrence()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
    rule public.recurring_rule_versions%ROWTYPE;
    metadata_changed boolean;
    is_conversion boolean := false;
    is_outcome boolean := current_user = 'recurrence_outcome_executor';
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
        IF current_user <> 'postgres' AND NOT is_conversion AND NOT is_outcome AND (metadata_changed OR (OLD.recurring_series_id IS NOT NULL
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
        IF current_user <> 'postgres' AND NOT is_conversion AND NOT is_outcome THEN
            RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Recurring creation requires an authorized recurrence operation';
        END IF;
        SELECT * INTO rule FROM public.recurring_rule_versions WHERE id = NEW.recurrence_rule_id
            AND series_id = NEW.recurring_series_id AND user_id = NEW.user_id;
        IF NOT FOUND THEN
            RAISE EXCEPTION USING ERRCODE = '23503', MESSAGE = 'Occurrence requires a rule in this owned series';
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
CREATE FUNCTION recurrence_private.replace_expired(policy text, keep_override boolean, expiry timestamptz, cutoff timestamptz)
RETURNS boolean LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path=''
AS $$ SELECT policy IS NOT DISTINCT FROM 'replace' AND NOT keep_override AND expiry IS NOT NULL AND expiry<=cutoff $$;

CREATE FUNCTION recurrence_private.completion_successor_date(rule public.recurring_rule_versions, base date, calendar_anchor date)
RETURNS date LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
    result date;
    months bigint;
    year integer;
    month integer;
BEGIN
    IF rule.mode IS DISTINCT FROM 'after_completion' OR rule.interval IS NULL OR rule.interval < 1
       OR base IS NULL OR calendar_anchor IS NULL
       OR calendar_anchor < DATE '0001-01-01' OR base > DATE '9999-12-31' OR calendar_anchor > base THEN
        RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid completion recurrence calculation';
    END IF;
    IF rule.frequency IN ('day','week') THEN
        months := rule.interval::bigint * CASE WHEN rule.frequency='week' THEN 7 ELSE 1 END;
        IF months > DATE '9999-12-31'-base THEN RETURN NULL; END IF;
        result := base+months::integer;
    ELSIF rule.frequency='month' THEN
        IF extract(day FROM base)::integer <> least(extract(day FROM calendar_anchor)::integer,
            extract(day FROM date_trunc('month',base::timestamp)+interval '1 month - 1 day')::integer) THEN
            RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Expected date does not match its calendar anchor';
        END IF;
        months := extract(year FROM base)::bigint*12+extract(month FROM base)::integer-1+rule.interval;
        IF months > 119999 THEN RETURN NULL; END IF;
        year := months/12; month := months%12+1;
        result := make_date(year,month,least(extract(day FROM calendar_anchor)::integer,
            extract(day FROM make_date(year,month,1)+interval '1 month - 1 day')::integer));
    ELSIF rule.frequency='year' THEN
        IF extract(month FROM base) <> extract(month FROM calendar_anchor)
           OR extract(day FROM base)::integer <> least(extract(day FROM calendar_anchor)::integer,
                extract(day FROM date_trunc('month',base::timestamp)+interval '1 month - 1 day')::integer) THEN
            RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Expected date does not match its calendar anchor';
        END IF;
        IF rule.interval > 9999-extract(year FROM base) THEN RETURN NULL; END IF;
        year := extract(year FROM base)::integer+rule.interval;
        month := extract(month FROM calendar_anchor)::integer;
        result := make_date(year,month,least(extract(day FROM calendar_anchor)::integer,
            extract(day FROM make_date(year,month,1)+interval '1 month - 1 day')::integer));
    ELSE
        RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid completion frequency';
    END IF;
    RETURN CASE WHEN rule.end_date IS NULL OR result<=rule.end_date THEN result ELSE NULL END;
END;
$$;

CREATE FUNCTION recurrence_private.apply_occurrence_outcome(operation text, task_id uuid, request_id uuid,
    expected_task_revision bigint, expected_series_revision bigint)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
    owner_id uuid := recurrence_private.request_owner();
    series_id uuid;
    series public.recurring_series%ROWTYPE;
    task public.tasks%ROWTYPE;
    rule public.recurring_rule_versions%ROWTYPE;
    receipt recurrence_private.action_receipts%ROWTYPE;
    request jsonb;
    cutoff timestamptz;
    advance boolean := false;
    next_date date;
    calendar_anchor date;
    successor_id uuid;
    next_index bigint;
    affected uuid[];
    project_order numeric;
    planned_order numeric;
BEGIN
    IF owner_id IS NULL THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Not authenticated'; END IF;
    IF operation IS NULL OR operation NOT IN ('complete','skip','restore') OR task_id IS NULL OR request_id IS NULL
       OR expected_task_revision IS NULL OR expected_task_revision<1 OR expected_series_revision IS NULL OR expected_series_revision<1 THEN
        RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid occurrence request';
    END IF;
    request := jsonb_build_object('task_id',task_id,'task_revision',expected_task_revision,'series_revision',expected_series_revision);
    PERFORM pg_advisory_xact_lock(hashtextextended(owner_id::text||':'||request_id::text,0));
    SELECT r.* INTO receipt FROM recurrence_private.action_receipts r WHERE r.user_id=owner_id AND r.request_id=apply_occurrence_outcome.request_id;
    IF FOUND THEN
        IF receipt.operation<>operation OR receipt.request IS DISTINCT FROM request THEN
            RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Request ID was already used with different parameters';
        END IF;
    ELSE
        -- Discover without taking the task lock, then lock series BEFORE task.
        SELECT t.recurring_series_id INTO series_id FROM public.tasks t WHERE t.id=task_id AND t.user_id=owner_id;
        IF series_id IS NULL THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Recurring task not found or access denied'; END IF;
        SELECT s.* INTO series FROM public.recurring_series s WHERE s.id=series_id AND s.user_id=owner_id FOR UPDATE;
        IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Series not found or access denied'; END IF;
        SELECT t.* INTO task FROM public.tasks t WHERE t.id=task_id AND t.user_id=owner_id AND t.recurring_series_id=series.id FOR UPDATE;
        IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Recurring task not found or access denied'; END IF;
        IF task.recurrence_revision<>expected_task_revision OR series.generation_revision<>expected_series_revision THEN
            RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Occurrence or series changed; refresh before retrying';
        END IF;
        cutoff := clock_timestamp();
        IF operation='restore' THEN
            IF task.recurrence_outcome<>'completed' THEN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Only completed occurrences can be restored'; END IF;
            UPDATE public.tasks t SET is_done=false,status='todo',recurrence_outcome='pending',
                outcome_effective_at=NULL,outcome_recorded_at=NULL,
                keep_outstanding_override=task.keep_outstanding_override OR recurrence_private.replace_expired(task.recurrence_policy,false,task.original_expires_at,cutoff),
                recurrence_advanced_at=CASE WHEN series.mode='after_completion' THEN coalesce(task.recurrence_advanced_at,cutoff) ELSE task.recurrence_advanced_at END
                WHERE t.id=task.id;
        ELSE
            IF task.recurrence_outcome<>'pending' THEN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Only pending occurrences can be completed or skipped'; END IF;
            IF recurrence_private.replace_expired(task.recurrence_policy,task.keep_outstanding_override,task.original_expires_at,cutoff) THEN
                RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='RECURRENCE_CATCH_UP_REQUIRED: occurrence expired; refresh and reconcile before acting';
            END IF;
            advance := series.mode='after_completion' AND task.recurrence_advanced_at IS NULL
                AND NOT EXISTS (SELECT FROM public.tasks t WHERE t.generated_from_task_id=task.id);
            IF advance AND series.advancing_task_id IS DISTINCT FROM task.id THEN
                RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Occurrence is not the advancing head';
            END IF;
            UPDATE public.tasks t SET is_done=(operation='complete'),
                status=CASE WHEN operation='complete' THEN 'done' ELSE 'cancelled' END,
                recurrence_outcome=CASE WHEN operation='complete' THEN 'completed' ELSE 'skipped' END,
                outcome_effective_at=CASE WHEN operation='complete' THEN statement_timestamp() ELSE cutoff END,
                outcome_recorded_at=cutoff,
                recurrence_advanced_at=CASE WHEN advance THEN cutoff ELSE task.recurrence_advanced_at END
                WHERE t.id=task.id RETURNING t.* INTO task;
            IF advance THEN
                SELECT r.* INTO STRICT rule FROM public.recurring_rule_versions r
                    WHERE r.id=series.current_rule_id AND r.series_id=series.id AND r.user_id=owner_id;
                calendar_anchor := CASE WHEN operation='complete' THEN (task.completed_at AT TIME ZONE rule.timezone)::date ELSE task.recurrence_calendar_anchor_date END;
                IF series.state='active' THEN
                    IF rule.generation_from>cutoff OR (rule.generation_until IS NOT NULL AND rule.generation_until<=cutoff) THEN
                        RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='RECURRENCE_RULE_NOT_APPLICABLE: refresh the current rule before acting';
                    END IF;
                    next_date := recurrence_private.completion_successor_date(rule,
                        CASE WHEN operation='complete' THEN calendar_anchor ELSE task.original_scheduled_date END,calendar_anchor);
                END IF;
                IF next_date IS NOT NULL THEN
                    SELECT coalesce(max(t.recurrence_index)+1,0) INTO next_index FROM public.tasks t
                        WHERE t.recurring_series_id=series.id AND t.recurrence_rule_id=rule.id;
                    SELECT coalesce(max(t.project_position),0)+1024 INTO project_order FROM public.tasks t
                        WHERE t.user_id=owner_id AND t.project_id IS NOT DISTINCT FROM series.template_project_id;
                    SELECT coalesce(max(t.planned_position),0)+1024 INTO planned_order FROM public.tasks t
                        WHERE t.user_id=owner_id AND coalesce(t.planned_date,t.due_date)=next_date;
                    successor_id := gen_random_uuid();
                    INSERT INTO public.tasks(id,user_id,title,description,project_id,planned_date,due_date,project_position,planned_position,
                        recurring_series_id,recurrence_rule_id,recurrence_index,original_scheduled_date,original_available_at,
                        recurrence_policy,keep_outstanding_override,recurrence_outcome,recurrence_revision,recurrence_calendar_anchor_date,generated_from_task_id)
                    VALUES (successor_id,owner_id,series.template_title,series.template_description,series.template_project_id,
                        CASE WHEN rule.date_field='planned_date' THEN next_date ELSE NULL END,
                        CASE WHEN rule.date_field='due_date' THEN next_date ELSE NULL END,project_order,planned_order,
                        series.id,rule.id,next_index,next_date,recurrence_private.resolve_boundary(next_date,rule.timezone),
                        NULL,false,'pending',1,calendar_anchor,task.id);
                END IF;
            END IF;
        END IF;
        UPDATE public.recurring_series s SET generation_revision=s.generation_revision+1,updated_at=cutoff,
            advancing_task_id=CASE WHEN advance THEN successor_id ELSE s.advancing_task_id END,
            next_work_at=CASE WHEN advance THEN NULL ELSE s.next_work_at END,
            last_generated_rule_id=CASE WHEN successor_id IS NOT NULL THEN rule.id ELSE s.last_generated_rule_id END,
            last_generated_index=CASE WHEN successor_id IS NOT NULL THEN next_index ELSE s.last_generated_index END
            WHERE s.id=series.id RETURNING s.* INTO series;
        affected := CASE WHEN successor_id IS NULL THEN ARRAY[task.id] ELSE ARRAY[task.id,successor_id] END;
        INSERT INTO recurrence_private.action_receipts(user_id,request_id,operation,series_id,task_id,request,applied_revision,affected_task_ids)
            VALUES (owner_id,request_id,operation,series.id,task.id,request,series.generation_revision,affected) RETURNING * INTO receipt;
    END IF;
    RETURN (SELECT jsonb_build_object('operation',receipt.operation,'task_id',t.id,'series_id',s.id,
        'affected_task_ids',receipt.affected_task_ids,'applied_revision',receipt.applied_revision,
        'current_task_revision',t.recurrence_revision,'current_series_revision',s.generation_revision,'refresh_required',true)
        FROM public.tasks t JOIN public.recurring_series s ON s.id=t.recurring_series_id AND s.user_id=t.user_id
        WHERE t.id=receipt.task_id AND t.user_id=owner_id AND s.id=receipt.series_id);
END;
$$;
REVOKE ALL ON FUNCTION recurrence_private.replace_expired(text,boolean,timestamptz,timestamptz),
    recurrence_private.completion_successor_date(public.recurring_rule_versions,date,date),
    recurrence_private.apply_occurrence_outcome(text,uuid,uuid,bigint,bigint) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION recurrence_private.replace_expired(text,boolean,timestamptz,timestamptz),
    recurrence_private.completion_successor_date(public.recurring_rule_versions,date,date),
    recurrence_private.apply_occurrence_outcome(text,uuid,uuid,bigint,bigint) TO recurrence_outcome_executor;

CREATE FUNCTION public.complete_recurring_occurrence(p_task_id uuid,p_request_id uuid,p_expected_task_revision bigint,p_expected_series_revision bigint)
RETURNS jsonb LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path='' SET row_security=on SET timezone='UTC' SET lock_timeout='5s'
AS $$ SELECT recurrence_private.apply_occurrence_outcome('complete',p_task_id,p_request_id,p_expected_task_revision,p_expected_series_revision) $$;
CREATE FUNCTION public.skip_recurring_occurrence(p_task_id uuid,p_request_id uuid,p_expected_task_revision bigint,p_expected_series_revision bigint)
RETURNS jsonb LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path='' SET row_security=on SET timezone='UTC' SET lock_timeout='5s'
AS $$ SELECT recurrence_private.apply_occurrence_outcome('skip',p_task_id,p_request_id,p_expected_task_revision,p_expected_series_revision) $$;
CREATE FUNCTION public.restore_recurring_occurrence(p_task_id uuid,p_request_id uuid,p_expected_task_revision bigint,p_expected_series_revision bigint)
RETURNS jsonb LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path='' SET row_security=on SET timezone='UTC' SET lock_timeout='5s'
AS $$ SELECT recurrence_private.apply_occurrence_outcome('restore',p_task_id,p_request_id,p_expected_task_revision,p_expected_series_revision) $$;
GRANT CREATE ON SCHEMA public TO recurrence_outcome_executor;
ALTER FUNCTION public.complete_recurring_occurrence(uuid,uuid,bigint,bigint) OWNER TO recurrence_outcome_executor;
ALTER FUNCTION public.skip_recurring_occurrence(uuid,uuid,bigint,bigint) OWNER TO recurrence_outcome_executor;
ALTER FUNCTION public.restore_recurring_occurrence(uuid,uuid,bigint,bigint) OWNER TO recurrence_outcome_executor;
REVOKE CREATE ON SCHEMA public FROM recurrence_outcome_executor;
SET LOCAL ROLE recurrence_outcome_executor;
REVOKE ALL ON FUNCTION public.complete_recurring_occurrence(uuid,uuid,bigint,bigint),
    public.skip_recurring_occurrence(uuid,uuid,bigint,bigint),public.restore_recurring_occurrence(uuid,uuid,bigint,bigint)
    FROM PUBLIC,anon,authenticated,service_role;
RESET ROLE;
REVOKE recurrence_outcome_executor FROM postgres;
COMMIT;
