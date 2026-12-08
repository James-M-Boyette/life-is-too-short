-- Inactive completion Resume; intentional roots have permanent private origins.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
DO $$ BEGIN IF current_user<>'postgres' THEN RAISE EXCEPTION 'Completion Resume requires postgres'; END IF; END $$;
LOCK TABLE public.tasks,public.recurring_series,public.recurring_rule_versions IN SHARE ROW EXCLUSIVE MODE;
DO $$ BEGIN
    IF EXISTS(SELECT FROM public.tasks t JOIN public.recurring_rule_versions r ON r.id=t.recurrence_rule_id
        WHERE r.mode='after_completion' AND t.generated_from_task_id IS NULL AND (r.version_no<>1 OR t.recurrence_index<>0)) THEN
        RAISE EXCEPTION 'Unexplained completion roots; inspect history before installation';
    END IF;
END $$;
CREATE ROLE recurrence_completion_resumer NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
GRANT recurrence_completion_resumer TO postgres WITH SET TRUE,INHERIT FALSE;
SET LOCAL ROLE recurrence_completion_resumer;
ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
ALTER DEFAULT PRIVILEGES REVOKE ALL ON TABLES FROM PUBLIC,anon,authenticated,service_role;
RESET ROLE;
GRANT USAGE ON SCHEMA public,recurrence_private TO recurrence_completion_resumer;
GRANT SELECT ON public.recurring_series,public.recurring_rule_versions,recurrence_private.action_receipts TO recurrence_completion_resumer;
GRANT SELECT(id,user_id,recurring_series_id,recurrence_rule_id,recurrence_index,original_scheduled_date,
    original_expires_on,original_expires_at,recurrence_policy,keep_outstanding_override,recurrence_outcome,recurrence_advanced_at,
    recurrence_calendar_anchor_date,generated_from_task_id,project_id,planned_date,due_date,project_position,planned_position)
    ON public.tasks TO recurrence_completion_resumer;
GRANT INSERT(id,user_id,title,description,project_id,planned_date,due_date,project_position,planned_position,recurring_series_id,
    recurrence_rule_id,recurrence_index,original_scheduled_date,original_available_at,recurrence_policy,keep_outstanding_override,
    recurrence_outcome,recurrence_revision,recurrence_calendar_anchor_date,generated_from_task_id) ON public.tasks TO recurrence_completion_resumer;
GRANT UPDATE(state,current_rule_id,advancing_task_id,generation_revision,last_generated_rule_id,last_generated_index,next_work_at,updated_at)
    ON public.recurring_series TO recurrence_completion_resumer;
GRANT INSERT(id,user_id,series_id,version_no,mode,frequency,interval,weekdays,anchor_date,end_date,date_field,timezone,unfinished_policy,generation_from)
    ON public.recurring_rule_versions TO recurrence_completion_resumer;
GRANT INSERT(user_id,request_id,operation,series_id,task_id,request,applied_revision,affected_task_ids) ON recurrence_private.action_receipts TO recurrence_completion_resumer;
GRANT SELECT(series_id,user_id,boundary_blocked_at) ON recurrence_private.reconciliation_turns TO recurrence_completion_resumer;
GRANT EXECUTE ON FUNCTION recurrence_private.request_owner(),recurrence_private.normalize_completion_revision(jsonb),
    recurrence_private.completion_successor_date(public.recurring_rule_versions,date,date),recurrence_private.resolve_boundary(date,text),
    recurrence_private.valid_timezone(text),recurrence_private.valid_weekdays(smallint[]) TO recurrence_completion_resumer;
CREATE POLICY completion_resumer_task_read ON public.tasks FOR SELECT TO recurrence_completion_resumer USING(user_id=(SELECT recurrence_private.request_owner()));
CREATE POLICY completion_resumer_series_read ON public.recurring_series FOR SELECT TO recurrence_completion_resumer USING(user_id=(SELECT recurrence_private.request_owner()));
CREATE POLICY completion_resumer_series_update ON public.recurring_series FOR UPDATE TO recurrence_completion_resumer
    USING(user_id=(SELECT recurrence_private.request_owner())) WITH CHECK(user_id=(SELECT recurrence_private.request_owner()));
CREATE POLICY completion_resumer_rule_read ON public.recurring_rule_versions FOR SELECT TO recurrence_completion_resumer USING(user_id=(SELECT recurrence_private.request_owner()));
CREATE POLICY completion_resumer_rule_insert ON public.recurring_rule_versions FOR INSERT TO recurrence_completion_resumer
    WITH CHECK(user_id=(SELECT recurrence_private.request_owner()) AND mode='after_completion' AND version_no>1);
