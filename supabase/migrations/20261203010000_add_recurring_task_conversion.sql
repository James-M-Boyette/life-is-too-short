-- Inactive conversion only. Client EXECUTE remains revoked until a later release.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';
DO $$
BEGIN
    IF current_user <> 'postgres' THEN
        RAISE EXCEPTION 'Recurring conversion requires the postgres migration principal';
    END IF;
END;
$$;

CREATE ROLE recurrence_converter NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
GRANT recurrence_converter TO postgres WITH SET TRUE, INHERIT FALSE;
SET LOCAL ROLE recurrence_converter;
ALTER DEFAULT PRIVILEGES FOR ROLE recurrence_converter REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
ALTER DEFAULT PRIVILEGES FOR ROLE recurrence_converter REVOKE ALL ON TABLES FROM PUBLIC, anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE recurrence_converter REVOKE ALL ON SEQUENCES FROM PUBLIC, anon, authenticated, service_role;
RESET ROLE;

-- Managed auth schema USAGE is not delegable by Supabase's postgres. This
-- zero-argument, read-only bridge exposes only verified request identity, not
-- arbitrary SQL, owner input or table data. Do not grant managed-schema rights.
CREATE FUNCTION recurrence_private.request_owner()
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' SET row_security = on
AS $$ SELECT auth.uid() $$;
REVOKE ALL ON FUNCTION recurrence_private.request_owner() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION recurrence_private.request_owner() TO recurrence_converter;
GRANT USAGE ON SCHEMA public, recurrence_private TO recurrence_converter;
GRANT SELECT (id, user_id, title, description, project_id, is_done, status, completed_at,
    updated_at, planned_date, due_date, recurring_series_id, recurrence_rule_id, recurrence_revision, recurrence_outcome)
    ON public.tasks TO recurrence_converter;
GRANT UPDATE (planned_date, due_date, recurring_series_id, recurrence_rule_id, recurrence_index,
    original_scheduled_date, original_available_at, original_expires_on, original_expires_at,
    recurrence_policy, keep_outstanding_override, recurrence_outcome, recurrence_revision,
    recurrence_calendar_anchor_date) ON public.tasks TO recurrence_converter;
GRANT SELECT, INSERT ON public.recurring_series, public.recurring_rule_versions,
    recurrence_private.action_receipts TO recurrence_converter;
GRANT EXECUTE ON FUNCTION recurrence_private.valid_timezone(text),
    recurrence_private.valid_weekdays(smallint[]), recurrence_private.resolve_boundary(date,text)
    TO recurrence_converter;
CREATE POLICY recurrence_conversion_task_read ON public.tasks FOR SELECT TO recurrence_converter
    USING (user_id = (SELECT recurrence_private.request_owner()));
CREATE POLICY recurrence_conversion_task_update ON public.tasks FOR UPDATE TO recurrence_converter
    USING (user_id = (SELECT recurrence_private.request_owner())) WITH CHECK (user_id = (SELECT recurrence_private.request_owner()));
CREATE POLICY recurrence_conversion_series_read ON public.recurring_series FOR SELECT TO recurrence_converter
    USING (user_id = (SELECT recurrence_private.request_owner()));
CREATE POLICY recurrence_conversion_series_insert ON public.recurring_series FOR INSERT TO recurrence_converter
    WITH CHECK (user_id = (SELECT recurrence_private.request_owner()));
CREATE POLICY recurrence_conversion_rule_read ON public.recurring_rule_versions FOR SELECT TO recurrence_converter
    USING (user_id = (SELECT recurrence_private.request_owner()));
CREATE POLICY recurrence_conversion_rule_insert ON public.recurring_rule_versions FOR INSERT TO recurrence_converter
    WITH CHECK (user_id = (SELECT recurrence_private.request_owner()));
CREATE POLICY recurrence_conversion_receipt_read ON recurrence_private.action_receipts FOR SELECT TO recurrence_converter
    USING (user_id = (SELECT recurrence_private.request_owner()));
CREATE POLICY recurrence_conversion_receipt_insert ON recurrence_private.action_receipts FOR INSERT TO recurrence_converter
    WITH CHECK (user_id = (SELECT recurrence_private.request_owner()));

-- Calendar arithmetic only. The caller validates the rule; no timezone durations.
CREATE FUNCTION recurrence_private.fixed_slot_date(anchor date, frequency text, step integer,
    weekdays smallint[], slot bigint, ending date)
RETURNS date LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
    selected smallint[];
    first_week smallint[];
    monday date;
    offset_days numeric;
    offset_units numeric;
    month_index integer;
    target_year integer;
    target_month integer;
    result date;
