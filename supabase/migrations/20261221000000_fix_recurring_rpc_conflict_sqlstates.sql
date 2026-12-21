BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_catalog.pg_roles
        WHERE rolname = current_user AND rolsuper
    ) THEN
        RAISE EXCEPTION 'Recurring RPC conflict compatibility migration requires a superuser migration role';
    END IF;
END;
$$;

-- These nine installed application-level stale-revision checks intentionally raised 40001.
-- PostgREST 14 treats that SQLSTATE as transient and may retry indefinitely.
-- Rewrite only the exact expected raise in each existing function definition;
-- A superuser migration runner can replace routines owned by the dedicated
-- executor roles without changing their ownership or ACLs. Fail closed if the
-- installed source differs from the reviewed migration stack.
DO $$
DECLARE
    v_signatures text[] := ARRAY[
        'public.convert_task_to_recurring(uuid,uuid,timestamp with time zone,jsonb)',
        'recurrence_private.apply_occurrence_outcome(text,uuid,uuid,bigint,bigint)',
        'recurrence_private.reschedule_occurrence(uuid,uuid,bigint,bigint,text,date,boolean)',
        'recurrence_private.apply_series_state(text,uuid,uuid,bigint)',
        'recurrence_private.revise_fixed_rule(uuid,uuid,bigint,date,jsonb)',
        'recurrence_private.revise_completion_rule(uuid,uuid,bigint,jsonb)',
        'recurrence_private.resume_fixed_series(uuid,uuid,bigint,date,jsonb)',
        'recurrence_private.resume_completion_series(uuid,uuid,bigint,uuid,date,jsonb)',
        'recurrence_private.ensure_recurring_occurrence(uuid,uuid,bigint,uuid,bigint)'
    ];
    v_expected_owners text[] := ARRAY[
        'recurrence_converter',
        'postgres',
        'postgres',
        'postgres',
        'postgres',
        'postgres',
        'postgres',
        'postgres',
        'postgres'
    ];
    v_signature text;
    v_expected_owner text;
    v_function_owner text;
    v_index integer := 0;
    v_function oid;
    v_definition text;
    v_rewritten text;
    v_match_count integer;
    v_owner oid;
    v_acl aclitem[];
    v_security_definer boolean;
    v_volatility "char";
    v_config text[];

BEGIN
    FOREACH v_signature IN ARRAY v_signatures LOOP
        v_index := v_index + 1;
        v_expected_owner := v_expected_owners[v_index];
        v_function := pg_catalog.to_regprocedure(v_signature);
        IF v_function IS NULL THEN
            RAISE EXCEPTION 'Expected installed recurring RPC implementation is missing: %', v_signature;
        END IF;

        SELECT procedure.proowner, procedure.proacl, procedure.prosecdef,
               procedure.provolatile, procedure.proconfig
        INTO v_owner, v_acl, v_security_definer, v_volatility, v_config
        FROM pg_catalog.pg_proc AS procedure
        WHERE procedure.oid = v_function;

        v_function_owner := pg_catalog.pg_get_userbyid(v_owner);
        IF v_function_owner IS DISTINCT FROM v_expected_owner THEN
            RAISE EXCEPTION 'Unexpected owner % for recurring RPC %', v_function_owner, v_signature;
        END IF;

        v_definition := pg_catalog.pg_get_functiondef(v_function);
        SELECT count(*)::integer
        INTO v_match_count
        FROM pg_catalog.regexp_matches(
            v_definition,
            'ERRCODE[[:space:]]*=[[:space:]]*''40001''',
            'gi'
        );

        IF v_match_count <> 1 THEN
            RAISE EXCEPTION 'Expected exactly one application stale-revision 40001 in %, found %',
                v_signature, v_match_count;
        END IF;

        v_rewritten := pg_catalog.regexp_replace(
            v_definition,
            'ERRCODE[[:space:]]*=[[:space:]]*''40001''',
            'ERRCODE = ''PT409''',
            'gi'
        );
        EXECUTE v_rewritten;

        IF pg_catalog.regexp_match(
               pg_catalog.pg_get_functiondef(v_function),
               'ERRCODE[[:space:]]*=[[:space:]]*''40001''',
               'i'
           ) IS NOT NULL
           OR pg_catalog.regexp_match(
               pg_catalog.pg_get_functiondef(v_function),
               'ERRCODE[[:space:]]*=[[:space:]]*''PT409''',
               'i'
           ) IS NULL THEN
            RAISE EXCEPTION 'Recurring RPC stale-revision replacement did not verify for %', v_signature;
        END IF;

        IF EXISTS (
            SELECT 1
            FROM pg_catalog.pg_proc AS procedure
            WHERE procedure.oid = v_function
              AND (procedure.proowner IS DISTINCT FROM v_owner
                   OR procedure.proacl IS DISTINCT FROM v_acl
                   OR procedure.prosecdef IS DISTINCT FROM v_security_definer
                   OR procedure.provolatile IS DISTINCT FROM v_volatility
                   OR procedure.proconfig IS DISTINCT FROM v_config)
        ) THEN
            RAISE EXCEPTION 'Recurring RPC ownership, ACL, or execution attributes changed for %', v_signature;
        END IF;
    END LOOP;
END;
$$;

COMMIT;
