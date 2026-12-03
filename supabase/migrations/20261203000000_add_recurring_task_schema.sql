-- Additive, inactive recurrence foundation. No lifecycle RPC or worker is exposed.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

CREATE SCHEMA recurrence_private AUTHORIZATION postgres;
REVOKE ALL ON SCHEMA recurrence_private FROM PUBLIC, anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA recurrence_private
    REVOKE ALL ON TABLES FROM PUBLIC, anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA recurrence_private
    REVOKE ALL ON FUNCTIONS FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION recurrence_private.valid_timezone(zone text)
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
    SELECT zone IS NOT NULL
       AND zone ~ '^(UTC|[A-Za-z0-9_+.-]+(/[A-Za-z0-9_+.-]+)+)$'
       AND EXISTS (SELECT FROM pg_catalog.pg_timezone_names WHERE name = zone);
$$;

CREATE FUNCTION recurrence_private.valid_weekdays(days smallint[])
RETURNS boolean LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path = ''
AS $$
    SELECT days IS NULL OR (
        pg_catalog.array_ndims(days) = 1 AND pg_catalog.array_lower(days, 1) = 1
        AND pg_catalog.cardinality(days) BETWEEN 1 AND 7
        AND NOT EXISTS (SELECT FROM pg_catalog.unnest(days) AS d WHERE d IS NULL OR d NOT BETWEEN 1 AND 7)
        AND pg_catalog.cardinality(days) = (SELECT count(DISTINCT d) FROM pg_catalog.unnest(days) AS d)
    );
$$;

-- PostgreSQL resolves gaps with the pre-transition offset and folds with the
-- post-transition offset. A whole skipped civil date must fail the round trip.
CREATE FUNCTION recurrence_private.resolve_boundary(local_date date, zone text)
RETURNS timestamptz LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
    resolved timestamptz;
BEGIN
    IF local_date IS NULL OR local_date NOT BETWEEN DATE '0001-01-01' AND DATE '9999-12-31'
       OR NOT recurrence_private.valid_timezone(zone) THEN
        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Invalid recurrence date or timezone';
    END IF;
    resolved := local_date::timestamp AT TIME ZONE zone;
    IF (resolved AT TIME ZONE zone)::date IS DISTINCT FROM local_date THEN
        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Recurrence civil date does not exist in its timezone';
    END IF;
    RETURN resolved;
END;
$$;

CREATE TABLE public.recurring_series (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    state text NOT NULL DEFAULT 'active' CHECK (state IN ('active', 'paused', 'ended')),
    mode text NOT NULL CHECK (mode IN ('fixed', 'after_completion')),
    template_title text NOT NULL CHECK (length(btrim(template_title)) > 0),
    template_description text,
    template_project_id uuid,
    current_rule_id uuid NOT NULL,
    generation_revision bigint NOT NULL DEFAULT 0 CHECK (generation_revision >= 0),
    last_generated_rule_id uuid,
    last_generated_index bigint CHECK (last_generated_index BETWEEN 0 AND 9007199254740991),
    reconciled_through timestamptz CHECK (isfinite(reconciled_through)),
    advancing_task_id uuid,
    next_work_at timestamptz CHECK (isfinite(next_work_at)),
    created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
    updated_at timestamptz NOT NULL DEFAULT statement_timestamp(),
    UNIQUE (id, user_id),
    UNIQUE (id, user_id, mode),
    FOREIGN KEY (template_project_id, user_id) REFERENCES public.projects(id, user_id)
        ON DELETE SET NULL (template_project_id),
    CHECK ((last_generated_rule_id IS NULL) = (last_generated_index IS NULL)),
    CHECK (mode = 'after_completion' OR advancing_task_id IS NULL)
);

