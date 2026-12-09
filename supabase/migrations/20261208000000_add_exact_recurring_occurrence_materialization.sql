-- Exact, owner-authorized projection materialization. Client execution remains closed.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
DO $$ BEGIN IF current_user<>'postgres' THEN RAISE EXCEPTION 'Exact occurrence materialization installation requires postgres'; END IF; END $$;

CREATE ROLE recurrence_materializer NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
GRANT recurrence_materializer TO postgres WITH SET TRUE, INHERIT FALSE;
SET LOCAL ROLE recurrence_materializer;
ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
RESET ROLE;

GRANT USAGE ON SCHEMA public,recurrence_private TO recurrence_materializer;
GRANT SELECT ON public.recurring_series,public.recurring_rule_versions TO recurrence_materializer;
GRANT UPDATE(generation_revision,updated_at) ON public.recurring_series TO recurrence_materializer;
GRANT SELECT(id,user_id,project_id,planned_date,due_date,project_position,planned_position,
    recurring_series_id,recurrence_rule_id,recurrence_index,original_scheduled_date,original_available_at,
    original_expires_on,original_expires_at,recurrence_policy,keep_outstanding_override,recurrence_outcome,
    recurrence_revision,recurrence_calendar_anchor_date,generated_from_task_id,recurrence_advanced_at,
    is_done,status,completed_at,outcome_effective_at,outcome_recorded_at) ON public.tasks TO recurrence_materializer;
GRANT INSERT(id,user_id,title,description,project_id,planned_date,due_date,project_position,planned_position,
    recurring_series_id,recurrence_rule_id,recurrence_index,original_scheduled_date,original_available_at,
    original_expires_on,original_expires_at,recurrence_policy,keep_outstanding_override,recurrence_outcome,
    recurrence_revision,recurrence_calendar_anchor_date,status,is_done,outcome_effective_at,outcome_recorded_at)
    ON public.tasks TO recurrence_materializer;
GRANT SELECT ON recurrence_private.action_receipts TO recurrence_materializer;
GRANT INSERT(user_id,request_id,operation,series_id,task_id,request,applied_revision,affected_task_ids)
    ON recurrence_private.action_receipts TO recurrence_materializer;
GRANT SELECT(rule_id,next_index,user_id,series_id) ON recurrence_private.generation_progress TO recurrence_materializer;
GRANT SELECT(series_id,user_id,boundary_blocked_at)
    ON recurrence_private.reconciliation_turns TO recurrence_materializer;

CREATE POLICY materializer_series_read ON public.recurring_series FOR SELECT TO recurrence_materializer
    USING(user_id=(SELECT recurrence_private.request_owner()));
CREATE POLICY materializer_series_update ON public.recurring_series FOR UPDATE TO recurrence_materializer
    USING(user_id=(SELECT recurrence_private.request_owner()))
    WITH CHECK(user_id=(SELECT recurrence_private.request_owner()));
CREATE POLICY materializer_rule_read ON public.recurring_rule_versions FOR SELECT TO recurrence_materializer
    USING(user_id=(SELECT recurrence_private.request_owner()));
CREATE POLICY materializer_task_read ON public.tasks FOR SELECT TO recurrence_materializer
    USING(user_id=(SELECT recurrence_private.request_owner()));
CREATE POLICY materializer_task_insert ON public.tasks FOR INSERT TO recurrence_materializer
    WITH CHECK(user_id=(SELECT recurrence_private.request_owner()) AND recurring_series_id IS NOT NULL
        AND recurrence_rule_id IS NOT NULL AND generated_from_task_id IS NULL);
CREATE POLICY materializer_receipt_read ON recurrence_private.action_receipts FOR SELECT TO recurrence_materializer
    USING(user_id=(SELECT recurrence_private.request_owner()));
CREATE POLICY materializer_receipt_insert ON recurrence_private.action_receipts FOR INSERT TO recurrence_materializer
    WITH CHECK(user_id=(SELECT recurrence_private.request_owner()) AND operation='ensure');
