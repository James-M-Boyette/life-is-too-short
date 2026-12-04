-- Inactive prospective editing of active fixed series only. No Resume/UI/job.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
DO $$ BEGIN IF current_user<>'postgres' THEN RAISE EXCEPTION 'Rule editing installation requires postgres'; END IF; END $$;
CREATE ROLE recurrence_rule_editor NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
GRANT recurrence_rule_editor TO postgres WITH SET TRUE,INHERIT FALSE;
SET LOCAL ROLE recurrence_rule_editor;
ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
RESET ROLE;
GRANT USAGE ON SCHEMA public,recurrence_private TO recurrence_rule_editor;
GRANT SELECT ON public.recurring_series,public.recurring_rule_versions,recurrence_private.action_receipts TO recurrence_rule_editor;
GRANT UPDATE (current_rule_id,generation_revision,updated_at,next_work_at) ON public.recurring_series TO recurrence_rule_editor;
GRANT INSERT (id,user_id,series_id,version_no,mode,frequency,interval,weekdays,anchor_date,end_date,date_field,timezone,unfinished_policy,generation_from)
    ON public.recurring_rule_versions TO recurrence_rule_editor;
GRANT INSERT (user_id,request_id,operation,series_id,task_id,request,applied_revision,affected_task_ids)
    ON recurrence_private.action_receipts TO recurrence_rule_editor;
GRANT UPDATE (generation_until) ON public.recurring_rule_versions TO recurrence_rule_editor;
GRANT SELECT (user_id,recurring_series_id,recurrence_outcome,recurrence_policy,keep_outstanding_override,original_expires_at)
    ON public.tasks TO recurrence_rule_editor;
GRANT SELECT (rule_id,next_index,user_id,series_id) ON recurrence_private.generation_progress TO recurrence_rule_editor;
GRANT SELECT (series_id,user_id,boundary_blocked_at) ON recurrence_private.reconciliation_turns TO recurrence_rule_editor;
CREATE POLICY rule_editor_series_read ON public.recurring_series FOR SELECT TO recurrence_rule_editor USING (user_id=(SELECT recurrence_private.request_owner()));
CREATE POLICY rule_editor_series_update ON public.recurring_series FOR UPDATE TO recurrence_rule_editor USING (user_id=(SELECT recurrence_private.request_owner())) WITH CHECK (user_id=(SELECT recurrence_private.request_owner()));
CREATE POLICY rule_editor_rule_read ON public.recurring_rule_versions FOR SELECT TO recurrence_rule_editor USING (user_id=(SELECT recurrence_private.request_owner()));
CREATE POLICY rule_editor_rule_close ON public.recurring_rule_versions FOR UPDATE TO recurrence_rule_editor USING (user_id=(SELECT recurrence_private.request_owner())) WITH CHECK (user_id=(SELECT recurrence_private.request_owner()));
CREATE POLICY rule_editor_rule_insert ON public.recurring_rule_versions FOR INSERT TO recurrence_rule_editor WITH CHECK (user_id=(SELECT recurrence_private.request_owner()) AND mode='fixed' AND version_no>1);
CREATE POLICY rule_editor_task_expiry_read ON public.tasks FOR SELECT TO recurrence_rule_editor USING (user_id=(SELECT recurrence_private.request_owner()));
CREATE POLICY rule_editor_progress_read ON recurrence_private.generation_progress FOR SELECT TO recurrence_rule_editor USING (user_id=(SELECT recurrence_private.request_owner()));
CREATE POLICY rule_editor_blocked_read ON recurrence_private.reconciliation_turns FOR SELECT TO recurrence_rule_editor USING (user_id=(SELECT recurrence_private.request_owner()));
CREATE POLICY rule_editor_receipt_read ON recurrence_private.action_receipts FOR SELECT TO recurrence_rule_editor USING (user_id=(SELECT recurrence_private.request_owner()));
CREATE POLICY rule_editor_receipt_insert ON recurrence_private.action_receipts FOR INSERT TO recurrence_rule_editor WITH CHECK (user_id=(SELECT recurrence_private.request_owner()));
GRANT EXECUTE ON FUNCTION recurrence_private.request_owner(),recurrence_private.valid_timezone(text),recurrence_private.valid_weekdays(smallint[]),
    recurrence_private.resolve_boundary(date,text),recurrence_private.fixed_slot_date(date,text,integer,smallint[],bigint,date),
    recurrence_private.first_required_index(public.recurring_rule_versions),recurrence_private.rule_next_work(public.recurring_rule_versions),
    recurrence_private.series_next_work(public.recurring_series),recurrence_private.reconciliation_boundary(date,text) TO recurrence_rule_editor;

