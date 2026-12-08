-- Coherent, owner-authorized recurrence working-set read. The RPC is created
-- closed; client execution remains a separately reviewed activation gate.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

CREATE INDEX tasks_owner_id_read ON public.tasks(user_id, id);
CREATE INDEX tasks_recurring_archive_owner_date_read
    ON public.tasks(user_id, original_scheduled_date, id)
    WHERE recurrence_outcome IN ('missed', 'skipped');
CREATE INDEX recurring_series_owner_id_read ON public.recurring_series(user_id, id);
CREATE INDEX recurring_series_active_fixed_owner_read
    ON public.recurring_series(user_id, id)
    WHERE state = 'active' AND mode = 'fixed';
CREATE INDEX recurring_rules_generation_window_read
    ON public.recurring_rule_versions(user_id, series_id, generation_until, generation_from);

CREATE FUNCTION public.read_recurring_task_working_set(
    p_projection_from date,
    p_projection_through date,
    p_management_after uuid DEFAULT NULL,
    p_management_limit integer DEFAULT 50
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
SET row_security = on
SET statement_timeout = '25s'
AS $function$
DECLARE
    owner_id uuid := auth.uid();
    response jsonb;
BEGIN
    IF owner_id IS NULL THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Authenticated owner identity is required';
    END IF;

    IF p_projection_from IS NULL OR p_projection_through IS NULL
       OR NOT pg_catalog.isfinite(p_projection_from)
       OR NOT pg_catalog.isfinite(p_projection_through)
       OR p_projection_from < DATE '0001-01-01'
       OR p_projection_through > DATE '9999-12-31'
       OR p_projection_from > p_projection_through
       OR p_projection_through - p_projection_from + 1 > 90 THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Projection horizon must be an ordered inclusive range of at most 90 days';
    END IF;

    IF p_management_limit IS NULL OR p_management_limit NOT BETWEEN 1 AND 100 THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Management page size must be between 1 and 100';
    END IF;

    WITH eligible_tasks AS (
        SELECT task_row.*
        FROM public.tasks AS task_row
        WHERE task_row.user_id = owner_id
          AND (task_row.recurrence_outcome IS NULL
               OR task_row.recurrence_outcome NOT IN ('missed', 'skipped'))
    ), archived_slots AS (
        SELECT task_row.id AS task_id,
               task_row.user_id,
               task_row.recurring_series_id,
               task_row.recurrence_rule_id,
               task_row.recurrence_index,
               task_row.recurrence_outcome,
               task_row.recurrence_advanced_at,
               task_row.original_scheduled_date
        FROM public.tasks AS task_row
        WHERE task_row.user_id = owner_id
          AND task_row.recurrence_outcome IN ('missed', 'skipped')
          AND task_row.original_scheduled_date BETWEEN p_projection_from AND p_projection_through
    ), projection_window_rules AS (
        SELECT rule_row.*
        FROM public.recurring_series AS series_row
        JOIN public.recurring_rule_versions AS rule_row
          ON rule_row.series_id = series_row.id
         AND rule_row.user_id = series_row.user_id
        WHERE series_row.user_id = owner_id
          AND series_row.state = 'active'
          AND series_row.mode = 'fixed'
          AND rule_row.mode = 'fixed'
          AND rule_row.generation_from <=
              ((p_projection_through + 2)::timestamp AT TIME ZONE 'UTC')
          AND (rule_row.generation_until IS NULL OR rule_row.generation_until >=
              ((p_projection_from - 1)::timestamp AT TIME ZONE 'UTC'))
          AND rule_row.anchor_date <= p_projection_through
          AND (rule_row.end_date IS NULL OR rule_row.end_date >= p_projection_from)
    ), relevant_series_ids AS (
        SELECT eligible.recurring_series_id AS id
        FROM eligible_tasks AS eligible
        WHERE eligible.recurring_series_id IS NOT NULL
        UNION
        SELECT archived.recurring_series_id
        FROM archived_slots AS archived
        UNION
        SELECT window_rule.series_id
        FROM projection_window_rules AS window_rule
    ), relevant_series AS (
        SELECT series_row.*
        FROM public.recurring_series AS series_row
        JOIN relevant_series_ids AS relevant ON relevant.id = series_row.id
        WHERE series_row.user_id = owner_id
    ), management_candidates AS (
        SELECT series_row.*,
               pg_catalog.row_number() OVER (ORDER BY series_row.id) AS row_no
        FROM public.recurring_series AS series_row
        WHERE series_row.user_id = owner_id
          AND (p_management_after IS NULL OR series_row.id > p_management_after)
        ORDER BY series_row.id
        LIMIT p_management_limit + 1
    ), management_page AS (
        SELECT candidate.*
        FROM management_candidates AS candidate
        WHERE candidate.row_no <= p_management_limit
    ), relevant_rule_ids AS (
        SELECT eligible.recurrence_rule_id AS id
        FROM eligible_tasks AS eligible
        WHERE eligible.recurrence_rule_id IS NOT NULL
        UNION
        SELECT archived.recurrence_rule_id
        FROM archived_slots AS archived
        UNION
        SELECT relevant.current_rule_id
        FROM relevant_series AS relevant
        UNION
        SELECT window_rule.id
        FROM projection_window_rules AS window_rule
        UNION
        SELECT management.current_rule_id
        FROM management_page AS management
    ), relevant_rules AS (
        SELECT rule_row.*
        FROM public.recurring_rule_versions AS rule_row
        JOIN relevant_rule_ids AS relevant ON relevant.id = rule_row.id
        WHERE rule_row.user_id = owner_id
    ), materialized_slots AS (
        SELECT eligible.id AS task_id,
               eligible.user_id,
               eligible.recurring_series_id,
               eligible.recurrence_rule_id,
               eligible.recurrence_index,
               eligible.recurrence_outcome,
               eligible.recurrence_advanced_at,
               eligible.original_scheduled_date
        FROM eligible_tasks AS eligible
        WHERE eligible.recurring_series_id IS NOT NULL
        UNION ALL
        SELECT archived.task_id,
               archived.user_id,
               archived.recurring_series_id,
               archived.recurrence_rule_id,
               archived.recurrence_index,
               archived.recurrence_outcome,
               archived.recurrence_advanced_at,
               archived.original_scheduled_date
        FROM archived_slots AS archived
    )
    SELECT pg_catalog.jsonb_build_object(
        'contract_version', 1,
        'owner_id', owner_id,
        'complete', true,
        'tasks', coalesce(
            (SELECT pg_catalog.jsonb_agg(pg_catalog.to_jsonb(task_row) ORDER BY task_row.id)
             FROM eligible_tasks AS task_row),
            '[]'::jsonb
        ),
        'task_count', (SELECT pg_catalog.count(*) FROM eligible_tasks),
        'series', coalesce(
            (SELECT pg_catalog.jsonb_agg(pg_catalog.to_jsonb(series_row) ORDER BY series_row.id)
             FROM relevant_series AS series_row),
            '[]'::jsonb
        ),
        'series_count', (SELECT pg_catalog.count(*) FROM relevant_series),
        'rule_versions', coalesce(
            (SELECT pg_catalog.jsonb_agg(pg_catalog.to_jsonb(rule_row) ORDER BY rule_row.series_id, rule_row.version_no)
             FROM relevant_rules AS rule_row),
            '[]'::jsonb
        ),
        'rule_version_count', (SELECT pg_catalog.count(*) FROM relevant_rules),
        'materialized_slots', coalesce(
            (SELECT pg_catalog.jsonb_agg(
                pg_catalog.jsonb_build_object(
                    'task_id', slot.task_id,
                    'series_id', slot.recurring_series_id,
                    'rule_id', slot.recurrence_rule_id,
                    'recurrence_index', slot.recurrence_index,
                    'outcome', slot.recurrence_outcome,
                    'recurrence_advanced_at', slot.recurrence_advanced_at,
                    'original_scheduled_date', slot.original_scheduled_date
                ) ORDER BY slot.recurring_series_id, slot.recurrence_rule_id, slot.recurrence_index
            ) FROM materialized_slots AS slot),
            '[]'::jsonb
        ),
        'materialized_slot_count', (SELECT pg_catalog.count(*) FROM materialized_slots),
        'projection_horizon', pg_catalog.jsonb_build_object(
            'from_date', p_projection_from,
            'through_date', p_projection_through,
            'inclusive', true
        ),
        'management_page', pg_catalog.jsonb_build_object(
            'series', coalesce(
                (SELECT pg_catalog.jsonb_agg((pg_catalog.to_jsonb(page_row) - 'row_no') ORDER BY page_row.id)
                 FROM management_page AS page_row),
                '[]'::jsonb
            ),
            'current_rule_versions', coalesce(
                (SELECT pg_catalog.jsonb_agg(pg_catalog.to_jsonb(rule_row) ORDER BY rule_row.series_id)
                 FROM relevant_rules AS rule_row
                 WHERE rule_row.id IN (SELECT page_row.current_rule_id FROM management_page AS page_row)),
                '[]'::jsonb
            ),
            'page_size', p_management_limit,
            'has_more', (SELECT pg_catalog.count(*) > p_management_limit FROM management_candidates),
            'next_cursor', CASE
                WHEN (SELECT pg_catalog.count(*) > p_management_limit FROM management_candidates)
                THEN (SELECT page_row.id FROM management_page AS page_row ORDER BY page_row.id DESC LIMIT 1)
                ELSE NULL
            END
        ),
        'resource_limits', pg_catalog.jsonb_build_object(
            'max_projection_horizon_days', 90,
            'management_page_size_max', 100,
            'max_response_bytes', 33554432,
            'statement_timeout_ms', 25000,
            'working_set_task_limit', NULL
        )
    ) INTO response;

    IF pg_catalog.octet_length(response::text) > 33554432 THEN
        RAISE EXCEPTION USING ERRCODE = '54000', MESSAGE = 'Complete recurrence working-set response exceeds 32 MiB; no partial result returned';
    END IF;

    RETURN response;
END;
$function$;

COMMENT ON FUNCTION public.read_recurring_task_working_set(date, date, uuid, integer) IS
    'Returns one complete owner-scoped recurrence working-set snapshot; 90-day horizon, 32 MiB response, 25-second execution budget. Created without client EXECUTE grants.';

REVOKE ALL ON FUNCTION public.read_recurring_task_working_set(date, date, uuid, integer)
    FROM PUBLIC, anon, authenticated, service_role;

COMMIT;
