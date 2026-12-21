-- Owner-authorized customization of the existing task-priority catalog.
-- New ordinary task assignment remains controlled by this database preference.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

DO $$
BEGIN
    IF current_user <> 'postgres' THEN
        RAISE EXCEPTION 'Task priority customization migration requires the postgres migration principal';
    END IF;
END;
$$;

CREATE TABLE public.task_priority_preferences (
    user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
    auto_assign_default_priority boolean NOT NULL DEFAULT true,
    revision bigint NOT NULL DEFAULT 1 CHECK (revision > 0),
    updated_at timestamptz NOT NULL DEFAULT statement_timestamp() CHECK (isfinite(updated_at))
);
ALTER TABLE public.task_priority_preferences ENABLE ROW LEVEL SECURITY;
CREATE POLICY task_priority_preferences_owner_read
    ON public.task_priority_preferences
    FOR SELECT TO authenticated
    USING (user_id = (SELECT auth.uid()));
REVOKE ALL ON public.task_priority_preferences FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.task_priority_preferences TO authenticated;

INSERT INTO public.task_priority_preferences(user_id)
SELECT id FROM auth.users
ON CONFLICT (user_id) DO NOTHING;

CREATE FUNCTION task_priority_private.seed_priority_preferences()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET row_security = off
AS $$
BEGIN
    INSERT INTO public.task_priority_preferences(user_id)
    VALUES (NEW.id)
    ON CONFLICT (user_id) DO NOTHING;
    RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION task_priority_private.seed_priority_preferences() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER seed_task_priority_preferences_after_auth_user_insert
    AFTER INSERT ON auth.users
    FOR EACH ROW EXECUTE FUNCTION task_priority_private.seed_priority_preferences();

CREATE FUNCTION task_priority_private.priority_color_contrast_aa(p_text text, p_background text)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE STRICT SET search_path = ''
AS $$
DECLARE
    v_text_bytes bytea;
    v_background_bytes bytea;
    v_text_luminance double precision := 0;
    v_background_luminance double precision := 0;
    v_channel double precision;
    v_index integer;
    v_highest double precision;
    v_lowest double precision;
BEGIN
    IF p_text !~ '^#[0-9A-Fa-f]{6}$' OR p_background !~ '^#[0-9A-Fa-f]{6}$' THEN
        RETURN false;
    END IF;
    v_text_bytes := decode(substr(p_text, 2), 'hex');
    v_background_bytes := decode(substr(p_background, 2), 'hex');
    FOR v_index IN 0..2 LOOP
        v_channel := get_byte(v_text_bytes, v_index)::double precision / 255;
        v_text_luminance := v_text_luminance +
            (CASE WHEN v_channel <= 0.04045 THEN v_channel / 12.92
                  ELSE power((v_channel + 0.055) / 1.055, 2.4) END) *
            CASE v_index WHEN 0 THEN 0.2126 WHEN 1 THEN 0.7152 ELSE 0.0722 END;
        v_channel := get_byte(v_background_bytes, v_index)::double precision / 255;
        v_background_luminance := v_background_luminance +
            (CASE WHEN v_channel <= 0.04045 THEN v_channel / 12.92
                  ELSE power((v_channel + 0.055) / 1.055, 2.4) END) *
            CASE v_index WHEN 0 THEN 0.2126 WHEN 1 THEN 0.7152 ELSE 0.0722 END;
    END LOOP;
    v_highest := greatest(v_text_luminance, v_background_luminance);
    v_lowest := least(v_text_luminance, v_background_luminance);
    RETURN (v_highest + 0.05) / (v_lowest + 0.05) >= 4.5;
END;
$$;
REVOKE ALL ON FUNCTION task_priority_private.priority_color_contrast_aa(text, text)
    FROM PUBLIC, anon, authenticated, service_role;

ALTER TABLE public.task_priorities
    ADD CONSTRAINT task_priorities_wcag_aa_contrast_check
        CHECK (task_priority_private.priority_color_contrast_aa(text_color, background_color)),
    ADD CONSTRAINT task_priorities_curated_icon_check
        CHECK (icon_identifier IS NULL OR icon_identifier IN ('bookmark', 'bolt', 'flag', 'heart', 'star'));

