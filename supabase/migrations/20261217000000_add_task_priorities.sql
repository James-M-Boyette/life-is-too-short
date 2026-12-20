-- Owner-scoped task priorities and recurrence-template inheritance.
-- Existing tasks and series remain unassigned; only new ordinary tasks default to Normal.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

DO $$
BEGIN
    IF current_user <> 'postgres' THEN
        RAISE EXCEPTION 'Task priority migration requires the postgres migration principal';
    END IF;
END;
$$;

CREATE SCHEMA task_priority_private AUTHORIZATION postgres;
REVOKE ALL ON SCHEMA task_priority_private FROM PUBLIC, anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA task_priority_private
    REVOKE ALL ON TABLES FROM PUBLIC, anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA task_priority_private
    REVOKE ALL ON FUNCTIONS FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE public.task_priorities (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 50),
    sort_order integer NOT NULL CHECK (sort_order BETWEEN 0 AND 1000000),
    text_color text NOT NULL CHECK (text_color ~ '^#[0-9A-Fa-f]{6}$'),
    background_color text NOT NULL CHECK (background_color ~ '^#[0-9A-Fa-f]{6}$'),
    icon_identifier text CHECK (icon_identifier IS NULL OR icon_identifier ~ '^[a-z][a-z0-9-]{0,31}$'),
    is_default boolean NOT NULL DEFAULT false,
    archived_at timestamptz CHECK (isfinite(archived_at)),
    created_at timestamptz NOT NULL DEFAULT statement_timestamp() CHECK (isfinite(created_at)),
    updated_at timestamptz NOT NULL DEFAULT statement_timestamp() CHECK (isfinite(updated_at)),
    UNIQUE (id, user_id),
    UNIQUE (user_id, name),
    UNIQUE (user_id, sort_order)
);
CREATE UNIQUE INDEX task_priorities_one_active_default_per_owner
    ON public.task_priorities(user_id)
    WHERE is_default AND archived_at IS NULL;

ALTER TABLE public.tasks
    ADD COLUMN priority_id uuid,
    ADD COLUMN priority_overridden boolean NOT NULL DEFAULT false,
    ADD CONSTRAINT tasks_priority_owner_fk
        FOREIGN KEY (priority_id, user_id)
        REFERENCES public.task_priorities(id, user_id)
        ON DELETE RESTRICT,
    ADD CONSTRAINT tasks_priority_override_linked_check
        CHECK (priority_overridden = false OR recurring_series_id IS NOT NULL);

ALTER TABLE public.recurring_series
    ADD COLUMN template_priority_id uuid,
    ADD CONSTRAINT recurring_series_template_priority_owner_fk
        FOREIGN KEY (template_priority_id, user_id)
        REFERENCES public.task_priorities(id, user_id)
        ON DELETE RESTRICT;

ALTER TABLE public.task_priorities ENABLE ROW LEVEL SECURITY;
CREATE POLICY task_priorities_owner_read
    ON public.task_priorities
    FOR SELECT TO authenticated
    USING (user_id = (SELECT auth.uid()));
REVOKE ALL ON public.task_priorities FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.task_priorities TO authenticated;

-- The fixed seed is intentionally immutable through the client API. Upserts by
-- (owner,name) make both this backfill and the auth trigger safe to repeat.
CREATE FUNCTION task_priority_private.seed_user_priorities()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET row_security = off
AS $$
BEGIN
    INSERT INTO public.task_priorities(user_id, name, sort_order, text_color, background_color, icon_identifier, is_default)
    VALUES
        (NEW.id, 'High', 10, '#FFFFFF', '#AD3029', 'flag', false),
        (NEW.id, 'Normal', 20, '#FFFFFF', '#176C84', NULL, true),
        (NEW.id, 'Low', 30, '#52666B', '#EAF2F1', NULL, false)
    ON CONFLICT (user_id, name) DO NOTHING;
    RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION task_priority_private.seed_user_priorities() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER seed_task_priorities_after_auth_user_insert
    AFTER INSERT ON auth.users
    FOR EACH ROW EXECUTE FUNCTION task_priority_private.seed_user_priorities();

