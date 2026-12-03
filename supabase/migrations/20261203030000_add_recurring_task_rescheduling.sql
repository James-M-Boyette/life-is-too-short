-- Inactive occurrence-only scheduling. Existing rules/series rows are not written.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
DO $$ BEGIN IF current_user<>'postgres' THEN RAISE EXCEPTION 'Rescheduling installation requires postgres'; END IF; END $$;

-- Reuse the bounded lifecycle executor; no client/table-owner privilege expansion.
GRANT UPDATE (planned_date,due_date) ON public.tasks TO recurrence_outcome_executor;

CREATE FUNCTION recurrence_private.reschedule_occurrence(task_id uuid,request_id uuid,
    expected_task_revision bigint,expected_series_revision bigint,field text,new_date date,confirm_keep boolean)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=''
AS $$
DECLARE
    owner_id uuid := recurrence_private.request_owner();
    series_id uuid;
    series public.recurring_series%ROWTYPE;
    task public.tasks%ROWTYPE;
    origin public.recurring_rule_versions%ROWTYPE;
    receipt recurrence_private.action_receipts%ROWTYPE;
    request jsonb;
    cutoff timestamptz;
    new_boundary timestamptz;
    needs_keep boolean := false;
BEGIN
    IF owner_id IS NULL THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Not authenticated'; END IF;
    IF task_id IS NULL OR request_id IS NULL OR expected_task_revision IS NULL OR expected_task_revision<1
       OR expected_series_revision IS NULL OR expected_series_revision<1 OR confirm_keep IS NULL
       OR field IS NULL OR field NOT IN ('planned_date','due_date')
       OR (new_date IS NOT NULL AND new_date NOT BETWEEN DATE '0001-01-01' AND DATE '9999-12-31') THEN
        RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid occurrence rescheduling request';
    END IF;
    request := jsonb_build_object('task_id',task_id,'task_revision',expected_task_revision,
        'series_revision',expected_series_revision,'field',field,'date',new_date,'confirm_keep',confirm_keep);
    PERFORM pg_advisory_xact_lock(hashtextextended(owner_id::text||':'||request_id::text,0));
    SELECT r.* INTO receipt FROM recurrence_private.action_receipts r
        WHERE r.user_id=owner_id AND r.request_id=reschedule_occurrence.request_id;
    IF FOUND THEN
        IF receipt.operation<>'reschedule' OR receipt.request IS DISTINCT FROM request THEN
            RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Request ID was already used with different parameters';
        END IF;
    ELSE
        SELECT t.recurring_series_id INTO series_id FROM public.tasks t WHERE t.id=task_id AND t.user_id=owner_id;
        IF series_id IS NULL THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Recurring task not found or access denied'; END IF;
        SELECT s.* INTO series FROM public.recurring_series s WHERE s.id=series_id AND s.user_id=owner_id FOR UPDATE;
        IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Series not found or access denied'; END IF;
        SELECT t.* INTO task FROM public.tasks t
            WHERE t.id=task_id AND t.user_id=owner_id AND t.recurring_series_id=series.id FOR UPDATE;
        IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Recurring task not found or access denied'; END IF;
        IF task.recurrence_revision<>expected_task_revision OR series.generation_revision<>expected_series_revision THEN
            RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Occurrence or series changed; refresh before retrying';
        END IF;
        IF task.recurrence_outcome<>'pending' THEN
            RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Only pending occurrences can be rescheduled';
        END IF;
        cutoff := clock_timestamp();
        IF recurrence_private.replace_expired(task.recurrence_policy,task.keep_outstanding_override,task.original_expires_at,cutoff) THEN
            RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='RECURRENCE_CATCH_UP_REQUIRED: occurrence expired; reconcile before rescheduling';
        END IF;
        SELECT r.* INTO STRICT origin FROM public.recurring_rule_versions r
            WHERE r.id=task.recurrence_rule_id AND r.series_id=series.id AND r.user_id=owner_id;
        IF new_date IS NOT NULL THEN
            -- Use the originating zone and frozen boundary, not a newer rule's zone.
            new_boundary := recurrence_private.resolve_boundary(new_date,origin.timezone);
        END IF;
        IF confirm_keep AND task.recurrence_policy IS DISTINCT FROM 'replace' THEN
            RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Keep override applies only to fixed Replace occurrences';
        END IF;
        IF task.recurrence_policy IS NOT DISTINCT FROM 'replace' AND task.original_expires_at IS NOT NULL THEN
            needs_keep := (new_date IS NULL AND field=origin.date_field)
                OR (new_date IS NOT NULL AND (new_date>=task.original_expires_on OR new_boundary>=task.original_expires_at));
        END IF;
        IF needs_keep AND NOT task.keep_outstanding_override AND NOT confirm_keep THEN
            RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='RECURRENCE_KEEP_CONFIRMATION_REQUIRED: confirm keeping this occurrence outstanding';
        END IF;
        IF field='planned_date' THEN
            UPDATE public.tasks t SET planned_date=new_date,
                keep_outstanding_override=task.keep_outstanding_override OR confirm_keep WHERE t.id=task.id;
        ELSE
            UPDATE public.tasks t SET due_date=new_date,
                keep_outstanding_override=task.keep_outstanding_override OR confirm_keep WHERE t.id=task.id;
        END IF;
        -- No series/rule/head/cursor update. The task guard increments its revision.
        INSERT INTO recurrence_private.action_receipts(user_id,request_id,operation,series_id,task_id,request,applied_revision,affected_task_ids)
            VALUES (owner_id,request_id,'reschedule',series.id,task.id,request,series.generation_revision,ARRAY[task.id])
            RETURNING * INTO receipt;
    END IF;
    RETURN (SELECT jsonb_build_object('operation','reschedule','task_id',t.id,'series_id',s.id,'rule_id',t.recurrence_rule_id,
        'affected_task_ids',receipt.affected_task_ids,'applied_revision',receipt.applied_revision,
        'current_task_revision',t.recurrence_revision,'current_series_revision',s.generation_revision,'refresh_required',true)
        FROM public.tasks t JOIN public.recurring_series s ON s.id=t.recurring_series_id AND s.user_id=t.user_id
        WHERE t.id=receipt.task_id AND t.user_id=owner_id AND s.id=receipt.series_id);