-- The settings RPC can atomically swap existing names and sort positions.
ALTER TABLE public.task_priorities
    DROP CONSTRAINT task_priorities_user_id_name_key,
    DROP CONSTRAINT task_priorities_user_id_sort_order_key,
    ADD CONSTRAINT task_priorities_user_id_name_key
        UNIQUE (user_id, name) DEFERRABLE INITIALLY IMMEDIATE,
    ADD CONSTRAINT task_priorities_user_id_sort_order_key
        UNIQUE (user_id, sort_order) DEFERRABLE INITIALLY IMMEDIATE;

-- The historical auth trigger uses ON CONFLICT against the catalog name
-- constraint. PostgreSQL cannot use a deferrable constraint as an arbiter, so
-- replace only the future-user trigger body. Existing catalogs are untouched.
CREATE OR REPLACE FUNCTION task_priority_private.seed_user_priorities()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET row_security = off
AS $$
BEGIN
    INSERT INTO public.task_priorities(user_id, name, sort_order, text_color, background_color, icon_identifier, is_default)
    SELECT NEW.id, definitions.name, definitions.sort_order, definitions.text_color,
           definitions.background_color, definitions.icon_identifier, definitions.is_default
    FROM (VALUES
        ('High'::text, 10, '#FFFFFF'::text, '#AD3029'::text, 'flag'::text, false),
        ('Normal'::text, 20, '#FFFFFF'::text, '#176C84'::text, NULL::text, true),
        ('Low'::text, 30, '#52666B'::text, '#EAF2F1'::text, NULL::text, false)
    ) AS definitions(name, sort_order, text_color, background_color, icon_identifier, is_default)
    WHERE NOT EXISTS (
        SELECT 1 FROM public.task_priorities AS existing
        WHERE existing.user_id = NEW.id AND existing.name = definitions.name
    );
    RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION task_priority_private.seed_user_priorities() FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.read_task_priority_settings()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET row_security = off
AS $$
DECLARE
    v_owner uuid := auth.uid();
    v_result jsonb;
BEGIN
    IF v_owner IS NULL THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'An authenticated owner is required';
    END IF;

    SELECT jsonb_build_object(
        'user_id', preferences.user_id,
        'auto_assign_default_priority', preferences.auto_assign_default_priority,
        'revision', preferences.revision,
        'priorities', coalesce((
            SELECT jsonb_agg(to_jsonb(priority) ORDER BY priority.sort_order, priority.id)
            FROM public.task_priorities AS priority
            WHERE priority.user_id = v_owner
        ), '[]'::jsonb)
    )
    INTO v_result
    FROM public.task_priority_preferences AS preferences
    WHERE preferences.user_id = v_owner;

    IF v_result IS NULL THEN
        RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Priority settings are not provisioned';
    END IF;
    RETURN v_result;
END;
$$;
REVOKE ALL ON FUNCTION public.read_task_priority_settings() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_task_priority_settings() TO authenticated;

CREATE OR REPLACE FUNCTION task_priority_private.apply_task_priority_defaults()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET row_security = off
AS $$
DECLARE
    v_auto_assign boolean;