CREATE TABLE public.recurring_rule_versions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL,
    series_id uuid NOT NULL,
    mode text NOT NULL CHECK (mode IN ('fixed', 'after_completion')),
    version_no integer NOT NULL CHECK (version_no > 0),
    definition_version smallint NOT NULL DEFAULT 1 CHECK (definition_version = 1),
    frequency text NOT NULL CHECK (frequency IN ('day', 'week', 'month', 'year')),
    interval integer NOT NULL CHECK (interval > 0),
    weekdays smallint[] CHECK (recurrence_private.valid_weekdays(weekdays)),
    anchor_date date NOT NULL CHECK (anchor_date BETWEEN DATE '0001-01-01' AND DATE '9999-12-31'),
    end_date date CHECK (end_date BETWEEN DATE '0001-01-01' AND DATE '9999-12-31'),
    date_field text NOT NULL CHECK (date_field IN ('planned_date', 'due_date')),
    timezone text NOT NULL,
    unfinished_policy text,
    calendar_policy text NOT NULL DEFAULT 'clamp' CHECK (calendar_policy = 'clamp'),
    generation_from timestamptz NOT NULL CHECK (isfinite(generation_from)),
    generation_until timestamptz CHECK (isfinite(generation_until)),
    created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
    UNIQUE (id, series_id, user_id),
    UNIQUE (series_id, version_no),
    FOREIGN KEY (series_id, user_id, mode) REFERENCES public.recurring_series(id, user_id, mode) ON DELETE CASCADE,
    CHECK (end_date IS NULL OR end_date >= anchor_date),
    CHECK (generation_until IS NULL OR generation_until >= generation_from),
    CHECK ((mode = 'fixed' AND unfinished_policy IS NOT NULL AND unfinished_policy IN ('replace', 'keep'))
        OR (mode = 'after_completion' AND unfinished_policy IS NULL)),
    CHECK (weekdays IS NULL OR (mode = 'fixed' AND frequency = 'week'))
);

ALTER TABLE public.recurring_series
    ADD CONSTRAINT recurring_series_current_rule_fk FOREIGN KEY (current_rule_id, id, user_id)
        REFERENCES public.recurring_rule_versions(id, series_id, user_id) DEFERRABLE INITIALLY DEFERRED,
    ADD CONSTRAINT recurring_series_cursor_rule_fk FOREIGN KEY (last_generated_rule_id, id, user_id)
        REFERENCES public.recurring_rule_versions(id, series_id, user_id) DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE public.tasks
    ADD COLUMN recurring_series_id uuid,
    ADD COLUMN recurrence_rule_id uuid,
    ADD COLUMN recurrence_index bigint,
    ADD COLUMN original_scheduled_date date,
    ADD COLUMN original_available_at timestamptz,
    ADD COLUMN original_expires_on date,
    ADD COLUMN original_expires_at timestamptz,
    ADD COLUMN recurrence_policy text,
    ADD COLUMN keep_outstanding_override boolean,
    ADD COLUMN recurrence_outcome text,
    ADD COLUMN outcome_effective_at timestamptz,
    ADD COLUMN outcome_recorded_at timestamptz,
    ADD COLUMN recurrence_revision bigint,
    ADD COLUMN recurrence_calendar_anchor_date date,
    ADD COLUMN generated_from_task_id uuid,
    ADD CONSTRAINT tasks_id_user_unique UNIQUE (id, user_id),
    ADD CONSTRAINT tasks_id_series_user_unique UNIQUE (id, recurring_series_id, user_id),
    ADD CONSTRAINT tasks_recurrence_rule_fk FOREIGN KEY (recurrence_rule_id, recurring_series_id, user_id)
        REFERENCES public.recurring_rule_versions(id, series_id, user_id),
    ADD CONSTRAINT tasks_recurrence_series_fk FOREIGN KEY (recurring_series_id, user_id)
        REFERENCES public.recurring_series(id, user_id) ON DELETE CASCADE,
    ADD CONSTRAINT tasks_recurrence_predecessor_fk FOREIGN KEY (generated_from_task_id, recurring_series_id, user_id)
        REFERENCES public.tasks(id, recurring_series_id, user_id),
    ADD CONSTRAINT tasks_recurrence_metadata CHECK (
        num_nonnulls(recurring_series_id, recurrence_rule_id, recurrence_index,
            original_scheduled_date, original_available_at, original_expires_on, original_expires_at,
            recurrence_policy, keep_outstanding_override, recurrence_outcome, outcome_effective_at,
            outcome_recorded_at, recurrence_revision, recurrence_calendar_anchor_date, generated_from_task_id) = 0
        OR (
            num_nonnulls(recurring_series_id, recurrence_rule_id, recurrence_index,
                original_scheduled_date, original_available_at, keep_outstanding_override,
                recurrence_outcome, recurrence_revision, recurrence_calendar_anchor_date) = 9
            AND recurrence_index BETWEEN 0 AND 9007199254740991 AND recurrence_revision > 0
            AND original_scheduled_date BETWEEN DATE '0001-01-01' AND DATE '9999-12-31'
            AND recurrence_calendar_anchor_date BETWEEN DATE '0001-01-01' AND original_scheduled_date
            AND (original_expires_on IS NULL OR original_expires_on > original_scheduled_date)
            AND (original_expires_on IS NULL) = (original_expires_at IS NULL)
            AND (original_expires_at IS NULL OR original_expires_at > original_available_at)
            AND (recurrence_policy IS NULL OR recurrence_policy IN ('replace', 'keep'))
            AND (recurrence_policy IS NOT DISTINCT FROM 'replace' OR original_expires_on IS NULL)
            AND (NOT keep_outstanding_override OR recurrence_policy IS NOT DISTINCT FROM 'replace')
            AND (generated_from_task_id IS NULL OR generated_from_task_id <> id)
            AND (
                (recurrence_outcome = 'pending' AND NOT is_done AND completed_at IS NULL
                    AND status IN ('todo', 'in_progress', 'waiting', 'deferred')
                    AND outcome_effective_at IS NULL AND outcome_recorded_at IS NULL)
                OR (recurrence_outcome = 'completed' AND is_done AND status = 'done' AND completed_at IS NOT NULL
                    AND outcome_effective_at IS NOT NULL AND outcome_effective_at = completed_at AND outcome_recorded_at IS NOT NULL)
                OR (recurrence_outcome IN ('missed', 'skipped') AND NOT is_done AND completed_at IS NULL
                    AND status = 'cancelled' AND outcome_effective_at IS NOT NULL AND outcome_recorded_at IS NOT NULL)
            )
            AND (recurrence_outcome <> 'missed' OR (recurrence_policy IS NOT DISTINCT FROM 'replace'
                AND NOT keep_outstanding_override AND original_expires_at IS NOT NULL
                AND outcome_effective_at = original_expires_at))
        )
    );