CREATE POLICY materializer_progress_read ON recurrence_private.generation_progress FOR SELECT TO recurrence_materializer
    USING(user_id=(SELECT recurrence_private.request_owner()));
CREATE POLICY materializer_blocked_read ON recurrence_private.reconciliation_turns FOR SELECT TO recurrence_materializer
    USING(user_id=(SELECT recurrence_private.request_owner()));

GRANT EXECUTE ON FUNCTION recurrence_private.request_owner(),recurrence_private.resolve_boundary(date,text),
    recurrence_private.fixed_slot_date(date,text,integer,smallint[],bigint,date),
    recurrence_private.first_required_index(public.recurring_rule_versions),recurrence_private.valid_timezone(text),
    recurrence_private.valid_weekdays(smallint[]),recurrence_private.reconciliation_boundary(date,text)
    TO recurrence_materializer;

CREATE FUNCTION recurrence_private.ensure_recurring_occurrence(
    p_series_id uuid,p_rule_id uuid,p_slot_index bigint,p_request_id uuid,p_expected_series_revision bigint
)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=''
AS $$
DECLARE
    owner_id uuid:=recurrence_private.request_owner();
    series public.recurring_series%ROWTYPE;
    rule public.recurring_rule_versions%ROWTYPE;
    receipt recurrence_private.action_receipts%ROWTYPE;
    existing_task record;
    receipt_snapshot record;
    request jsonb;
    resolution text;
    cutoff timestamptz;
    nominal date;
    local_today date;
    horizon_through date;
    available_at timestamptz;
    expiry_date date;
    expiry_at timestamptz;
    task_id uuid;
    project_order numeric;
    planned_order numeric;
    next_index bigint;
    current_task_revision bigint;
    current_outcome text;