BEGIN
    IF anchor IS NULL OR anchor NOT BETWEEN DATE '0001-01-01' AND DATE '9999-12-31'
       OR step IS NULL OR step <= 0 OR slot IS NULL OR slot < 0 OR slot > 9007199254740991
       OR frequency IS NULL OR frequency NOT IN ('day','week','month','year')
       OR NOT recurrence_private.valid_weekdays(weekdays)
       OR (ending IS NOT NULL AND (ending < anchor OR ending > DATE '9999-12-31')) THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Invalid fixed recurrence calculation';
    END IF;
    IF slot >= 3652059 THEN RETURN NULL; END IF;
    IF frequency = 'day' THEN
        offset_days := slot::numeric * step;
        IF offset_days > DATE '9999-12-31' - anchor THEN RETURN NULL; END IF;
        result := anchor + offset_days::integer;
    ELSIF frequency = 'week' THEN
        SELECT array_agg(d ORDER BY d) INTO selected
            FROM unnest(coalesce(weekdays, ARRAY[extract(isodow FROM anchor)::smallint])) AS d;
        monday := anchor - (extract(isodow FROM anchor)::integer - 1);
        SELECT array_agg(d ORDER BY d) INTO first_week FROM unnest(selected) AS d
            WHERE d >= extract(isodow FROM anchor);
        IF slot < coalesce(cardinality(first_week),0) THEN
            result := monday + first_week[slot::integer + 1] - 1;
        ELSE
            slot := slot - coalesce(cardinality(first_week),0);
            offset_days := (slot / cardinality(selected) + 1)::numeric * step * 7
                + selected[(slot % cardinality(selected))::integer + 1] - 1;
            IF offset_days > DATE '9999-12-31' - monday THEN RETURN NULL; END IF;
            result := monday + offset_days::integer;
        END IF;
    ELSE
        offset_units := slot::numeric * step;
        IF frequency = 'month' THEN
            IF offset_units > (9999-extract(year FROM anchor))*12+12-extract(month FROM anchor) THEN RETURN NULL; END IF;
            month_index := extract(year FROM anchor)::integer*12+extract(month FROM anchor)::integer-1+offset_units::integer;
            target_year := month_index / 12;
            target_month := month_index % 12 + 1;
        ELSE
            IF offset_units > 9999-extract(year FROM anchor) THEN RETURN NULL; END IF;
            target_year := extract(year FROM anchor)::integer+offset_units::integer;
            target_month := extract(month FROM anchor)::integer;
        END IF;
        result := make_date(target_year,target_month,least(extract(day FROM anchor)::integer,
            extract(day FROM make_date(target_year,target_month,1)+interval '1 month - 1 day')::integer));
    END IF;
    RETURN CASE WHEN ending IS NULL OR result <= ending THEN result ELSE NULL END;
END;
$$;