CREATE UNIQUE INDEX tasks_recurrence_slot_unique ON public.tasks(recurring_series_id, recurrence_rule_id, recurrence_index)
    WHERE recurring_series_id IS NOT NULL;
CREATE UNIQUE INDEX tasks_recurrence_successor_unique ON public.tasks(generated_from_task_id)
    WHERE generated_from_task_id IS NOT NULL;
ALTER TABLE public.recurring_series ADD CONSTRAINT recurring_series_head_fk
    FOREIGN KEY (advancing_task_id, id, user_id) REFERENCES public.tasks(id, recurring_series_id, user_id)
    DEFERRABLE INITIALLY DEFERRED;

CREATE INDEX recurring_series_owner_state ON public.recurring_series(user_id, state);
CREATE INDEX recurring_series_due_work ON public.recurring_series(next_work_at, id) WHERE state = 'active';
CREATE INDEX recurring_rule_versions_owner_series ON public.recurring_rule_versions(user_id, series_id);
CREATE INDEX tasks_recurrence_owner_history ON public.tasks(user_id, recurring_series_id, recurrence_outcome, original_scheduled_date)
    WHERE recurring_series_id IS NOT NULL;
CREATE INDEX tasks_recurrence_due_expiry ON public.tasks(original_expires_at, id)
    WHERE recurrence_outcome = 'pending' AND NOT keep_outstanding_override AND original_expires_at IS NOT NULL;

CREATE TABLE recurrence_private.action_receipts (
    user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    request_id uuid NOT NULL,
    operation text NOT NULL CHECK (operation IN ('convert', 'ensure', 'complete', 'skip', 'restore', 'reschedule', 'revise', 'pause', 'end', 'resume', 'reconcile')),
    series_id uuid NOT NULL,
    task_id uuid,
    request jsonb NOT NULL CHECK (jsonb_typeof(request) = 'object' AND octet_length(request::text) <= 16384),
    applied_revision bigint NOT NULL CHECK (applied_revision >= 0),
    affected_task_ids uuid[] NOT NULL CHECK (cardinality(affected_task_ids) <= 100),
    created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
    PRIMARY KEY (user_id, request_id),
    FOREIGN KEY (series_id, user_id) REFERENCES public.recurring_series(id, user_id) ON DELETE CASCADE,
    FOREIGN KEY (task_id, series_id, user_id)
        REFERENCES public.tasks(id, recurring_series_id, user_id) ON DELETE CASCADE
);
CREATE INDEX recurrence_receipts_created ON recurrence_private.action_receipts(created_at);

CREATE FUNCTION recurrence_private.guard_rule_history()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
    first_weekday_offset bigint;