BEGIN
    IF owner_id IS NULL THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Not authenticated'; END IF;
    IF p_series_id IS NULL OR p_rule_id IS NULL OR p_request_id IS NULL OR p_expected_series_revision IS NULL
       OR p_expected_series_revision<1 OR p_slot_index IS NULL OR p_slot_index NOT BETWEEN 0 AND 3652059 THEN
        RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid exact occurrence materialization request';
    END IF;
    request:=jsonb_build_object('series_id',p_series_id,'rule_id',p_rule_id,'slot_index',p_slot_index,
        'series_revision',p_expected_series_revision);
    -- Request lock precedes the series lock in every lifecycle writer.
    PERFORM pg_advisory_xact_lock(hashtextextended(owner_id::text||':'||p_request_id::text,0));
    SELECT r.* INTO receipt FROM recurrence_private.action_receipts r
        WHERE r.user_id=owner_id AND r.request_id=p_request_id;
    IF FOUND THEN
        IF receipt.operation<>'ensure' OR (receipt.request-'resolution') IS DISTINCT FROM request THEN
            RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Request ID was already used with different parameters';
        END IF;
        resolution:='receipt_replay';
        task_id:=receipt.task_id;
        SELECT s AS series_row,t.recurrence_revision AS task_revision,t.recurrence_outcome AS outcome
            INTO receipt_snapshot
            FROM public.recurring_series s JOIN public.tasks t
              ON t.id=receipt.task_id AND t.recurring_series_id=s.id AND t.user_id=s.user_id
            WHERE s.id=receipt.series_id AND s.user_id=owner_id;
        IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='RECURRENCE_RECEIPT_TARGET_MISSING'; END IF;
        series:=receipt_snapshot.series_row;
        current_task_revision:=receipt_snapshot.task_revision;
        current_outcome:=receipt_snapshot.outcome;
    ELSE
        SELECT s.* INTO series FROM public.recurring_series s WHERE s.id=p_series_id AND s.user_id=owner_id FOR UPDATE;
        IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Series not found or access denied'; END IF;
        SELECT r.* INTO rule FROM public.recurring_rule_versions r
            WHERE r.id=p_rule_id AND r.series_id=series.id AND r.user_id=owner_id;
        IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Rule not found or access denied'; END IF;
        IF rule.mode<>'fixed' OR series.mode<>'fixed' THEN
            RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Only fixed occurrences can be materialized';
        END IF;

        -- Resolve an already materialized identity before freshness/window checks.
        -- It is a read-only canonical lookup, even if the task or series changed later.
        SELECT t.id,t.original_scheduled_date,t.original_available_at,t.recurrence_calendar_anchor_date,
            t.recurrence_policy,t.generated_from_task_id,t.recurrence_advanced_at,t.recurrence_revision,t.recurrence_outcome
            INTO existing_task FROM public.tasks t WHERE t.user_id=owner_id
            AND t.recurring_series_id=series.id AND t.recurrence_rule_id=rule.id AND t.recurrence_index=p_slot_index;
        IF FOUND THEN
            nominal:=recurrence_private.fixed_slot_date(rule.anchor_date,rule.frequency,rule.interval,rule.weekdays,p_slot_index,rule.end_date);
            IF nominal IS NULL OR existing_task.original_scheduled_date IS DISTINCT FROM nominal
               OR existing_task.recurrence_calendar_anchor_date IS DISTINCT FROM rule.anchor_date
               OR existing_task.recurrence_policy IS DISTINCT FROM rule.unfinished_policy
               OR existing_task.generated_from_task_id IS NOT NULL OR existing_task.recurrence_advanced_at IS NOT NULL THEN
                RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='RECURRENCE_SLOT_IDENTITY_INCONSISTENT';
            END IF;
            task_id:=existing_task.id;
            current_task_revision:=existing_task.recurrence_revision;
            current_outcome:=existing_task.recurrence_outcome;
            resolution:='existing_slot';
        ELSE
            IF series.generation_revision<>p_expected_series_revision THEN
                RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Series changed; refresh before materializing';
            END IF;
            IF series.state<>'active' THEN
                RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Only an Active fixed series can create an occurrence';
            END IF;
            IF EXISTS(SELECT FROM recurrence_private.reconciliation_turns t
                WHERE t.series_id=series.id AND t.user_id=owner_id AND t.boundary_blocked_at IS NOT NULL) THEN
                RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='RECURRENCE_BOUNDARY_REPAIR_REQUIRED';
            END IF;
            IF NOT recurrence_private.valid_timezone(rule.timezone) THEN
                RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid recurrence timezone';
            END IF;
            cutoff:=clock_timestamp();
            local_today:=(cutoff AT TIME ZONE rule.timezone)::date;
            horizon_through:=CASE WHEN local_today>DATE '9999-12-31'-89 THEN DATE '9999-12-31' ELSE local_today+89 END;
            nominal:=recurrence_private.fixed_slot_date(rule.anchor_date,rule.frequency,rule.interval,rule.weekdays,p_slot_index,rule.end_date);
            IF nominal IS NULL THEN
                RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Requested slot is outside its fixed rule date range';
            END IF;
            available_at:=recurrence_private.resolve_boundary(nominal,rule.timezone);
            IF nominal<local_today OR nominal>horizon_through
               OR p_slot_index<coalesce(recurrence_private.first_required_index(rule),9223372036854775807::bigint)
               OR available_at<rule.generation_from OR (rule.version_no=1 AND available_at=rule.generation_from)
               OR (rule.generation_until IS NOT NULL AND available_at>=rule.generation_until) THEN
                RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Requested slot is outside its current fixed projection window';
            END IF;
            SELECT p.next_index INTO next_index FROM recurrence_private.generation_progress p
                WHERE p.rule_id=rule.id AND p.series_id=series.id AND p.user_id=owner_id;
            IF FOUND AND next_index IS NOT NULL AND p_slot_index<next_index THEN
                RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='RECURRENCE_SLOT_MISSING_BEHIND_GENERATION_CURSOR';
            END IF;
            IF rule.unfinished_policy='replace' THEN
                expiry_date:=recurrence_private.fixed_slot_date(rule.anchor_date,rule.frequency,rule.interval,rule.weekdays,p_slot_index+1,rule.end_date);
                IF expiry_date IS NOT NULL THEN
                    expiry_at:=recurrence_private.resolve_boundary(expiry_date,rule.timezone);
                    IF expiry_at<=cutoff THEN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Requested occurrence has expired'; END IF;
                END IF;
            END IF;
            SELECT coalesce(max(t.project_position),0)+1024 INTO project_order FROM public.tasks t
                WHERE t.user_id=owner_id AND t.project_id IS NOT DISTINCT FROM series.template_project_id;
            SELECT coalesce(max(t.planned_position),0)+1024 INTO planned_order FROM public.tasks t
                WHERE t.user_id=owner_id AND coalesce(t.planned_date,t.due_date)=nominal;
            task_id:=gen_random_uuid();
            INSERT INTO public.tasks(id,user_id,title,description,project_id,planned_date,due_date,project_position,planned_position,
                recurring_series_id,recurrence_rule_id,recurrence_index,original_scheduled_date,original_available_at,
                original_expires_on,original_expires_at,recurrence_policy,keep_outstanding_override,recurrence_outcome,
                recurrence_revision,recurrence_calendar_anchor_date,status,is_done)
            VALUES(task_id,owner_id,series.template_title,series.template_description,series.template_project_id,
                CASE WHEN rule.date_field='planned_date' THEN nominal END,
                CASE WHEN rule.date_field='due_date' THEN nominal END,project_order,planned_order,
                series.id,rule.id,p_slot_index,nominal,available_at,expiry_date,expiry_at,rule.unfinished_policy,
                false,'pending',1,rule.anchor_date,'todo',false);
            UPDATE public.recurring_series s SET generation_revision=s.generation_revision+1,updated_at=cutoff
                WHERE s.id=series.id RETURNING s.* INTO series;
            current_task_revision:=1;
            current_outcome:='pending';
            resolution:='created';
        END IF;
        INSERT INTO recurrence_private.action_receipts(user_id,request_id,operation,series_id,task_id,request,applied_revision,affected_task_ids)
            VALUES(owner_id,p_request_id,'ensure',series.id,task_id,request||jsonb_build_object('resolution',resolution),
                series.generation_revision,ARRAY[task_id]) RETURNING * INTO receipt;
    END IF;
    RETURN jsonb_build_object('operation','ensure','series_id',receipt.series_id,'rule_id',p_rule_id,
        'slot_index',p_slot_index,'task_id',task_id,'affected_task_ids',receipt.affected_task_ids,
        'resolution',coalesce(receipt.request->>'resolution',resolution),'receipt_replayed',resolution='receipt_replay',
        'applied_revision',receipt.applied_revision,'current_series_revision',series.generation_revision,
        'current_task_revision',current_task_revision,'current_outcome',current_outcome,'refresh_required',true);
