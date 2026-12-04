-- Inactive prospective editing for Active completion-based series. No restart/UI/job.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
DO $$ BEGIN IF current_user<>'postgres' THEN RAISE EXCEPTION 'Completion rule editing requires postgres'; END IF; END $$;
-- Read only the head/lineage metadata needed for eligibility. Never task content or DML.
GRANT SELECT (id,original_scheduled_date,recurrence_advanced_at,generated_from_task_id)
    ON public.tasks TO recurrence_rule_editor;
GRANT EXECUTE ON FUNCTION recurrence_private.completion_successor_date(public.recurring_rule_versions,date,date) TO recurrence_rule_editor;
CREATE POLICY completion_editor_rule_insert ON public.recurring_rule_versions FOR INSERT TO recurrence_rule_editor
    WITH CHECK (user_id=(SELECT recurrence_private.request_owner()) AND mode='after_completion' AND version_no>1);
CREATE FUNCTION recurrence_private.normalize_completion_revision(p_rule jsonb)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=''
AS $$
DECLARE mode text; frequency text; step integer; anchor date; ending date;
    field text; zone text; policy text;
BEGIN
    IF p_rule IS NULL OR jsonb_typeof(p_rule)<>'object' OR octet_length(p_rule::text)>16384 THEN
        RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid completion-rule revision definition';
    END IF;
    IF EXISTS (SELECT FROM jsonb_object_keys(p_rule) AS k WHERE k NOT IN
        ('mode','frequency','interval','weekdays','anchor_date','end_date','date_field','timezone','unfinished_policy')) THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Unknown recurrence rule field';
    END IF;
    mode := p_rule->>'mode'; frequency := p_rule->>'frequency'; field := p_rule->>'date_field';
    zone := p_rule->>'timezone'; policy := p_rule->>'unfinished_policy';
    IF mode IS NULL OR mode <> 'after_completion'
       OR frequency IS NULL OR frequency NOT IN ('day','week','month','year')
       OR field IS NULL OR field NOT IN ('planned_date','due_date')
       OR NOT recurrence_private.valid_timezone(zone)
       OR jsonb_typeof(p_rule->'interval') IS DISTINCT FROM 'number' THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Invalid recurrence mode, frequency, field, timezone or interval';
    END IF;
    IF (p_rule->>'interval')::numeric < 1 OR (p_rule->>'interval')::numeric > 2147483647
       OR (p_rule->>'interval')::numeric <> trunc((p_rule->>'interval')::numeric) THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Recurrence interval must be a positive integer';
    END IF;
    step := (p_rule->>'interval')::numeric::integer;
    IF (coalesce(p_rule->>'anchor_date','') !~ '^\d{4}-\d{2}-\d{2}$')
       OR (p_rule->>'end_date' IS NOT NULL AND p_rule->>'end_date' !~ '^\d{4}-\d{2}-\d{2}$') THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Recurrence dates must use YYYY-MM-DD';
    END IF;
    anchor := (p_rule->>'anchor_date')::date; ending := (p_rule->>'end_date')::date;
    PERFORM recurrence_private.resolve_boundary(anchor,zone);
    IF ending IS NOT NULL AND (ending < anchor OR ending > DATE '9999-12-31') THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Invalid inclusive recurrence end date';
    END IF;
    IF policy IS NOT NULL THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Invalid unfinished occurrence policy';
    END IF;
    IF p_rule->'weekdays' IS NOT NULL AND p_rule->'weekdays'<>'null'::jsonb THEN
        RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Completion recurrence does not support selected weekdays';
    END IF;
    RETURN jsonb_build_object('mode',mode,'frequency',frequency,'interval',step,'weekdays',NULL,
        'anchor_date',anchor,'end_date',ending,'date_field',field,'timezone',zone,'unfinished_policy',NULL);
