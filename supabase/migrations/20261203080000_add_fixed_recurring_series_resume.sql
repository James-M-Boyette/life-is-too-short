-- Inactive fixed-only Resume. Old windows/cursors/tasks are never rewritten.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
DO $$ BEGIN IF current_user<>'postgres' THEN RAISE EXCEPTION 'Fixed Resume installation requires postgres'; END IF; END $$;
-- Existing editor RLS is owner-scoped; only the state column is new authority.
-- The terminal End trigger remains unchanged and active.
GRANT UPDATE (state) ON public.recurring_series TO recurrence_rule_editor;

CREATE FUNCTION recurrence_private.resume_fixed_series(series_id uuid,request_id uuid,expected_series_revision bigint,first_date date,definition jsonb)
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
        RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid fixed Resume request';
    END IF;
    normalized:=recurrence_private.normalize_fixed_revision(definition,first_date);
    request:=jsonb_build_object('series_id',series_id,'series_revision',expected_series_revision,'first_date',first_date,'rule',normalized);
    PERFORM pg_advisory_xact_lock(hashtextextended(owner_id::text||':'||request_id::text,0));
    SELECT r.* INTO receipt FROM recurrence_private.action_receipts r
        WHERE r.user_id=owner_id AND r.request_id=resume_fixed_series.request_id;
    IF FOUND THEN
        IF receipt.operation<>'resume' OR (receipt.request-ARRAY['applied_rule_id','cutover_at']) IS DISTINCT FROM request THEN
            RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Request ID was already used with different parameters';
        END IF;
    ELSE
        SELECT s.* INTO series FROM public.recurring_series s WHERE s.id=series_id AND s.user_id=owner_id FOR UPDATE;
        IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Series not found or access denied'; END IF;
        IF series.generation_revision<>expected_series_revision THEN
            RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Series changed; refresh before retrying';
        END IF;
        IF series.state<>'paused' OR series.mode<>'fixed' THEN
            RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Only Paused fixed series can Resume';
        END IF;
        IF EXISTS(SELECT FROM recurrence_private.reconciliation_turns t WHERE t.series_id=series.id AND t.user_id=owner_id AND t.boundary_blocked_at IS NOT NULL) THEN
            RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='RECURRENCE_BOUNDARY_BLOCKED: repair required before Resume';
        END IF;
        cutoff:=clock_timestamp();
        activation:=recurrence_private.resolve_boundary(first_date,normalized->>'timezone');
        IF activation<=cutoff THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='First occurrence must be strictly after the server cutoff'; END IF;
        SELECT r.* INTO STRICT old_rule FROM public.recurring_rule_versions r
            WHERE r.id=series.current_rule_id AND r.series_id=series.id AND r.user_id=owner_id FOR UPDATE;
        -- Normal Pause closes every applicable current window; historical edits
        -- already closed earlier versions. Do not guess or repair inconsistent
        -- state, or reactivate an old open interval across the paused gap.
        IF EXISTS(SELECT FROM public.recurring_rule_versions r WHERE r.series_id=series.id AND r.user_id=owner_id
            AND (r.generation_until IS NULL OR (r.generation_until>cutoff AND r.generation_until>r.generation_from))) THEN
            RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='Resume requires closed historical windows; repair inconsistent history first';
        END IF;
        SELECT max(r.version_no)+1 INTO next_version FROM public.recurring_rule_versions r WHERE r.series_id=series.id AND r.user_id=owner_id;
        INSERT INTO public.recurring_rule_versions(id,user_id,series_id,version_no,mode,frequency,interval,weekdays,anchor_date,end_date,
            date_field,timezone,unfinished_policy,generation_from)
        VALUES(gen_random_uuid(),owner_id,series.id,next_version,'fixed',normalized->>'frequency',(normalized->>'interval')::integer,
            CASE WHEN normalized->'weekdays'<>'null'::jsonb THEN ARRAY(SELECT x::text::smallint FROM jsonb_array_elements(normalized->'weekdays') x) END,
            (normalized->>'anchor_date')::date,(normalized->>'end_date')::date,normalized->>'date_field',normalized->>'timezone',normalized->>'unfinished_policy',activation)
        RETURNING * INTO created;
        -- Evaluate the new open window as Active without publishing partial
        -- state. This is discovery only, never inline historical generation.
        series.state:='active';
        hint:=recurrence_private.series_next_work(series);
        IF hint='-infinity'::timestamptz THEN
            RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='RECURRENCE_CATCH_UP_REQUIRED: invalid historical boundary requires reconciliation';
        END IF;
        UPDATE public.recurring_series s SET state='active',current_rule_id=created.id,generation_revision=s.generation_revision+1,
            updated_at=cutoff,next_work_at=hint WHERE s.id=series.id RETURNING s.* INTO series;
        INSERT INTO recurrence_private.action_receipts(user_id,request_id,operation,series_id,task_id,request,applied_revision,affected_task_ids)
            VALUES(owner_id,request_id,'resume',series.id,NULL,request||jsonb_build_object('applied_rule_id',created.id,'cutover_at',cutoff),series.generation_revision,'{}'::uuid[])
            RETURNING * INTO receipt;
    END IF;
    RETURN (SELECT jsonb_build_object('operation','resume','series_id',s.id,'rule_id',r.id,'rule_version_no',r.version_no,
        'cutover_at',receipt.request->'cutover_at','first_occurrence_date',receipt.request->'first_date',
        'applied_revision',receipt.applied_revision,'current_rule_id',s.current_rule_id,'current_series_revision',s.generation_revision,
        'current_state',s.state,'refresh_required',true)
        FROM public.recurring_series s JOIN public.recurring_rule_versions r ON r.id=(receipt.request->>'applied_rule_id')::uuid
            AND r.series_id=s.id AND r.user_id=s.user_id WHERE s.id=receipt.series_id AND s.user_id=owner_id);
END;
$$;
REVOKE ALL ON FUNCTION recurrence_private.resume_fixed_series(uuid,uuid,bigint,date,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION recurrence_private.resume_fixed_series(uuid,uuid,bigint,date,jsonb) TO recurrence_rule_editor;
CREATE FUNCTION public.resume_recurring_series(p_series_id uuid,p_request_id uuid,p_expected_series_revision bigint,p_first_occurrence_date date,p_rule jsonb)
RETURNS jsonb LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path='' SET row_security=on SET timezone='UTC' SET lock_timeout='5s'
AS $$ SELECT recurrence_private.resume_fixed_series(p_series_id,p_request_id,p_expected_series_revision,p_first_occurrence_date,p_rule) $$;
GRANT recurrence_rule_editor TO postgres WITH SET TRUE,INHERIT FALSE;
GRANT CREATE ON SCHEMA public TO recurrence_rule_editor;
ALTER FUNCTION public.resume_recurring_series(uuid,uuid,bigint,date,jsonb) OWNER TO recurrence_rule_editor;
REVOKE CREATE ON SCHEMA public FROM recurrence_rule_editor;
SET LOCAL ROLE recurrence_rule_editor;
REVOKE ALL ON FUNCTION public.resume_recurring_series(uuid,uuid,bigint,date,jsonb) FROM PUBLIC,anon,authenticated,service_role;
RESET ROLE;
REVOKE recurrence_rule_editor FROM postgres;
COMMIT;