END;
$$;
REVOKE ALL ON FUNCTION recurrence_private.ensure_recurring_occurrence(uuid,uuid,bigint,uuid,bigint) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION recurrence_private.ensure_recurring_occurrence(uuid,uuid,bigint,uuid,bigint) TO recurrence_materializer;

CREATE FUNCTION public.ensure_recurring_occurrence(
    p_series_id uuid,p_rule_id uuid,p_slot_index bigint,p_request_id uuid,p_expected_series_revision bigint
)
RETURNS jsonb LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path='' SET row_security=on
    SET timezone='UTC' SET lock_timeout='5s' SET statement_timeout='10s'
AS $$ SELECT recurrence_private.ensure_recurring_occurrence(p_series_id,p_rule_id,p_slot_index,p_request_id,p_expected_series_revision) $$;
GRANT recurrence_materializer TO postgres WITH SET TRUE,INHERIT FALSE;
GRANT CREATE ON SCHEMA public TO recurrence_materializer;
ALTER FUNCTION public.ensure_recurring_occurrence(uuid,uuid,bigint,uuid,bigint) OWNER TO recurrence_materializer;
REVOKE CREATE ON SCHEMA public FROM recurrence_materializer;
SET LOCAL ROLE recurrence_materializer;
REVOKE ALL ON FUNCTION public.ensure_recurring_occurrence(uuid,uuid,bigint,uuid,bigint) FROM PUBLIC,anon,authenticated,service_role;
RESET ROLE;
REVOKE recurrence_materializer FROM postgres;

