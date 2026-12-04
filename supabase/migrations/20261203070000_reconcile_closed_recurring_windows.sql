-- Account for required closed-window history independently of series state.
-- Existing helper definitions/ACLs, caller boundaries and all budgets remain.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
DO $$ BEGIN IF current_user<>'postgres' THEN RAISE EXCEPTION 'Closed-window reconciliation installation requires postgres'; END IF; END $$;

CREATE OR REPLACE FUNCTION recurrence_private.series_next_work(series public.recurring_series)
RETURNS timestamptz LANGUAGE sql STABLE SECURITY INVOKER SET search_path=''
AS $$
    SELECT min(work_at) FROM (
        SELECT min(t.original_expires_at) AS work_at FROM public.tasks t
            WHERE t.recurring_series_id=series.id AND t.user_id=series.user_id AND t.recurrence_outcome='pending'
                AND t.recurrence_policy='replace' AND NOT t.keep_outstanding_override
        UNION ALL
        SELECT min(recurrence_private.rule_next_work(r)) FROM public.recurring_rule_versions r
            WHERE r.series_id=series.id AND r.user_id=series.user_id AND r.mode='fixed'
                AND series.mode='fixed' AND (series.state='active' OR r.generation_until IS NOT NULL)
    ) candidates
$$;

-- Shared engine accepts an owner only from its closed, separately authorized
-- wrappers. NULL is the private worker scope, not an authenticated API option.
CREATE OR REPLACE FUNCTION recurrence_private.reconcile_batch(owner_id uuid,slot_limit integer,series_limit integer)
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
        IF series.mode='fixed' AND processed+blocked_attempt_units<slot_limit AND NOT deadline_reached AND NOT series_blocked THEN
            processed_before_generation:=processed; generated_before:=generated;
            affected_before:=affected; progress_before:=progress;
            BEGIN
            FOR rule IN SELECT r.* FROM public.recurring_rule_versions r WHERE r.series_id=series.id AND r.user_id=series.user_id
                AND r.mode='fixed' AND (series.state='active' OR r.generation_until IS NOT NULL)
                AND recurrence_private.rule_next_work(r)<=cutoff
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


COMMIT;