END;
$$;
REVOKE ALL ON FUNCTION recurrence_private.reschedule_occurrence(uuid,uuid,bigint,bigint,text,date,boolean)
    FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION recurrence_private.reschedule_occurrence(uuid,uuid,bigint,bigint,text,date,boolean)
    TO recurrence_outcome_executor;

CREATE FUNCTION public.reschedule_recurring_occurrence(p_task_id uuid,p_request_id uuid,
    p_expected_task_revision bigint,p_expected_series_revision bigint,p_field text,p_date date,p_keep_outstanding boolean)
RETURNS jsonb LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path='' SET row_security=on SET timezone='UTC' SET lock_timeout='5s'
AS $$ SELECT recurrence_private.reschedule_occurrence(p_task_id,p_request_id,p_expected_task_revision,p_expected_series_revision,p_field,p_date,p_keep_outstanding) $$;
GRANT recurrence_outcome_executor TO postgres WITH SET TRUE, INHERIT FALSE;
GRANT CREATE ON SCHEMA public TO recurrence_outcome_executor;
ALTER FUNCTION public.reschedule_recurring_occurrence(uuid,uuid,bigint,bigint,text,date,boolean) OWNER TO recurrence_outcome_executor;
REVOKE CREATE ON SCHEMA public FROM recurrence_outcome_executor;
SET LOCAL ROLE recurrence_outcome_executor;
REVOKE ALL ON FUNCTION public.reschedule_recurring_occurrence(uuid,uuid,bigint,bigint,text,date,boolean)
    FROM PUBLIC,anon,authenticated,service_role;
RESET ROLE;
REVOKE recurrence_outcome_executor FROM postgres;
COMMIT;