CREATE OR REPLACE FUNCTION recurrence_private.guard_task_recurrence()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
    rule public.recurring_rule_versions%ROWTYPE;
    metadata_changed boolean;
    is_conversion boolean := false;
    is_outcome boolean := current_user = 'recurrence_outcome_executor';
    is_reconciliation boolean := current_user = 'recurrence_reconciler';
    is_resume boolean := current_user = 'recurrence_completion_resumer' AND TG_OP='INSERT';
    is_materializer boolean := current_user = 'recurrence_materializer' AND TG_OP='INSERT';
    resume_series public.recurring_series%ROWTYPE;
    materializer_series public.recurring_series%ROWTYPE;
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
        IF current_user <> 'postgres' AND NOT is_conversion AND NOT is_outcome AND NOT is_reconciliation AND NOT is_resume AND NOT is_materializer THEN
            RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Recurring creation requires an authorized recurrence operation';
        END IF;
        SELECT * INTO rule FROM public.recurring_rule_versions WHERE id = NEW.recurrence_rule_id
            AND series_id = NEW.recurring_series_id AND user_id = NEW.user_id;
        IF NOT FOUND THEN
            RAISE EXCEPTION USING ERRCODE = '23503', MESSAGE = 'Occurrence requires a rule in this owned series';
        END IF;
        IF is_resume THEN
            SELECT s.* INTO STRICT resume_series FROM public.recurring_series s WHERE s.id=NEW.recurring_series_id AND s.user_id=NEW.user_id;
            IF resume_series.state<>'paused' OR resume_series.mode<>'after_completion' OR resume_series.advancing_task_id IS NOT NULL
               OR resume_series.current_rule_id<>rule.id OR rule.mode<>'after_completion' OR rule.version_no<=1 OR rule.generation_until IS NOT NULL
               OR NEW.generated_from_task_id IS NOT NULL OR NEW.recurrence_index<>0 OR NEW.recurrence_advanced_at IS NOT NULL
               OR NEW.recurrence_calendar_anchor_date IS DISTINCT FROM rule.anchor_date
               OR NEW.recurrence_outcome<>'pending' OR NEW.is_done OR NEW.status<>'todo' OR NEW.completed_at IS NOT NULL
               OR NEW.recurrence_revision<>1 OR NEW.keep_outstanding_override OR NEW.recurrence_policy IS NOT NULL
               OR NEW.original_expires_on IS NOT NULL OR NEW.original_expires_at IS NOT NULL
               OR NEW.outcome_effective_at IS NOT NULL OR NEW.outcome_recorded_at IS NOT NULL
               OR NEW.title IS DISTINCT FROM resume_series.template_title OR NEW.description IS DISTINCT FROM resume_series.template_description
               OR NEW.project_id IS DISTINCT FROM resume_series.template_project_id
               OR NEW.planned_date IS DISTINCT FROM (CASE WHEN rule.date_field='planned_date' THEN NEW.original_scheduled_date END)
               OR NEW.due_date IS DISTINCT FROM (CASE WHEN rule.date_field='due_date' THEN NEW.original_scheduled_date END)
               OR NEW.original_scheduled_date<(rule.generation_from AT TIME ZONE rule.timezone)::date
               OR (rule.end_date IS NOT NULL AND NEW.original_scheduled_date>rule.end_date)
               OR NEW.project_position IS NULL OR NEW.planned_position IS NULL
               OR NEW.project_position::text IN ('NaN','Infinity','-Infinity') OR NEW.planned_position::text IN ('NaN','Infinity','-Infinity')
               OR EXISTS(SELECT FROM public.tasks t WHERE t.recurring_series_id=resume_series.id AND t.user_id=NEW.user_id
                    AND t.recurrence_outcome='pending' AND t.recurrence_advanced_at IS NULL)
               OR NOT EXISTS(SELECT FROM recurrence_private.completion_restart_origins o WHERE o.task_id=NEW.id AND o.user_id=NEW.user_id
                    AND o.series_id=resume_series.id AND o.rule_id=rule.id AND o.activation_at=rule.generation_from) THEN
                RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Completion resumer may insert only its authorized pending restart root';
            END IF;
            PERFORM recurrence_private.completion_successor_date(rule,NEW.original_scheduled_date,NEW.recurrence_calendar_anchor_date);
        END IF;
        IF is_materializer THEN
            SELECT s.* INTO STRICT materializer_series FROM public.recurring_series s
                WHERE s.id=NEW.recurring_series_id AND s.user_id=NEW.user_id;
            IF materializer_series.state<>'active' OR materializer_series.mode<>'fixed' OR rule.mode<>'fixed'
               OR NEW.generated_from_task_id IS NOT NULL OR NEW.recurrence_advanced_at IS NOT NULL
               OR NEW.recurrence_index NOT BETWEEN 0 AND 3652059
               OR NEW.recurrence_index<recurrence_private.first_required_index(rule)
               OR NEW.original_scheduled_date IS DISTINCT FROM recurrence_private.fixed_slot_date(
                    rule.anchor_date,rule.frequency,rule.interval,rule.weekdays,NEW.recurrence_index,rule.end_date)
               OR NEW.original_available_at IS DISTINCT FROM recurrence_private.resolve_boundary(NEW.original_scheduled_date,rule.timezone)
               OR NEW.original_available_at<rule.generation_from
               OR (rule.version_no=1 AND NEW.original_available_at=rule.generation_from)
               OR (rule.generation_until IS NOT NULL AND NEW.original_available_at>=rule.generation_until)
               OR NEW.recurrence_calendar_anchor_date IS DISTINCT FROM rule.anchor_date
               OR NEW.recurrence_policy IS DISTINCT FROM rule.unfinished_policy
               OR NEW.recurrence_outcome<>'pending' OR NEW.is_done OR NEW.status<>'todo' OR NEW.completed_at IS NOT NULL
               OR NEW.outcome_effective_at IS NOT NULL OR NEW.outcome_recorded_at IS NOT NULL
               OR NEW.recurrence_revision<>1 OR NEW.keep_outstanding_override
               OR NEW.title IS DISTINCT FROM materializer_series.template_title
               OR NEW.description IS DISTINCT FROM materializer_series.template_description
               OR NEW.project_id IS DISTINCT FROM materializer_series.template_project_id
               OR NEW.planned_date IS DISTINCT FROM (CASE WHEN rule.date_field='planned_date' THEN NEW.original_scheduled_date END)
               OR NEW.due_date IS DISTINCT FROM (CASE WHEN rule.date_field='due_date' THEN NEW.original_scheduled_date END)
               OR NEW.original_expires_on IS DISTINCT FROM (CASE WHEN rule.unfinished_policy='replace' THEN
                    recurrence_private.fixed_slot_date(rule.anchor_date,rule.frequency,rule.interval,rule.weekdays,NEW.recurrence_index+1,rule.end_date) END)
               OR NEW.project_position IS NULL OR NEW.planned_position IS NULL
               OR NEW.project_position::text IN ('NaN','Infinity','-Infinity') OR NEW.planned_position::text IN ('NaN','Infinity','-Infinity') THEN
                RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Materializer may only insert an exact pending fixed slot';
            END IF;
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
COMMIT;