BEGIN
    NEW.priority_overridden := false;
    IF NEW.recurring_series_id IS NOT NULL THEN
        SELECT series.template_priority_id INTO NEW.priority_id
        FROM public.recurring_series AS series
        WHERE series.id = NEW.recurring_series_id AND series.user_id = NEW.user_id;
    ELSE
        SELECT preferences.auto_assign_default_priority INTO v_auto_assign
        FROM public.task_priority_preferences AS preferences
        WHERE preferences.user_id = NEW.user_id;
        -- A missing preference row retains the original default-on behavior.
        v_auto_assign := coalesce(v_auto_assign, true);
        NEW.priority_id := NULL;
        IF v_auto_assign THEN
            SELECT priority.id INTO NEW.priority_id
            FROM public.task_priorities AS priority
            WHERE priority.user_id = NEW.user_id
              AND priority.is_default
              AND priority.archived_at IS NULL;
        END IF;
    END IF;
    RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION task_priority_private.apply_task_priority_defaults() FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.save_task_priority_settings(
    p_priorities jsonb,
    p_auto_assign_default_priority boolean,
    p_expected_revision bigint
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET row_security = off
AS $$
DECLARE
    v_owner uuid := auth.uid();
    v_preference public.task_priority_preferences%ROWTYPE;
    v_item jsonb;
    v_id uuid;
    v_name text;
    v_sort_order integer;
    v_sort_order_numeric numeric;
    v_text_color text;
    v_background_color text;
    v_icon_identifier text;
    v_is_default boolean;
    v_item_count integer;
    v_definition_count integer;
    v_default_count integer := 0;
    v_unique_id_count integer;
    v_result jsonb;
BEGIN
    IF v_owner IS NULL THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'An authenticated owner is required';
    END IF;
    IF p_auto_assign_default_priority IS NULL OR p_expected_revision IS NULL OR p_priorities IS NULL OR
       jsonb_typeof(p_priorities) <> 'array' THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'The priority settings payload is invalid';
    END IF;
    IF jsonb_array_length(p_priorities) < 1 THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'At least one active priority is required';
    END IF;

    SELECT preferences.* INTO v_preference
    FROM public.task_priority_preferences AS preferences
    WHERE preferences.user_id = v_owner
    FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Priority preferences are not provisioned';
    END IF;
    IF v_preference.revision <> p_expected_revision THEN
        RAISE EXCEPTION USING ERRCODE = '40001', MESSAGE = 'Priority settings changed in another session; reload and try again';
    END IF;

    SELECT count(*) INTO v_definition_count
    FROM public.task_priorities AS priority
    WHERE priority.user_id = v_owner AND priority.archived_at IS NULL;
    v_item_count := jsonb_array_length(p_priorities);
    IF v_item_count <> v_definition_count THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Every existing active priority must be included exactly once';
    END IF;

    SET CONSTRAINTS public.task_priorities_user_id_name_key, public.task_priorities_user_id_sort_order_key DEFERRED;
    FOR v_item IN SELECT value FROM jsonb_array_elements(p_priorities) LOOP
        IF jsonb_typeof(v_item) <> 'object' OR
           (SELECT count(*) FROM jsonb_object_keys(v_item)) <> 7 OR
           NOT (v_item ?& ARRAY['id', 'name', 'sort_order', 'text_color', 'background_color', 'icon_identifier', 'is_default']) THEN
            RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'A priority definition has an invalid shape';
        END IF;
        IF jsonb_typeof(v_item->'id') <> 'string' OR
           jsonb_typeof(v_item->'name') <> 'string' OR
           jsonb_typeof(v_item->'sort_order') <> 'number' OR
           jsonb_typeof(v_item->'text_color') <> 'string' OR
           jsonb_typeof(v_item->'background_color') <> 'string' OR
           jsonb_typeof(v_item->'is_default') <> 'boolean' OR
           (jsonb_typeof(v_item->'icon_identifier') NOT IN ('null', 'string')) THEN
            RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'A priority definition contains a value of the wrong type';
        END IF;
        BEGIN
            v_id := (v_item->>'id')::uuid;
            v_sort_order_numeric := (v_item->>'sort_order')::numeric;
            IF v_sort_order_numeric <> trunc(v_sort_order_numeric) THEN
                RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Priority order must be an integer';
            END IF;
            v_sort_order := v_sort_order_numeric::integer;
        EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range THEN
            RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'A priority identity or order is invalid';
        END;
        v_name := btrim(v_item->>'name');
        v_text_color := v_item->>'text_color';
        v_background_color := v_item->>'background_color';
        v_icon_identifier := CASE WHEN jsonb_typeof(v_item->'icon_identifier') = 'null'
                                  THEN NULL ELSE v_item->>'icon_identifier' END;
        IF jsonb_typeof(v_item->'is_default') <> 'boolean' THEN
            RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'A priority default flag is invalid';
        END IF;
        v_is_default := (v_item->>'is_default')::boolean;
        IF v_name IS NULL OR length(v_name) NOT BETWEEN 1 AND 50 OR
           v_sort_order NOT BETWEEN 0 AND 1000000 OR
           v_text_color IS NULL OR v_text_color !~ '^#[0-9A-Fa-f]{6}$' OR
           v_background_color IS NULL OR v_background_color !~ '^#[0-9A-Fa-f]{6}$' OR
           (v_icon_identifier IS NOT NULL AND
                v_icon_identifier NOT IN ('bookmark', 'bolt', 'flag', 'heart', 'star')) OR
           NOT task_priority_private.priority_color_contrast_aa(v_text_color, v_background_color) THEN
            RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'A priority contains invalid values or insufficient WCAG AA contrast';
        END IF;
        IF NOT EXISTS (
            SELECT 1 FROM public.task_priorities AS priority
            WHERE priority.id = v_id AND priority.user_id = v_owner AND priority.archived_at IS NULL
        ) THEN
            RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Priority definitions can only be customized by their owner';
        END IF;
        IF v_is_default THEN v_default_count := v_default_count + 1; END IF;
    END LOOP;
    IF v_default_count <> 1 THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Exactly one active default priority is required';
    END IF;

    SELECT count(DISTINCT (item->>'id')::uuid) INTO v_unique_id_count
    FROM jsonb_array_elements(p_priorities) AS items(item);
    IF v_unique_id_count <> v_definition_count OR EXISTS (
        SELECT 1
        FROM public.task_priorities AS priority
        WHERE priority.user_id = v_owner AND priority.archived_at IS NULL
          AND NOT EXISTS (
              SELECT 1 FROM jsonb_array_elements(p_priorities) AS items(item)
              WHERE (item->>'id')::uuid = priority.id
          )
    ) THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Priority definitions must include every owner priority exactly once';
    END IF;

    IF EXISTS (
        SELECT lower(btrim(item->>'name'))
        FROM jsonb_array_elements(p_priorities) AS items(item)
        GROUP BY lower(btrim(item->>'name')) HAVING count(*) > 1
    ) OR EXISTS (
        SELECT (item->>'sort_order')::integer
        FROM jsonb_array_elements(p_priorities) AS items(item)
        GROUP BY (item->>'sort_order')::integer HAVING count(*) > 1
    ) THEN
        RAISE EXCEPTION USING ERRCODE = '23505', MESSAGE = 'Priority names and order positions must be unique';
    END IF;

    UPDATE public.task_priorities AS priority
       SET is_default = false
     WHERE priority.user_id = v_owner AND priority.archived_at IS NULL AND priority.is_default;

    UPDATE public.task_priorities AS priority
       SET name = btrim(item->>'name'),
           sort_order = (item->>'sort_order')::integer,
           text_color = item->>'text_color',
           background_color = item->>'background_color',
           icon_identifier = CASE WHEN jsonb_typeof(item->'icon_identifier') = 'null'
                                  THEN NULL ELSE item->>'icon_identifier' END,
           is_default = (item->>'is_default')::boolean
      FROM jsonb_array_elements(p_priorities) AS items(item)
     WHERE priority.id = (item->>'id')::uuid AND priority.user_id = v_owner
       AND priority.archived_at IS NULL;

    UPDATE public.task_priority_preferences
       SET auto_assign_default_priority = p_auto_assign_default_priority,
           revision = revision + 1,
           updated_at = statement_timestamp()
     WHERE user_id = v_owner AND revision = p_expected_revision
     RETURNING * INTO v_preference;
    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = '40001', MESSAGE = 'Priority settings changed in another session; reload and try again';
    END IF;

    SELECT jsonb_build_object(
        'priorities', coalesce((
            SELECT jsonb_agg(to_jsonb(priority) ORDER BY priority.sort_order, priority.id)
            FROM public.task_priorities AS priority
            WHERE priority.user_id = v_owner
        ), '[]'::jsonb),
        'auto_assign_default_priority', v_preference.auto_assign_default_priority,
        'revision', v_preference.revision
    ) INTO v_result;
    RETURN v_result;
END;
$$;
REVOKE ALL ON FUNCTION public.save_task_priority_settings(jsonb, boolean, bigint)
    FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.save_task_priority_settings(jsonb, boolean, bigint) TO authenticated;

COMMENT ON TABLE public.task_priority_preferences IS
    'Owner-scoped priority behavior. Automatic default assignment is enabled for new ordinary tasks unless the owner disables it.';
COMMENT ON FUNCTION public.save_task_priority_settings(jsonb, boolean, bigint) IS
    'Atomically customizes the owner’s existing priority definitions and default-assignment preference with optimistic revision checking.';
COMMENT ON FUNCTION public.read_task_priority_settings() IS
    'Reads one owner’s priority catalog, automatic-assignment preference, and revision as one coherent database snapshot.';

NOTIFY pgrst, 'reload schema';
COMMIT;
