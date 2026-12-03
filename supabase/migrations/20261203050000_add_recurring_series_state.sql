-- Inactive owner-authorized Pause/End only. No Resume, rule revisions or jobs.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
DO $$ BEGIN IF current_user<>'postgres' THEN RAISE EXCEPTION 'Series-state installation requires postgres'; END IF; END $$;

-- The existing outcome executor already owns owner-scoped series locking and
-- receipt access. Only these two additional columns are needed; never grant
-- clients direct series/rule DML or permission to rewrite rule definitions.
GRANT UPDATE (state) ON public.recurring_series TO recurrence_outcome_executor;
GRANT UPDATE (generation_until) ON public.recurring_rule_versions TO recurrence_outcome_executor;
-- PostgreSQL rechecks the existing weekday CHECK even on a window-only UPDATE.
GRANT EXECUTE ON FUNCTION recurrence_private.valid_weekdays(smallint[]) TO recurrence_outcome_executor;
CREATE POLICY recurrence_outcome_rule_close ON public.recurring_rule_versions FOR UPDATE TO recurrence_outcome_executor
    USING (user_id=(SELECT recurrence_private.request_owner()))
    WITH CHECK (user_id=(SELECT recurrence_private.request_owner()));

CREATE FUNCTION recurrence_private.guard_ended_series()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=''
AS $$
BEGIN
    IF OLD.state='ended' AND NEW.state IS DISTINCT FROM OLD.state THEN
        RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Ended recurring series cannot be reactivated';
    END IF;
    RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION recurrence_private.guard_ended_series() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER guard_ended_series BEFORE UPDATE OF state ON public.recurring_series
    FOR EACH ROW EXECUTE FUNCTION recurrence_private.guard_ended_series();

CREATE FUNCTION recurrence_private.apply_series_state(operation text,series_id uuid,request_id uuid,expected_series_revision bigint)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=''
AS $$
DECLARE
    owner_id uuid:=recurrence_private.request_owner();
    series public.recurring_series%ROWTYPE;
    rule public.recurring_rule_versions%ROWTYPE;
    receipt recurrence_private.action_receipts%ROWTYPE;
    request jsonb;
    target_state text;
    cutoff timestamptz;
    expiry_hint timestamptz;
BEGIN
    IF owner_id IS NULL THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Not authenticated'; END IF;
    IF operation IS NULL OR operation NOT IN ('pause','end') OR series_id IS NULL OR request_id IS NULL
       OR expected_series_revision IS NULL OR expected_series_revision<1 THEN
        RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid series-state request';
    END IF;
    request:=jsonb_build_object('series_id',series_id,'series_revision',expected_series_revision);
    PERFORM pg_advisory_xact_lock(hashtextextended(owner_id::text||':'||request_id::text,0));
    SELECT r.* INTO receipt FROM recurrence_private.action_receipts r
        WHERE r.user_id=owner_id AND r.request_id=apply_series_state.request_id;
    IF FOUND THEN
        IF receipt.operation<>operation OR receipt.request IS DISTINCT FROM request THEN
            RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Request ID was already used with different parameters';
        END IF;
    ELSE
        -- No task writes/locks: the series lock orders this operation against
        -- workers, completion advancement, rescheduling and later rule editing.
        SELECT s.* INTO series FROM public.recurring_series s
            WHERE s.id=series_id AND s.user_id=owner_id FOR UPDATE;
        IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Series not found or access denied'; END IF;
        IF series.generation_revision<>expected_series_revision THEN
            RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Series changed; refresh before retrying';
        END IF;
        target_state:=CASE WHEN operation='pause' THEN 'paused' ELSE 'ended' END;
        IF series.state='ended' AND operation='pause' THEN
            RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Ended recurring series cannot be paused';
        END IF;
        IF series.state<>target_state THEN
            cutoff:=clock_timestamp();
            SELECT r.* INTO STRICT rule FROM public.recurring_rule_versions r
                WHERE r.id=series.current_rule_id AND r.series_id=series.id AND r.user_id=owner_id FOR UPDATE;
            IF rule.generation_until IS NULL THEN
                -- A not-yet-open window closes empty at its own start. Never
                -- move generation_from or overwrite an already-frozen closure.
                UPDATE public.recurring_rule_versions r SET generation_until=greatest(cutoff,rule.generation_from)
                    WHERE r.id=rule.id;
            END IF;
            SELECT min(t.original_expires_at) INTO expiry_hint FROM public.tasks t
                WHERE t.recurring_series_id=series.id AND t.user_id=owner_id
                    AND t.recurrence_outcome='pending' AND t.recurrence_policy='replace' AND NOT t.keep_outstanding_override;
            UPDATE public.recurring_series s SET state=target_state,generation_revision=s.generation_revision+1,
                updated_at=cutoff,next_work_at=expiry_hint WHERE s.id=series.id RETURNING s.* INTO series;
        END IF;
        -- A new request for the current target is a revision-checked no-op;
        -- record its acknowledgement without touching the series or rule again.
        INSERT INTO recurrence_private.action_receipts(user_id,request_id,operation,series_id,task_id,request,applied_revision,affected_task_ids)
            VALUES(owner_id,request_id,operation,series.id,NULL,request,series.generation_revision,'{}'::uuid[])
            RETURNING * INTO receipt;
    END IF;
    RETURN (SELECT jsonb_build_object('operation',receipt.operation,'series_id',s.id,'current_rule_id',s.current_rule_id,
        'applied_revision',receipt.applied_revision,'current_series_revision',s.generation_revision,
        'current_state',s.state,'refresh_required',true)
        FROM public.recurring_series s WHERE s.id=receipt.series_id AND s.user_id=owner_id);
END;
$$;
REVOKE ALL ON FUNCTION recurrence_private.apply_series_state(text,uuid,uuid,bigint) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION recurrence_private.apply_series_state(text,uuid,uuid,bigint) TO recurrence_outcome_executor;

CREATE FUNCTION public.pause_recurring_series(p_series_id uuid,p_request_id uuid,p_expected_series_revision bigint)
RETURNS jsonb LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path='' SET row_security=on SET timezone='UTC' SET lock_timeout='5s'
AS $$ SELECT recurrence_private.apply_series_state('pause',p_series_id,p_request_id,p_expected_series_revision) $$;
CREATE FUNCTION public.end_recurring_series(p_series_id uuid,p_request_id uuid,p_expected_series_revision bigint)
RETURNS jsonb LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path='' SET row_security=on SET timezone='UTC' SET lock_timeout='5s'
AS $$ SELECT recurrence_private.apply_series_state('end',p_series_id,p_request_id,p_expected_series_revision) $$;
GRANT recurrence_outcome_executor TO postgres WITH SET TRUE,INHERIT FALSE;
GRANT CREATE ON SCHEMA public TO recurrence_outcome_executor;
ALTER FUNCTION public.pause_recurring_series(uuid,uuid,bigint) OWNER TO recurrence_outcome_executor;
ALTER FUNCTION public.end_recurring_series(uuid,uuid,bigint) OWNER TO recurrence_outcome_executor;
REVOKE CREATE ON SCHEMA public FROM recurrence_outcome_executor;
SET LOCAL ROLE recurrence_outcome_executor;
REVOKE ALL ON FUNCTION public.pause_recurring_series(uuid,uuid,bigint),public.end_recurring_series(uuid,uuid,bigint)
    FROM PUBLIC,anon,authenticated,service_role;
RESET ROLE;
REVOKE recurrence_outcome_executor FROM postgres;
COMMIT;