CREATE FUNCTION recurrence_private.normalize_fixed_revision(p_rule jsonb,first_date date)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=''
AS $$
DECLARE mode text; frequency text; step integer; weekdays smallint[]; anchor date; ending date;
    field text; zone text; policy text; activation timestamptz; normalized jsonb; low bigint:=0; high bigint:=3652059; middle bigint; candidate date;
BEGIN
    IF p_rule IS NULL OR jsonb_typeof(p_rule)<>'object' OR octet_length(p_rule::text)>16384
       OR first_date IS NULL OR first_date NOT BETWEEN DATE '0001-01-01' AND DATE '9999-12-31' THEN
        RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid fixed-rule revision definition';
    END IF;
    IF EXISTS (SELECT FROM jsonb_object_keys(p_rule) AS k WHERE k NOT IN
        ('mode','frequency','interval','weekdays','anchor_date','end_date','date_field','timezone','unfinished_policy')) THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Unknown recurrence rule field';
    END IF;
    mode := p_rule->>'mode'; frequency := p_rule->>'frequency'; field := p_rule->>'date_field';
    zone := p_rule->>'timezone'; policy := p_rule->>'unfinished_policy';
    IF mode IS NULL OR mode <> 'fixed'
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
    IF (p_rule->>'anchor_date' IS NOT NULL AND p_rule->>'anchor_date' !~ '^\d{4}-\d{2}-\d{2}$')
       OR (p_rule->>'end_date' IS NOT NULL AND p_rule->>'end_date' !~ '^\d{4}-\d{2}-\d{2}$') THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Recurrence dates must use YYYY-MM-DD';
    END IF;
    anchor := coalesce((p_rule->>'anchor_date')::date,first_date); ending := (p_rule->>'end_date')::date;
    activation := recurrence_private.resolve_boundary(anchor,zone);
    IF anchor>first_date OR (ending IS NOT NULL AND (ending < first_date OR ending > DATE '9999-12-31')) THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Invalid inclusive recurrence end date';
    END IF;
    IF (mode = 'fixed' AND (policy IS NULL OR policy NOT IN ('replace','keep')))
       OR (mode = 'after_completion' AND policy IS NOT NULL) THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Invalid unfinished occurrence policy';
    END IF;
    IF p_rule->'weekdays' IS NOT NULL AND p_rule->'weekdays' <> 'null'::jsonb THEN
        IF mode <> 'fixed' OR frequency <> 'week' OR jsonb_typeof(p_rule->'weekdays') <> 'array' THEN
            RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Selected weekdays require fixed weekly recurrence';
        END IF;
        IF jsonb_array_length(p_rule->'weekdays') NOT BETWEEN 1 AND 7 OR EXISTS (
            SELECT FROM jsonb_array_elements(p_rule->'weekdays') AS d
            WHERE CASE WHEN jsonb_typeof(d) <> 'number' THEN true
                ELSE d::text::numeric NOT BETWEEN 1 AND 7 OR d::text::numeric <> trunc(d::text::numeric) END
        ) THEN RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Invalid selected weekdays'; END IF;
        SELECT array_agg(d::text::numeric::smallint ORDER BY d::text::numeric::smallint) INTO weekdays
            FROM jsonb_array_elements(p_rule->'weekdays') AS d;
        IF NOT recurrence_private.valid_weekdays(weekdays) THEN
            RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Duplicate selected weekdays';
        END IF;
    END IF;
    IF mode = 'fixed' AND frequency = 'week' THEN
        weekdays := coalesce(weekdays,ARRAY[extract(isodow FROM anchor)::smallint]);
        IF NOT extract(isodow FROM first_date)::smallint = ANY(weekdays) THEN
            RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'First date must match a selected weekday';
        END IF;
    END IF;
    normalized := jsonb_build_object('mode',mode,'frequency',frequency,'interval',step,'weekdays',weekdays,
        'anchor_date',anchor,'end_date',ending,'date_field',field,'timezone',zone,'unfinished_policy',policy);
    WHILE low<high LOOP
        middle:=(low+high)/2;
        candidate:=recurrence_private.fixed_slot_date(anchor,frequency,step,weekdays,middle,ending);
        IF candidate IS NULL OR candidate>=first_date THEN high:=middle; ELSE low:=middle+1; END IF;
    END LOOP;
    IF recurrence_private.fixed_slot_date(anchor,frequency,step,weekdays,low,ending) IS DISTINCT FROM first_date THEN
        RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='First occurrence must match an eligible rule slot';
    END IF;
    PERFORM recurrence_private.resolve_boundary(first_date,zone);
    RETURN normalized;