INSERT INTO public.task_priorities(user_id, name, sort_order, text_color, background_color, icon_identifier, is_default)
SELECT users.id, definitions.name, definitions.sort_order, definitions.text_color,
       definitions.background_color, definitions.icon_identifier, definitions.is_default
FROM auth.users AS users
CROSS JOIN (VALUES
    ('High'::text, 10, '#FFFFFF'::text, '#AD3029'::text, 'flag'::text, false),
    ('Normal'::text, 20, '#FFFFFF'::text, '#176C84'::text, NULL::text, true),
    ('Low'::text, 30, '#52666B'::text, '#EAF2F1'::text, NULL::text, false)
) AS definitions(name, sort_order, text_color, background_color, icon_identifier, is_default)
ON CONFLICT (user_id, name) DO NOTHING;

CREATE FUNCTION task_priority_private.apply_task_priority_defaults()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET row_security = off
AS $$
BEGIN
    NEW.priority_overridden := false;
    IF NEW.recurring_series_id IS NOT NULL THEN
        SELECT series.template_priority_id INTO NEW.priority_id
        FROM public.recurring_series AS series
        WHERE series.id = NEW.recurring_series_id AND series.user_id = NEW.user_id;
    ELSIF NEW.priority_id IS NULL THEN
        SELECT priority.id INTO NEW.priority_id
        FROM public.task_priorities AS priority
        WHERE priority.user_id = NEW.user_id
          AND priority.is_default
          AND priority.archived_at IS NULL;
    END IF;
    RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION task_priority_private.apply_task_priority_defaults() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER apply_task_priority_defaults_before_task_insert
    BEFORE INSERT ON public.tasks
    FOR EACH ROW EXECUTE FUNCTION task_priority_private.apply_task_priority_defaults();

CREATE FUNCTION task_priority_private.record_task_priority_override()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
BEGIN
    IF NEW.priority_id IS DISTINCT FROM OLD.priority_id THEN
        NEW.priority_overridden := NEW.recurring_series_id IS NOT NULL;
    ELSE
        NEW.priority_overridden := OLD.priority_overridden;
    END IF;
    RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION task_priority_private.record_task_priority_override() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER record_task_priority_override_before_task_update
    BEFORE UPDATE OF priority_id, priority_overridden ON public.tasks
    FOR EACH ROW EXECUTE FUNCTION task_priority_private.record_task_priority_override();

CREATE FUNCTION task_priority_private.capture_converted_series_priority()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET row_security = off
AS $$
BEGIN
    UPDATE public.recurring_series
       SET template_priority_id = NEW.priority_id
     WHERE id = NEW.recurring_series_id AND user_id = NEW.user_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = '23503', MESSAGE = 'Converted occurrence has no owned series';
    END IF;
    RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION task_priority_private.capture_converted_series_priority() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER capture_converted_series_priority_after_task_update
    AFTER UPDATE OF recurring_series_id ON public.tasks
    FOR EACH ROW
    WHEN (OLD.recurring_series_id IS NULL AND NEW.recurring_series_id IS NOT NULL)
    EXECUTE FUNCTION task_priority_private.capture_converted_series_priority();

CREATE FUNCTION task_priority_private.set_priority_updated_at()
RETURNS trigger LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
    NEW.updated_at := statement_timestamp();
    RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION task_priority_private.set_priority_updated_at() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER set_task_priority_updated_at_before_update
    BEFORE UPDATE ON public.task_priorities
    FOR EACH ROW EXECUTE FUNCTION task_priority_private.set_priority_updated_at();

COMMENT ON TABLE public.task_priorities IS
    'Owner-scoped priority definitions. Initial High, Normal and Low rows are server-provisioned; client customization is not enabled.';
COMMENT ON COLUMN public.tasks.priority_overridden IS
    'True only when a recurring occurrence has an occurrence-specific priority assignment; never changes its series template.';
COMMENT ON COLUMN public.recurring_series.template_priority_id IS
    'Priority inherited by newly generated recurring occurrences; null means No priority.';

NOTIFY pgrst, 'reload schema';

COMMIT;