BEGIN
    IF TG_OP = 'DELETE' THEN
        IF NOT EXISTS (SELECT FROM auth.users WHERE id = OLD.user_id) THEN RETURN OLD; END IF;
        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Recurrence rule history cannot be deleted';
    END IF;
    IF TG_OP = 'UPDATE' THEN
        IF (to_jsonb(NEW) - 'generation_until') IS DISTINCT FROM (to_jsonb(OLD) - 'generation_until')
           OR (NEW.generation_until IS DISTINCT FROM OLD.generation_until
               AND (OLD.generation_until IS NOT NULL OR NEW.generation_until IS NULL)) THEN
            RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Recurrence rule definition is immutable';
        END IF;
        RETURN NEW;
    END IF;
    IF NOT recurrence_private.valid_timezone(NEW.timezone) THEN
        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Invalid recurrence timezone';
    END IF;
    -- Validate the anchor's civil-date existence, even before any task is issued.
    PERFORM recurrence_private.resolve_boundary(NEW.anchor_date, NEW.timezone);
    IF NEW.mode = 'fixed' AND NEW.frequency = 'week' AND NEW.weekdays IS NOT NULL THEN
        SELECT min(CASE WHEN d >= extract(isodow FROM NEW.anchor_date)
            THEN d - extract(isodow FROM NEW.anchor_date)::integer
            ELSE NEW.interval::bigint * 7 + d - extract(isodow FROM NEW.anchor_date)::integer END)
        INTO first_weekday_offset FROM pg_catalog.unnest(NEW.weekdays) AS d;
        IF first_weekday_offset > least(coalesce(NEW.end_date, DATE '9999-12-31'), DATE '9999-12-31') - NEW.anchor_date THEN
            RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Recurrence schedule contains no supported date';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER guard_recurring_rule_history BEFORE INSERT OR UPDATE OR DELETE ON public.recurring_rule_versions
    FOR EACH ROW EXECUTE FUNCTION recurrence_private.guard_rule_history();

CREATE FUNCTION recurrence_private.guard_task_recurrence()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
    rule public.recurring_rule_versions%ROWTYPE;
    metadata_changed boolean;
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
        metadata_changed := ROW(NEW.recurring_series_id, NEW.recurrence_rule_id, NEW.recurrence_index,
            NEW.original_scheduled_date, NEW.original_available_at, NEW.original_expires_on, NEW.original_expires_at,
            NEW.recurrence_policy, NEW.keep_outstanding_override, NEW.recurrence_outcome, NEW.outcome_effective_at,
            NEW.outcome_recorded_at, NEW.recurrence_revision, NEW.recurrence_calendar_anchor_date, NEW.generated_from_task_id)
            IS DISTINCT FROM ROW(OLD.recurring_series_id, OLD.recurrence_rule_id, OLD.recurrence_index,
            OLD.original_scheduled_date, OLD.original_available_at, OLD.original_expires_on, OLD.original_expires_at,
            OLD.recurrence_policy, OLD.keep_outstanding_override, OLD.recurrence_outcome, OLD.outcome_effective_at,
            OLD.outcome_recorded_at, OLD.recurrence_revision, OLD.recurrence_calendar_anchor_date, OLD.generated_from_task_id);
        IF current_user <> 'postgres' AND (metadata_changed OR (OLD.recurring_series_id IS NOT NULL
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
        IF current_user <> 'postgres' THEN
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
CREATE TRIGGER guard_task_recurrence BEFORE INSERT OR UPDATE OR DELETE ON public.tasks
    FOR EACH ROW EXECUTE FUNCTION recurrence_private.guard_task_recurrence();

ALTER TABLE public.recurring_series ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.recurring_rule_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE recurrence_private.action_receipts ENABLE ROW LEVEL SECURITY;
CREATE POLICY recurring_series_owner_read ON public.recurring_series FOR SELECT TO authenticated USING (user_id = (SELECT auth.uid()));
CREATE POLICY recurring_rules_owner_read ON public.recurring_rule_versions FOR SELECT TO authenticated USING (user_id = (SELECT auth.uid()));
REVOKE ALL ON public.recurring_series, public.recurring_rule_versions FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.recurring_series, public.recurring_rule_versions TO authenticated;
REVOKE ALL ON recurrence_private.action_receipts FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA recurrence_private FROM PUBLIC, anon, authenticated, service_role;

-- No new execution role or callable RPC: future lifecycle work must explicitly
-- grant narrowly reviewed rights and replace the postgres-only write boundary.
COMMIT;