END;
$$;

-- A closed window must be excluded before resolving a later civil date. This
-- does not waive any pre-cutover obligation; same-date instant checks remain.
CREATE OR REPLACE FUNCTION recurrence_private.first_required_index(rule public.recurring_rule_versions)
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
    IF rule.generation_until IS NOT NULL AND candidate>(rule.generation_until AT TIME ZONE rule.timezone)::date THEN RETURN NULL; END IF;
    instant := recurrence_private.reconciliation_boundary(candidate,rule.timezone);
    IF instant<rule.generation_from OR (rule.version_no=1 AND instant=rule.generation_from) THEN low:=low+1; END IF;
    RETURN low;
END;
$$;

CREATE OR REPLACE FUNCTION recurrence_private.rule_next_work(rule public.recurring_rule_versions)
RETURNS timestamptz LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=''
AS $$
DECLARE slot bigint; nominal date; instant timestamptz;
BEGIN
    SELECT p.next_index INTO slot FROM recurrence_private.generation_progress p WHERE p.rule_id=rule.id;
    IF NOT FOUND THEN slot:=recurrence_private.first_required_index(rule); END IF;
    IF slot IS NULL THEN RETURN NULL; END IF;
    nominal:=recurrence_private.fixed_slot_date(rule.anchor_date,rule.frequency,rule.interval,rule.weekdays,slot,rule.end_date);
    IF nominal IS NULL THEN RETURN NULL; END IF;
    IF rule.generation_until IS NOT NULL AND nominal>(rule.generation_until AT TIME ZONE rule.timezone)::date THEN RETURN NULL; END IF;
    instant:=recurrence_private.reconciliation_boundary(nominal,rule.timezone);
    IF rule.generation_until IS NOT NULL AND instant>=rule.generation_until THEN RETURN NULL; END IF;
    RETURN instant;
EXCEPTION WHEN SQLSTATE 'P7501' THEN
    -- Query-only sentinel: unresolved work, never a persisted task boundary.
    RETURN '-infinity'::timestamptz;
END;
$$;