END;
$$;
REVOKE ALL ON FUNCTION recurrence_private.normalize_completion_revision(jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION recurrence_private.normalize_completion_revision(jsonb) TO recurrence_rule_editor;
CREATE OR REPLACE FUNCTION recurrence_private.apply_occurrence_outcome(operation text, task_id uuid, request_id uuid,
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
                calendar_anchor := CASE WHEN operation='complete' THEN (task.completed_at AT TIME ZONE rule.timezone)::date WHEN task.recurrence_rule_id<>rule.id THEN rule.anchor_date ELSE task.recurrence_calendar_anchor_date END;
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
CREATE FUNCTION recurrence_private.revise_completion_rule(series_id uuid,request_id uuid,expected_series_revision bigint,definition jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=''
AS $$
DECLARE
    owner_id uuid:=recurrence_private.request_owner();
    series public.recurring_series%ROWTYPE;
    old_rule public.recurring_rule_versions%ROWTYPE;
    created public.recurring_rule_versions%ROWTYPE;
    receipt recurrence_private.action_receipts%ROWTYPE;
    normalized jsonb; request jsonb; cutoff timestamptz;
    next_version integer; head record;
BEGIN
    IF owner_id IS NULL THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Not authenticated'; END IF;
    IF series_id IS NULL OR request_id IS NULL OR expected_series_revision IS NULL OR expected_series_revision<1 THEN
        RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid completion rule edit request';
    END IF;
    normalized:=recurrence_private.normalize_completion_revision(definition);
    request:=jsonb_build_object('series_id',series_id,'series_revision',expected_series_revision,'rule',normalized);
    PERFORM pg_advisory_xact_lock(hashtextextended(owner_id::text||':'||request_id::text,0));
    SELECT r.* INTO receipt FROM recurrence_private.action_receipts r
        WHERE r.user_id=owner_id AND r.request_id=revise_completion_rule.request_id;
    IF FOUND THEN
        IF receipt.operation<>'revise' OR (receipt.request-ARRAY['applied_rule_id','cutover_at']) IS DISTINCT FROM request THEN
            RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Request ID was already used with different parameters';
        END IF;
    ELSE
        SELECT s.* INTO series FROM public.recurring_series s WHERE s.id=series_id AND s.user_id=owner_id FOR UPDATE;
        IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Series not found or access denied'; END IF;
        IF series.generation_revision<>expected_series_revision THEN
            RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Series changed; refresh before retrying';
        END IF;
        IF series.state<>'active' OR series.mode<>'after_completion' THEN
            RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Only Active completion-based series can be edited';
        END IF;
        IF EXISTS(SELECT FROM recurrence_private.reconciliation_turns t WHERE t.series_id=series.id AND t.user_id=owner_id AND t.boundary_blocked_at IS NOT NULL) THEN
            RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='RECURRENCE_BOUNDARY_BLOCKED: repair required before editing';
        END IF;
        SELECT t.id,t.original_scheduled_date,t.recurrence_outcome,t.recurrence_advanced_at INTO head FROM public.tasks t
            WHERE t.id=series.advancing_task_id AND t.user_id=owner_id AND t.recurring_series_id=series.id;
        IF NOT FOUND OR head.recurrence_outcome<>'pending' OR head.recurrence_advanced_at IS NOT NULL
           OR EXISTS(SELECT FROM public.tasks t WHERE t.generated_from_task_id=head.id) THEN
            RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='A valid pending advancing head is required; editing cannot restart a series';
        END IF;
        cutoff:=clock_timestamp();
        SELECT r.* INTO STRICT old_rule FROM public.recurring_rule_versions r
            WHERE r.id=series.current_rule_id AND r.series_id=series.id AND r.user_id=owner_id FOR UPDATE;
        IF old_rule.generation_from>cutoff OR old_rule.generation_until IS NOT NULL THEN
            RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='Current completion rule is not applicable';
        END IF;
        -- Explicit prospective anchor must support Skip from the unchanged head.
        created.mode:='after_completion'; created.frequency:=normalized->>'frequency';
        created.interval:=(normalized->>'interval')::integer; created.end_date:=NULL;
        PERFORM recurrence_private.completion_successor_date(created,head.original_scheduled_date,(normalized->>'anchor_date')::date);
        UPDATE public.recurring_rule_versions SET generation_until=cutoff WHERE id=old_rule.id;
        SELECT max(r.version_no)+1 INTO next_version FROM public.recurring_rule_versions r WHERE r.series_id=series.id AND r.user_id=owner_id;
        INSERT INTO public.recurring_rule_versions(id,user_id,series_id,version_no,mode,frequency,interval,weekdays,anchor_date,end_date,
            date_field,timezone,unfinished_policy,generation_from)
        VALUES(gen_random_uuid(),owner_id,series.id,next_version,'after_completion',normalized->>'frequency',(normalized->>'interval')::integer,
            CASE WHEN normalized->'weekdays'<>'null'::jsonb THEN ARRAY(SELECT x::text::smallint FROM jsonb_array_elements(normalized->'weekdays') x) END,
            (normalized->>'anchor_date')::date,(normalized->>'end_date')::date,normalized->>'date_field',normalized->>'timezone',normalized->>'unfinished_policy',cutoff)
        RETURNING * INTO created;
        UPDATE public.recurring_series s SET current_rule_id=created.id,generation_revision=s.generation_revision+1,
            updated_at=cutoff WHERE s.id=series.id RETURNING s.* INTO series;
        INSERT INTO recurrence_private.action_receipts(user_id,request_id,operation,series_id,task_id,request,applied_revision,affected_task_ids)
            VALUES(owner_id,request_id,'revise',series.id,NULL,request||jsonb_build_object('applied_rule_id',created.id,'cutover_at',cutoff),series.generation_revision,'{}'::uuid[])
            RETURNING * INTO receipt;
    END IF;
    RETURN (SELECT jsonb_build_object('operation','revise','series_id',s.id,'rule_id',r.id,'rule_version_no',r.version_no,
        'cutover_at',receipt.request->'cutover_at',
        'applied_revision',receipt.applied_revision,'current_rule_id',s.current_rule_id,'current_series_revision',s.generation_revision,
        'current_state',s.state,'refresh_required',true)
        FROM public.recurring_series s JOIN public.recurring_rule_versions r ON r.id=(receipt.request->>'applied_rule_id')::uuid
            AND r.series_id=s.id AND r.user_id=s.user_id WHERE s.id=receipt.series_id AND s.user_id=owner_id);
END;
$$;
REVOKE ALL ON FUNCTION recurrence_private.revise_completion_rule(uuid,uuid,bigint,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION recurrence_private.revise_completion_rule(uuid,uuid,bigint,jsonb) TO recurrence_rule_editor;
CREATE FUNCTION public.revise_completion_recurring_rule(p_series_id uuid,p_request_id uuid,p_expected_series_revision bigint,p_rule jsonb)
RETURNS jsonb LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path='' SET row_security=on SET timezone='UTC' SET lock_timeout='5s'
AS $$ SELECT recurrence_private.revise_completion_rule(p_series_id,p_request_id,p_expected_series_revision,p_rule) $$;
GRANT recurrence_rule_editor TO postgres WITH SET TRUE,INHERIT FALSE;
GRANT CREATE ON SCHEMA public TO recurrence_rule_editor;
ALTER FUNCTION public.revise_completion_recurring_rule(uuid,uuid,bigint,jsonb) OWNER TO recurrence_rule_editor;
REVOKE CREATE ON SCHEMA public FROM recurrence_rule_editor;
SET LOCAL ROLE recurrence_rule_editor;
REVOKE ALL ON FUNCTION public.revise_completion_recurring_rule(uuid,uuid,bigint,jsonb) FROM PUBLIC,anon,authenticated,service_role;
RESET ROLE;
REVOKE recurrence_rule_editor FROM postgres;
COMMIT;