CREATE POLICY completion_resumer_receipt_read ON recurrence_private.action_receipts FOR SELECT TO recurrence_completion_resumer USING(user_id=(SELECT recurrence_private.request_owner()));
CREATE POLICY completion_resumer_receipt_insert ON recurrence_private.action_receipts FOR INSERT TO recurrence_completion_resumer WITH CHECK(user_id=(SELECT recurrence_private.request_owner()));
CREATE POLICY completion_resumer_blocked_read ON recurrence_private.reconciliation_turns FOR SELECT TO recurrence_completion_resumer USING(user_id=(SELECT recurrence_private.request_owner()));

-- Not a retry receipt: this certificate survives acknowledgement pruning.
CREATE TABLE recurrence_private.completion_restart_origins(
    task_id uuid PRIMARY KEY,user_id uuid NOT NULL,series_id uuid NOT NULL,rule_id uuid NOT NULL,
    request_id uuid NOT NULL,handled_witness_id uuid NOT NULL,activation_at timestamptz NOT NULL CHECK(isfinite(activation_at)),
    UNIQUE(user_id,request_id),UNIQUE(series_id,rule_id),UNIQUE(handled_witness_id),
    CHECK(task_id<>handled_witness_id),
    FOREIGN KEY(series_id,user_id) REFERENCES public.recurring_series(id,user_id) ON DELETE CASCADE,
    FOREIGN KEY(rule_id,series_id,user_id) REFERENCES public.recurring_rule_versions(id,series_id,user_id) ON DELETE CASCADE,
    FOREIGN KEY(task_id,series_id,user_id) REFERENCES public.tasks(id,recurring_series_id,user_id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
    FOREIGN KEY(handled_witness_id,series_id,user_id) REFERENCES public.tasks(id,recurring_series_id,user_id) ON DELETE CASCADE
);
REVOKE ALL ON recurrence_private.completion_restart_origins FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT ON recurrence_private.completion_restart_origins TO recurrence_completion_resumer;
ALTER TABLE recurrence_private.completion_restart_origins ENABLE ROW LEVEL SECURITY;
CREATE POLICY completion_origin_read ON recurrence_private.completion_restart_origins FOR SELECT TO recurrence_completion_resumer USING(user_id=(SELECT recurrence_private.request_owner()));
CREATE POLICY completion_origin_insert ON recurrence_private.completion_restart_origins FOR INSERT TO recurrence_completion_resumer
    WITH CHECK(user_id=(SELECT recurrence_private.request_owner()) AND NOT EXISTS(SELECT FROM public.tasks t WHERE t.id=completion_restart_origins.task_id)
        AND EXISTS(SELECT FROM public.recurring_series s JOIN public.recurring_rule_versions r ON r.id=s.current_rule_id
            JOIN public.tasks witness ON witness.id=completion_restart_origins.handled_witness_id AND witness.user_id=s.user_id AND witness.recurring_series_id=s.id
                AND witness.recurrence_rule_id=s.last_generated_rule_id AND witness.recurrence_index=s.last_generated_index
            JOIN public.recurring_rule_versions witness_rule ON witness_rule.id=witness.recurrence_rule_id
                AND witness_rule.series_id=s.id AND witness_rule.user_id=s.user_id
            WHERE s.id=completion_restart_origins.series_id AND s.user_id=completion_restart_origins.user_id AND s.state='paused' AND s.mode='after_completion'
            AND s.advancing_task_id IS NULL AND r.id=completion_restart_origins.rule_id AND r.version_no>1 AND r.mode='after_completion'
            AND r.generation_until IS NULL AND r.generation_from=completion_restart_origins.activation_at
            AND witness.recurrence_advanced_at IS NOT NULL AND witness.recurrence_advanced_at<=completion_restart_origins.activation_at
            AND witness_rule.version_no<r.version_no
            AND NOT EXISTS(SELECT FROM public.tasks newer JOIN public.recurring_rule_versions newer_rule ON newer_rule.id=newer.recurrence_rule_id
                WHERE newer.recurring_series_id=s.id AND newer.user_id=s.user_id
                    AND ROW(newer_rule.version_no,newer.recurrence_index)>ROW(witness_rule.version_no,witness.recurrence_index))
            AND NOT EXISTS(SELECT FROM public.tasks child WHERE child.generated_from_task_id=witness.id)));
CREATE FUNCTION recurrence_private.guard_completion_origin_history() RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=''
AS $$ BEGIN
    IF TG_OP='UPDATE' THEN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Restart origin is immutable'; END IF;
    IF EXISTS(SELECT FROM auth.users WHERE id=OLD.user_id) THEN
        RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Restart origin cannot be deleted while its owner exists';
    END IF;
    RETURN OLD;
END $$;
REVOKE ALL ON FUNCTION recurrence_private.guard_completion_origin_history() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER guard_completion_origin_history BEFORE UPDATE OR DELETE ON recurrence_private.completion_restart_origins FOR EACH ROW EXECUTE FUNCTION recurrence_private.guard_completion_origin_history();
CREATE POLICY completion_resumer_root_insert ON public.tasks FOR INSERT TO recurrence_completion_resumer
    WITH CHECK(user_id=(SELECT recurrence_private.request_owner()) AND generated_from_task_id IS NULL AND recurrence_index=0
        AND recurrence_outcome='pending' AND recurrence_advanced_at IS NULL
        AND EXISTS(SELECT FROM recurrence_private.completion_restart_origins o WHERE o.task_id=id AND o.user_id=tasks.user_id
            AND o.series_id=recurring_series_id AND o.rule_id=recurrence_rule_id));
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
    resume_series public.recurring_series%ROWTYPE;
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
        IF current_user <> 'postgres' AND NOT is_conversion AND NOT is_outcome AND NOT is_reconciliation AND NOT is_resume THEN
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

CREATE FUNCTION recurrence_private.completion_restart_date(nominal date,zone text,cutoff timestamptz)
RETURNS timestamptz LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=''
AS $$ BEGIN
    IF nominal IS NULL OR nominal NOT BETWEEN DATE '0001-01-01' AND DATE '9999-12-31' OR cutoff IS NULL OR NOT isfinite(cutoff)
       OR NOT recurrence_private.valid_timezone(zone) OR nominal<(cutoff AT TIME ZONE zone)::date THEN
        RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Restart date must be today or later in the selected timezone';
    END IF;
    RETURN recurrence_private.resolve_boundary(nominal,zone);
END $$;

CREATE FUNCTION recurrence_private.completion_resume_witness(s public.recurring_series)
RETURNS uuid LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=''
AS $$ DECLARE witness record;
BEGIN
    IF s.user_id IS DISTINCT FROM recurrence_private.request_owner() THEN
        RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Series not found or access denied';
    END IF;
    IF s.last_generated_rule_id IS NULL OR s.last_generated_index IS NULL THEN
        RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='RECURRENCE_HISTORY_INVALID: missing materialized cursor';
    END IF;
    IF EXISTS(SELECT FROM public.tasks t JOIN public.recurring_rule_versions r ON r.id=t.recurrence_rule_id
        WHERE t.recurring_series_id=s.id AND t.user_id=s.user_id AND (
            r.mode<>'after_completion' OR r.series_id<>s.id OR r.user_id<>s.user_id
            OR t.recurrence_policy IS NOT NULL OR t.original_expires_on IS NOT NULL OR t.original_expires_at IS NOT NULL OR t.keep_outstanding_override
            OR (t.generated_from_task_id IS NULL AND (t.recurrence_index<>0 OR
                (r.version_no>1 AND NOT EXISTS(SELECT FROM recurrence_private.completion_restart_origins o
                    WHERE o.task_id=t.id AND o.series_id=s.id AND o.user_id=s.user_id AND o.rule_id=r.id AND o.activation_at=r.generation_from))))
            OR (t.generated_from_task_id IS NOT NULL AND NOT EXISTS(SELECT FROM public.tasks parent
                WHERE parent.id=t.generated_from_task_id AND parent.recurring_series_id=s.id AND parent.user_id=s.user_id AND parent.recurrence_advanced_at IS NOT NULL))
            OR (t.recurrence_advanced_at IS NULL AND (t.recurrence_outcome<>'pending' OR t.id IS DISTINCT FROM s.advancing_task_id
                OR EXISTS(SELECT FROM public.tasks child WHERE child.generated_from_task_id=t.id)))
        )) OR EXISTS(SELECT FROM recurrence_private.completion_restart_origins o
            LEFT JOIN public.tasks t ON t.id=o.task_id LEFT JOIN public.tasks parent ON parent.id=o.handled_witness_id
            LEFT JOIN public.recurring_rule_versions r ON r.id=o.rule_id
            LEFT JOIN public.recurring_rule_versions parent_rule ON parent_rule.id=parent.recurrence_rule_id
            WHERE o.series_id=s.id AND o.user_id=s.user_id AND (t.id IS NULL OR parent.id IS NULL OR r.id IS NULL
                OR t.recurrence_rule_id<>o.rule_id OR t.recurring_series_id<>s.id OR t.user_id<>s.user_id
                OR t.generated_from_task_id IS NOT NULL OR t.recurrence_index<>0 OR r.version_no<=1
                OR t.recurrence_calendar_anchor_date<>r.anchor_date OR o.activation_at<>r.generation_from
                OR parent_rule.id IS NULL OR parent_rule.series_id<>s.id OR parent_rule.user_id<>s.user_id OR parent_rule.version_no>=r.version_no
                OR parent.recurrence_advanced_at IS NULL OR parent.recurrence_advanced_at>o.activation_at
                OR EXISTS(SELECT FROM public.tasks child WHERE child.generated_from_task_id=parent.id))) THEN
        RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='RECURRENCE_HISTORY_INVALID: inconsistent roots, pending heads or handled lineage';
    END IF;
    SELECT t.id,t.recurrence_outcome,t.recurrence_advanced_at,t.recurrence_index,r.version_no INTO witness FROM public.tasks t
        JOIN public.recurring_rule_versions r ON r.id=t.recurrence_rule_id AND r.series_id=s.id AND r.user_id=s.user_id
        WHERE t.user_id=s.user_id AND t.recurring_series_id=s.id AND t.recurrence_rule_id=s.last_generated_rule_id AND t.recurrence_index=s.last_generated_index;
    IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='RECURRENCE_HISTORY_INVALID: missing cursor witness'; END IF;
    -- Materialization order is rule version then slot, never nominal/current date.
    -- Rule-only edits and retained-head Resume deliberately materialize no slot.
    IF EXISTS(SELECT FROM public.tasks newer JOIN public.recurring_rule_versions r ON r.id=newer.recurrence_rule_id
        WHERE newer.recurring_series_id=s.id AND newer.user_id=s.user_id
            AND ROW(r.version_no,newer.recurrence_index)>ROW(witness.version_no,witness.recurrence_index))
       OR EXISTS(SELECT FROM recurrence_private.completion_restart_origins o WHERE o.handled_witness_id=witness.id) THEN
        RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='RECURRENCE_HISTORY_INVALID: cursor is not the latest unconsumed materialization';
    END IF;
    IF EXISTS(SELECT FROM public.tasks child WHERE child.generated_from_task_id=witness.id)
       OR (s.advancing_task_id IS NOT NULL AND (witness.id<>s.advancing_task_id OR witness.recurrence_outcome<>'pending' OR witness.recurrence_advanced_at IS NOT NULL))
       OR (s.advancing_task_id IS NULL AND (witness.recurrence_advanced_at IS NULL OR witness.recurrence_outcome NOT IN ('pending','completed','skipped'))) THEN
        RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='RECURRENCE_HISTORY_INVALID: invalid advancing head or headless witness';
    END IF;
    RETURN witness.id;
END $$;
REVOKE ALL ON FUNCTION recurrence_private.completion_restart_date(date,text,timestamptz),recurrence_private.completion_resume_witness(public.recurring_series)
    FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION recurrence_private.completion_restart_date(date,text,timestamptz),recurrence_private.completion_resume_witness(public.recurring_series)
    TO recurrence_completion_resumer;

CREATE FUNCTION recurrence_private.resume_completion_series(series_id uuid,request_id uuid,expected_revision bigint,expected_head uuid,restart_date date,definition jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=''
AS $$
DECLARE
    owner_id uuid:=recurrence_private.request_owner();
    s public.recurring_series%ROWTYPE; created public.recurring_rule_versions%ROWTYPE;
    receipt recurrence_private.action_receipts%ROWTYPE;
    normalized jsonb; request jsonb; cutoff timestamptz; availability timestamptz;
    witness_id uuid; head_id uuid; nominal date; validation_rule public.recurring_rule_versions%ROWTYPE;
    next_version integer; project_order numeric; planned_order numeric;
BEGIN
    IF owner_id IS NULL THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Not authenticated'; END IF;
    IF series_id IS NULL OR request_id IS NULL OR expected_revision IS NULL OR expected_revision<1
       OR ((expected_head IS NULL)=(restart_date IS NULL)) THEN
        RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Resume requires explicit retained-head or restart-date intent';
    END IF;
    normalized:=recurrence_private.normalize_completion_revision(definition);
    request:=jsonb_build_object('mode','after_completion','series_id',series_id,'series_revision',expected_revision,
        'expected_head_id',expected_head,'restart_date',restart_date,'rule',normalized);
    PERFORM pg_advisory_xact_lock(hashtextextended(owner_id::text||':'||request_id::text,0));
    SELECT r.* INTO receipt FROM recurrence_private.action_receipts r WHERE r.user_id=owner_id AND r.request_id=resume_completion_series.request_id;
    IF FOUND THEN
        IF receipt.operation<>'resume' OR receipt.request->'input' IS DISTINCT FROM request THEN
            RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Request ID was already used with different parameters';
        END IF;
    ELSE
        SELECT owned.* INTO s FROM public.recurring_series owned WHERE owned.id=series_id AND owned.user_id=owner_id FOR UPDATE;
        IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Series not found or access denied'; END IF;
        IF s.generation_revision<>expected_revision OR s.advancing_task_id IS DISTINCT FROM expected_head THEN
            RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Series/head changed; refresh before retrying';
        END IF;
        IF s.state<>'paused' OR s.mode<>'after_completion' THEN
            RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Only Paused completion-based series can Resume';
        END IF;
        IF EXISTS(SELECT FROM recurrence_private.reconciliation_turns t WHERE t.series_id=s.id AND t.user_id=owner_id AND t.boundary_blocked_at IS NOT NULL) THEN
            RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='RECURRENCE_BOUNDARY_BLOCKED: repair required before Resume';
        END IF;
        cutoff:=clock_timestamp();
        IF EXISTS(SELECT FROM public.recurring_rule_versions r WHERE r.series_id=s.id AND r.user_id=owner_id
            AND (r.mode<>'after_completion' OR r.generation_until IS NULL OR (r.generation_until>cutoff AND r.generation_until>r.generation_from))) THEN
            RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='RECURRENCE_HISTORY_INVALID: historical windows must be closed';
        END IF;
        witness_id:=recurrence_private.completion_resume_witness(s);
        IF expected_head IS NULL THEN
            nominal:=restart_date;
            availability:=recurrence_private.completion_restart_date(nominal,normalized->>'timezone',cutoff);
            IF normalized->>'end_date' IS NOT NULL AND nominal>(normalized->>'end_date')::date THEN
                RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Restart date is beyond the inclusive end date';
            END IF;
        ELSE
            SELECT t.original_scheduled_date INTO STRICT nominal FROM public.tasks t WHERE t.id=expected_head AND t.user_id=owner_id;
        END IF;
        validation_rule.mode:='after_completion';validation_rule.frequency:=normalized->>'frequency';
        validation_rule.interval:=(normalized->>'interval')::integer;validation_rule.end_date:=NULL;
        PERFORM recurrence_private.completion_successor_date(validation_rule,nominal,(normalized->>'anchor_date')::date);
        SELECT max(r.version_no)+1 INTO next_version FROM public.recurring_rule_versions r WHERE r.series_id=s.id AND r.user_id=owner_id;
        INSERT INTO public.recurring_rule_versions(id,user_id,series_id,version_no,mode,frequency,interval,weekdays,anchor_date,end_date,date_field,timezone,unfinished_policy,generation_from)
            VALUES(gen_random_uuid(),owner_id,s.id,next_version,'after_completion',normalized->>'frequency',(normalized->>'interval')::integer,NULL,
                (normalized->>'anchor_date')::date,(normalized->>'end_date')::date,normalized->>'date_field',normalized->>'timezone',NULL,cutoff) RETURNING * INTO created;
        UPDATE public.recurring_series SET current_rule_id=created.id WHERE id=s.id;
        head_id:=expected_head;
        IF head_id IS NULL THEN
            head_id:=gen_random_uuid();
            INSERT INTO recurrence_private.completion_restart_origins(task_id,user_id,series_id,rule_id,request_id,handled_witness_id,activation_at)
                VALUES(head_id,owner_id,s.id,created.id,request_id,witness_id,cutoff);
            SELECT coalesce(max(t.project_position),0)+1024 INTO project_order FROM public.tasks t WHERE t.user_id=owner_id AND t.project_id IS NOT DISTINCT FROM s.template_project_id;
            SELECT coalesce(max(t.planned_position),0)+1024 INTO planned_order FROM public.tasks t WHERE t.user_id=owner_id AND coalesce(t.planned_date,t.due_date)=nominal;
            INSERT INTO public.tasks(id,user_id,title,description,project_id,planned_date,due_date,project_position,planned_position,
                recurring_series_id,recurrence_rule_id,recurrence_index,original_scheduled_date,original_available_at,recurrence_policy,
                keep_outstanding_override,recurrence_outcome,recurrence_revision,recurrence_calendar_anchor_date,generated_from_task_id)
                VALUES(head_id,owner_id,s.template_title,s.template_description,s.template_project_id,
                    CASE WHEN created.date_field='planned_date' THEN nominal END,CASE WHEN created.date_field='due_date' THEN nominal END,
                    project_order,planned_order,s.id,created.id,0,nominal,availability,NULL,false,'pending',1,created.anchor_date,NULL);
        END IF;
        UPDATE public.recurring_series owned SET state='active',advancing_task_id=head_id,generation_revision=owned.generation_revision+1,
            last_generated_rule_id=CASE WHEN expected_head IS NULL THEN created.id ELSE owned.last_generated_rule_id END,
            last_generated_index=CASE WHEN expected_head IS NULL THEN 0 ELSE owned.last_generated_index END,next_work_at=NULL,updated_at=cutoff
            WHERE owned.id=s.id RETURNING owned.* INTO s;
        INSERT INTO recurrence_private.action_receipts(user_id,request_id,operation,series_id,task_id,request,applied_revision,affected_task_ids)
            VALUES(owner_id,request_id,'resume',s.id,head_id,jsonb_build_object('input',request,'rule_id',created.id,'activation_at',cutoff,
                'applied_head_id',head_id,'retained_head',expected_head IS NOT NULL,'witness_id',witness_id),s.generation_revision,
                CASE WHEN expected_head IS NULL THEN ARRAY[head_id] ELSE '{}'::uuid[] END) RETURNING * INTO receipt;
    END IF;
    RETURN(SELECT jsonb_build_object('operation','resume','mode','after_completion','series_id',owned.id,'rule_id',r.id,'rule_version_no',r.version_no,
        'activation_at',receipt.request->'activation_at','applied_revision',receipt.applied_revision,'applied_head_id',receipt.task_id,
        'retained_head',receipt.request->'retained_head','created_task_id',CASE WHEN (receipt.request->>'retained_head')::boolean THEN NULL ELSE receipt.task_id END,
        'affected_task_ids',receipt.affected_task_ids,'current_rule_id',owned.current_rule_id,'current_advancing_task_id',owned.advancing_task_id,
        'current_series_revision',owned.generation_revision,'current_state',owned.state,'refresh_required',true)
        FROM public.recurring_series owned JOIN public.recurring_rule_versions r ON r.id=(receipt.request->>'rule_id')::uuid
            AND r.series_id=owned.id AND r.user_id=owned.user_id WHERE owned.id=receipt.series_id AND owned.user_id=owner_id);
END $$;
REVOKE ALL ON FUNCTION recurrence_private.resume_completion_series(uuid,uuid,bigint,uuid,date,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION recurrence_private.resume_completion_series(uuid,uuid,bigint,uuid,date,jsonb) TO recurrence_completion_resumer;
CREATE FUNCTION public.resume_completion_recurring_series(p_series_id uuid,p_request_id uuid,p_expected_series_revision bigint,p_expected_head_id uuid,p_restart_date date,p_rule jsonb)
RETURNS jsonb LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path='' SET row_security=on SET timezone='UTC' SET lock_timeout='5s'
AS $$ SELECT recurrence_private.resume_completion_series(p_series_id,p_request_id,p_expected_series_revision,p_expected_head_id,p_restart_date,p_rule) $$;
GRANT CREATE ON SCHEMA public TO recurrence_completion_resumer;
ALTER FUNCTION public.resume_completion_recurring_series(uuid,uuid,bigint,uuid,date,jsonb) OWNER TO recurrence_completion_resumer;
REVOKE CREATE ON SCHEMA public FROM recurrence_completion_resumer;
SET LOCAL ROLE recurrence_completion_resumer;
REVOKE ALL ON FUNCTION public.resume_completion_recurring_series(uuid,uuid,bigint,uuid,date,jsonb) FROM PUBLIC,anon,authenticated,service_role;
RESET ROLE;
REVOKE recurrence_completion_resumer FROM postgres;
COMMIT;