CREATE FUNCTION recurrence_private.revise_fixed_rule(series_id uuid,request_id uuid,expected_series_revision bigint,first_date date,definition jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=''
AS $$
DECLARE
    owner_id uuid:=recurrence_private.request_owner();
    series public.recurring_series%ROWTYPE;
    old_rule public.recurring_rule_versions%ROWTYPE;
    created public.recurring_rule_versions%ROWTYPE;
    receipt recurrence_private.action_receipts%ROWTYPE;
    normalized jsonb; request jsonb; cutoff timestamptz; activation timestamptz; hint timestamptz;
    next_version integer;
BEGIN
    IF owner_id IS NULL THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Not authenticated'; END IF;
    IF series_id IS NULL OR request_id IS NULL OR expected_series_revision IS NULL OR expected_series_revision<1 THEN
        RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid rule revision request';
    END IF;
    normalized:=recurrence_private.normalize_fixed_revision(definition,first_date);
    request:=jsonb_build_object('series_id',series_id,'series_revision',expected_series_revision,'first_date',first_date,'rule',normalized);
    PERFORM pg_advisory_xact_lock(hashtextextended(owner_id::text||':'||request_id::text,0));
    SELECT r.* INTO receipt FROM recurrence_private.action_receipts r
        WHERE r.user_id=owner_id AND r.request_id=revise_fixed_rule.request_id;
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
        IF series.state<>'active' OR series.mode<>'fixed' THEN
            RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Only active fixed series can be revised';
        END IF;
        IF EXISTS(SELECT FROM recurrence_private.reconciliation_turns t WHERE t.series_id=series.id AND t.user_id=owner_id AND t.boundary_blocked_at IS NOT NULL) THEN
            RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='RECURRENCE_BOUNDARY_BLOCKED: repair required before editing';
        END IF;
        cutoff:=clock_timestamp();
        activation:=recurrence_private.resolve_boundary(first_date,normalized->>'timezone');
        IF activation<=cutoff THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='First occurrence must be strictly after the server cutover'; END IF;
        SELECT r.* INTO STRICT old_rule FROM public.recurring_rule_versions r
            WHERE r.id=series.current_rule_id AND r.series_id=series.id AND r.user_id=owner_id FOR UPDATE;
        IF old_rule.generation_until IS NOT NULL THEN
            RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='Current generation window must be unclosed';
        END IF;
        SELECT max(r.version_no)+1 INTO next_version FROM public.recurring_rule_versions r WHERE r.series_id=series.id AND r.user_id=owner_id;
        UPDATE public.recurring_rule_versions r SET generation_until=greatest(cutoff,old_rule.generation_from) WHERE r.id=old_rule.id;
        INSERT INTO public.recurring_rule_versions(id,user_id,series_id,version_no,mode,frequency,interval,weekdays,anchor_date,end_date,
            date_field,timezone,unfinished_policy,generation_from)
        VALUES(gen_random_uuid(),owner_id,series.id,next_version,'fixed',normalized->>'frequency',(normalized->>'interval')::integer,
            CASE WHEN normalized->'weekdays'<>'null'::jsonb THEN ARRAY(SELECT x::text::smallint FROM jsonb_array_elements(normalized->'weekdays') x) END,
            (normalized->>'anchor_date')::date,(normalized->>'end_date')::date,normalized->>'date_field',normalized->>'timezone',normalized->>'unfinished_policy',activation)
        RETURNING * INTO created;
        -- All old eligible work and frozen expiries remain discoverable; the new
        -- version begins at the requested activation; retained anchors may imply
        -- a nonzero first index. No cursor skips any eligible window slot.
        hint:=recurrence_private.series_next_work(series);
        IF hint='-infinity'::timestamptz THEN
            RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='RECURRENCE_CATCH_UP_REQUIRED: invalid historical boundary requires reconciliation';
        END IF;
        UPDATE public.recurring_series s SET current_rule_id=created.id,generation_revision=s.generation_revision+1,
            updated_at=cutoff,next_work_at=hint WHERE s.id=series.id RETURNING s.* INTO series;
        INSERT INTO recurrence_private.action_receipts(user_id,request_id,operation,series_id,task_id,request,applied_revision,affected_task_ids)
            VALUES(owner_id,request_id,'revise',series.id,NULL,request||jsonb_build_object('applied_rule_id',created.id,'cutover_at',cutoff),series.generation_revision,'{}'::uuid[])
            RETURNING * INTO receipt;
    END IF;
    RETURN (SELECT jsonb_build_object('operation','revise','series_id',s.id,'rule_id',r.id,'rule_version_no',r.version_no,
        'cutover_at',receipt.request->'cutover_at','first_occurrence_date',receipt.request->'first_date',
        'applied_revision',receipt.applied_revision,'current_rule_id',s.current_rule_id,'current_series_revision',s.generation_revision,
        'current_state',s.state,'refresh_required',true)
        FROM public.recurring_series s JOIN public.recurring_rule_versions r ON r.id=(receipt.request->>'applied_rule_id')::uuid
            AND r.series_id=s.id AND r.user_id=s.user_id WHERE s.id=receipt.series_id AND s.user_id=owner_id);
END;
$$;
REVOKE ALL ON FUNCTION recurrence_private.normalize_fixed_revision(jsonb,date),recurrence_private.revise_fixed_rule(uuid,uuid,bigint,date,jsonb)
    FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION recurrence_private.normalize_fixed_revision(jsonb,date),recurrence_private.revise_fixed_rule(uuid,uuid,bigint,date,jsonb) TO recurrence_rule_editor;
CREATE FUNCTION public.revise_recurring_rule(p_series_id uuid,p_request_id uuid,p_expected_series_revision bigint,p_first_occurrence_date date,p_rule jsonb)
RETURNS jsonb LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path='' SET row_security=on SET timezone='UTC' SET lock_timeout='5s'
AS $$ SELECT recurrence_private.revise_fixed_rule(p_series_id,p_request_id,p_expected_series_revision,p_first_occurrence_date,p_rule) $$;
GRANT CREATE ON SCHEMA public TO recurrence_rule_editor;
ALTER FUNCTION public.revise_recurring_rule(uuid,uuid,bigint,date,jsonb) OWNER TO recurrence_rule_editor;
REVOKE CREATE ON SCHEMA public FROM recurrence_rule_editor;
SET LOCAL ROLE recurrence_rule_editor;
REVOKE ALL ON FUNCTION public.revise_recurring_rule(uuid,uuid,bigint,date,jsonb) FROM PUBLIC,anon,authenticated,service_role;
RESET ROLE;
REVOKE recurrence_rule_editor FROM postgres;
COMMIT;