CREATE FUNCTION recurrence_private.next_conversion_slot(rule public.recurring_rule_versions, cutoff timestamptz)
RETURNS TABLE(slot_index bigint, scheduled_date date, available_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
    low bigint := 1; -- Slot zero is the converted task, including future starts.
    high bigint := 3652059;
    middle bigint;
    candidate date;
    local_today date := (cutoff AT TIME ZONE rule.timezone)::date;
BEGIN
    WHILE low < high LOOP
        middle := (low + high) / 2;
        candidate := recurrence_private.fixed_slot_date(rule.anchor_date,rule.frequency,rule.interval,rule.weekdays,middle,rule.end_date);
        IF candidate IS NULL OR candidate >= local_today THEN high := middle; ELSE low := middle + 1; END IF;
    END LOOP;
    slot_index := low;
    scheduled_date := recurrence_private.fixed_slot_date(rule.anchor_date,rule.frequency,rule.interval,rule.weekdays,low,rule.end_date);
    IF scheduled_date IS NULL THEN RETURN; END IF;
    available_at := recurrence_private.resolve_boundary(scheduled_date,rule.timezone);
    -- Compare the actual instant too: a folded midnight can still be ahead even
    -- after the first midnight has put the local clock on that calendar date.
    IF available_at <= cutoff THEN
        slot_index := slot_index + 1;
        scheduled_date := recurrence_private.fixed_slot_date(rule.anchor_date,rule.frequency,rule.interval,rule.weekdays,slot_index,rule.end_date);
        IF scheduled_date IS NULL THEN RETURN; END IF;
        available_at := recurrence_private.resolve_boundary(scheduled_date,rule.timezone);
    END IF;
    IF available_at <= cutoff THEN
        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Recurrence boundary is not after conversion';
    END IF;
    RETURN NEXT;
END;
$$;
REVOKE ALL ON FUNCTION recurrence_private.fixed_slot_date(date,text,integer,smallint[],bigint,date),
    recurrence_private.next_conversion_slot(public.recurring_rule_versions,timestamptz)
    FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION recurrence_private.fixed_slot_date(date,text,integer,smallint[],bigint,date),
    recurrence_private.next_conversion_slot(public.recurring_rule_versions,timestamptz) TO recurrence_converter;

CREATE FUNCTION public.convert_task_to_recurring(p_task_id uuid, p_request_id uuid,
    p_expected_updated_at timestamptz, p_rule jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = '' SET row_security = on SET timezone = 'UTC' SET lock_timeout = '5s'
AS $$
DECLARE
    owner_id uuid := recurrence_private.request_owner();
    task record;
    receipt recurrence_private.action_receipts%ROWTYPE;
    rule public.recurring_rule_versions%ROWTYPE;
    normalized jsonb;
    request jsonb;
    mode text;
    frequency text;
    step integer;
    weekdays smallint[];
    anchor date;
    ending date;
    field text;
    zone text;
    policy text;
    series_id uuid;
    rule_id uuid;
    cutoff timestamptz;
    activation timestamptz;
    next_slot record;
BEGIN
    IF owner_id IS NULL THEN RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Not authenticated'; END IF;
    IF p_task_id IS NULL OR p_request_id IS NULL OR p_expected_updated_at IS NULL OR NOT isfinite(p_expected_updated_at)
       OR p_rule IS NULL OR jsonb_typeof(p_rule) <> 'object' OR octet_length(p_rule::text) > 16384 THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Invalid conversion request';
    END IF;
    IF EXISTS (SELECT FROM jsonb_object_keys(p_rule) AS k WHERE k NOT IN
        ('mode','frequency','interval','weekdays','anchor_date','end_date','date_field','timezone','unfinished_policy')) THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Unknown recurrence rule field';
    END IF;
    mode := p_rule->>'mode'; frequency := p_rule->>'frequency'; field := p_rule->>'date_field';
    zone := p_rule->>'timezone'; policy := p_rule->>'unfinished_policy';
    IF mode IS NULL OR mode NOT IN ('fixed','after_completion')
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
    IF coalesce(p_rule->>'anchor_date','') !~ '^\d{4}-\d{2}-\d{2}$'
       OR (p_rule->>'end_date' IS NOT NULL AND p_rule->>'end_date' !~ '^\d{4}-\d{2}-\d{2}$') THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Recurrence dates must use YYYY-MM-DD';
    END IF;
    anchor := (p_rule->>'anchor_date')::date; ending := (p_rule->>'end_date')::date;
    activation := recurrence_private.resolve_boundary(anchor,zone);
    IF ending IS NOT NULL AND (ending < anchor OR ending > DATE '9999-12-31') THEN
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
        IF NOT extract(isodow FROM anchor)::smallint = ANY(weekdays) THEN
            RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'First date must match a selected weekday';
        END IF;
    END IF;
    normalized := jsonb_build_object('mode',mode,'frequency',frequency,'interval',step,'weekdays',weekdays,
        'anchor_date',anchor,'end_date',ending,'date_field',field,'timezone',zone,'unfinished_policy',policy);
    request := jsonb_build_object('task_id',p_task_id,'expected_updated_at',p_expected_updated_at,'rule',normalized);

    -- Only request identity is serialized here; unrelated tasks stay independent.
    -- Hash collisions add contention, never authorization or incorrect identity.
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(owner_id::text || ':' || p_request_id::text,0));
    SELECT * INTO receipt FROM recurrence_private.action_receipts WHERE user_id=owner_id AND request_id=p_request_id;
    IF FOUND THEN
        IF receipt.operation <> 'convert' OR receipt.request IS DISTINCT FROM request THEN
            RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Request ID was already used with different parameters';
        END IF;
    ELSE
        SELECT id,user_id,title,description,project_id,is_done,status,completed_at,updated_at,
            recurring_series_id INTO task FROM public.tasks WHERE id=p_task_id AND user_id=owner_id FOR UPDATE;
        IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Task not found or access denied'; END IF;
        IF task.recurring_series_id IS NOT NULL THEN
            RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Task is already recurring';
        END IF;
        IF task.is_done OR task.completed_at IS NOT NULL OR task.status NOT IN ('todo','in_progress','waiting','deferred') THEN
            RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Only active incomplete tasks can be converted';
        END IF;
        IF task.updated_at IS DISTINCT FROM p_expected_updated_at THEN
            RAISE EXCEPTION USING ERRCODE = '40001', MESSAGE = 'Task changed; refresh before converting';
        END IF;
        cutoff := clock_timestamp();
        series_id := gen_random_uuid(); rule_id := gen_random_uuid();
        SELECT NULL::bigint AS slot_index, NULL::date AS scheduled_date, NULL::timestamptz AS available_at INTO next_slot;
        rule.anchor_date := anchor; rule.frequency := frequency; rule.interval := step;
        rule.weekdays := weekdays; rule.end_date := ending; rule.timezone := zone;
        IF mode='fixed' THEN
            SELECT * INTO next_slot FROM recurrence_private.next_conversion_slot(rule,cutoff);
        END IF;
        INSERT INTO public.recurring_series(id,user_id,mode,template_title,template_description,template_project_id,
            current_rule_id,generation_revision,last_generated_rule_id,last_generated_index,reconciled_through,advancing_task_id,next_work_at)
        VALUES (series_id,owner_id,mode,task.title,task.description,task.project_id,rule_id,1,rule_id,0,cutoff,
            CASE WHEN mode='after_completion' THEN p_task_id ELSE NULL END,next_slot.available_at);
        INSERT INTO public.recurring_rule_versions(id,user_id,series_id,mode,version_no,frequency,interval,weekdays,
            anchor_date,end_date,date_field,timezone,unfinished_policy,generation_from)
        VALUES (rule_id,owner_id,series_id,mode,1,frequency,step,weekdays,anchor,ending,field,zone,policy,cutoff)
        RETURNING * INTO rule;
        -- No future tasks or missed historical rows are created in conversion.
        UPDATE public.tasks SET recurring_series_id=series_id,recurrence_rule_id=rule_id,recurrence_index=0,
            original_scheduled_date=anchor,original_available_at=activation,
            original_expires_on=CASE WHEN policy='replace' THEN next_slot.scheduled_date ELSE NULL END,
            original_expires_at=CASE WHEN policy='replace' THEN next_slot.available_at ELSE NULL END,
            recurrence_policy=policy,keep_outstanding_override=false,recurrence_outcome='pending',recurrence_revision=1,
            recurrence_calendar_anchor_date=anchor,
            planned_date=CASE WHEN field='planned_date' THEN anchor ELSE planned_date END,
            due_date=CASE WHEN field='due_date' THEN anchor ELSE due_date END
        WHERE id=p_task_id AND user_id=owner_id;
        INSERT INTO recurrence_private.action_receipts(user_id,request_id,operation,series_id,task_id,request,applied_revision,affected_task_ids)
        VALUES (owner_id,p_request_id,'convert',series_id,p_task_id,request,1,ARRAY[p_task_id]) RETURNING * INTO receipt;
    END IF;
    -- Return identities and fresh revisions, never a saved whole-task snapshot.
    RETURN (SELECT jsonb_build_object('task_id',t.id,'series_id',s.id,'rule_id',t.recurrence_rule_id,
        'applied_revision',receipt.applied_revision,'current_series_revision',s.generation_revision,
        'current_task_revision',t.recurrence_revision,'current_task_updated_at',t.updated_at,'refresh_required',true)
        FROM public.tasks t JOIN public.recurring_series s ON s.id=t.recurring_series_id AND s.user_id=t.user_id
        WHERE t.id=receipt.task_id AND t.user_id=owner_id AND s.id=receipt.series_id);
END;
$$;
GRANT CREATE ON SCHEMA public TO recurrence_converter;
ALTER FUNCTION public.convert_task_to_recurring(uuid,uuid,timestamptz,jsonb) OWNER TO recurrence_converter;
REVOKE CREATE ON SCHEMA public FROM recurrence_converter;
SET LOCAL ROLE recurrence_converter;
REVOKE ALL ON FUNCTION public.convert_task_to_recurring(uuid,uuid,timestamptz,jsonb) FROM PUBLIC, anon, authenticated, service_role;
RESET ROLE;

-- Preserve historical guards; permit only this non-login role to attach a one-off.
CREATE OR REPLACE FUNCTION recurrence_private.guard_task_recurrence()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
    rule public.recurring_rule_versions%ROWTYPE;
    metadata_changed boolean;
    is_conversion boolean := false;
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
        IF current_user <> 'postgres' AND NOT is_conversion AND (metadata_changed OR (OLD.recurring_series_id IS NOT NULL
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
        IF current_user <> 'postgres' AND NOT is_conversion THEN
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
DO $$
BEGIN
    IF NOT has_schema_privilege('postgres','auth','USAGE')
       OR NOT has_function_privilege('postgres','auth.uid()','EXECUTE')
       OR NOT has_function_privilege('recurrence_converter','recurrence_private.request_owner()','EXECUTE') THEN
        RAISE EXCEPTION 'Recurrence converter lacks required native auth access';
    END IF;
END;
$$;
REVOKE recurrence_converter FROM postgres;
COMMIT;
