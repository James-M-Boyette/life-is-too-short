BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

DO $$
BEGIN
    IF current_user <> 'postgres' THEN
        RAISE EXCEPTION 'Recurring RPC conflict compatibility migration requires the postgres migration principal';
    END IF;
END;
$$;

-- These nine installed application-level stale-revision checks intentionally raised 40001.
-- PostgREST 14 treats that SQLSTATE as transient and may retry indefinitely.
-- Rewrite only each reviewed application stale-revision raise. Temporarily
-- grant postgres SET membership in the converter role, matching the established
-- conversion migration pattern. Original membership options and effective
-- schema privileges are restored before commit; failure rolls back everything.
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
    v_expected_messages text[] := ARRAY[
        'Task changed; refresh before converting',
        'Occurrence or series changed; refresh before retrying',
        'Occurrence or series changed; refresh before retrying',
        'Series changed; refresh before retrying',
        'Series changed; refresh before retrying',
        'Series changed; refresh before retrying',
        'Series changed; refresh before retrying',
        'Series/head changed; refresh before retrying',
        'Series changed; refresh before materializing'
    ];
    v_signature text;
    v_expected_owner text;
    v_expected_message text;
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
    v_conflict_pattern text;
    v_had_converter_membership boolean := false;
    v_converter_admin_option boolean;
    v_converter_inherit_option boolean;
    v_converter_set_option boolean;
    v_converter_grantor name;
    v_has_converter_create_before boolean;
    v_has_converter_create_after boolean;
    v_membership_found boolean;
    v_membership_admin_after boolean;
    v_membership_inherit_after boolean;
    v_membership_set_after boolean;

BEGIN
    SELECT membership.admin_option, membership.inherit_option, membership.set_option, grantor_role.rolname
    INTO v_converter_admin_option, v_converter_inherit_option, v_converter_set_option, v_converter_grantor
    FROM pg_catalog.pg_auth_members AS membership
    JOIN pg_catalog.pg_roles AS target_role ON target_role.oid = membership.roleid
    JOIN pg_catalog.pg_roles AS member_role ON member_role.oid = membership.member
    JOIN pg_catalog.pg_roles AS grantor_role ON grantor_role.oid = membership.grantor
    WHERE target_role.rolname = 'recurrence_converter'
      AND member_role.rolname = 'postgres';
    v_had_converter_membership := FOUND;
    v_has_converter_create_before := pg_catalog.has_schema_privilege('recurrence_converter', 'public', 'CREATE');

    EXECUTE 'GRANT recurrence_converter TO postgres WITH SET TRUE';
    IF NOT v_has_converter_create_before THEN
        EXECUTE 'GRANT CREATE ON SCHEMA public TO recurrence_converter';
    END IF;

    FOREACH v_signature IN ARRAY v_signatures LOOP
        v_index := v_index + 1;
        v_expected_owner := v_expected_owners[v_index];
        v_expected_message := v_expected_messages[v_index];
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
        v_conflict_pattern := 'ERRCODE[[:space:]]*=[[:space:]]*''40001''[[:space:]]*,[[:space:]]*MESSAGE[[:space:]]*=[[:space:]]*''' || v_expected_message || '''';
        SELECT count(*)::integer
        INTO v_match_count
        FROM pg_catalog.regexp_matches(
            v_definition,
            v_conflict_pattern,
            'gi'
        );

        IF v_match_count <> 1 THEN
            RAISE EXCEPTION 'Expected exactly one reviewed stale-revision 40001 and message in %, found %',
                v_signature, v_match_count;
        END IF;

        v_rewritten := pg_catalog.regexp_replace(v_definition, v_conflict_pattern,
            'ERRCODE = ''PT409'', MESSAGE = ''' || v_expected_message || '''', 'i');
        IF v_index = 1 THEN
            EXECUTE 'SET LOCAL ROLE recurrence_converter';
            EXECUTE v_rewritten;
            EXECUTE 'RESET ROLE';
        ELSE
            EXECUTE v_rewritten;
        END IF;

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
    IF NOT v_has_converter_create_before THEN
        EXECUTE 'REVOKE CREATE ON SCHEMA public FROM recurrence_converter';
    END IF;
    -- Restore an existing row in place when postgres was its grantor. If the
    -- pre-existing row came from another grantor, remove only this migration's
    -- separate temporary row. A new membership is simply revoked.
    IF v_had_converter_membership AND v_converter_grantor = current_user THEN
        IF v_converter_set_option THEN
            EXECUTE 'GRANT recurrence_converter TO postgres WITH SET TRUE';
        ELSE
            EXECUTE 'GRANT recurrence_converter TO postgres WITH SET FALSE';
        END IF;
    ELSE
        EXECUTE 'REVOKE recurrence_converter FROM postgres';
    END IF;

    SELECT membership.admin_option, membership.inherit_option, membership.set_option
    INTO v_membership_admin_after, v_membership_inherit_after, v_membership_set_after
    FROM pg_catalog.pg_auth_members AS membership
    JOIN pg_catalog.pg_roles AS target_role ON target_role.oid = membership.roleid
    JOIN pg_catalog.pg_roles AS member_role ON member_role.oid = membership.member
    WHERE target_role.rolname = 'recurrence_converter'
      AND member_role.rolname = 'postgres';
    v_membership_found := FOUND;
    v_has_converter_create_after := pg_catalog.has_schema_privilege('recurrence_converter', 'public', 'CREATE');
    IF v_membership_found IS DISTINCT FROM v_had_converter_membership
       OR (v_had_converter_membership AND
           (v_membership_admin_after IS DISTINCT FROM v_converter_admin_option
            OR v_membership_inherit_after IS DISTINCT FROM v_converter_inherit_option
            OR v_membership_set_after IS DISTINCT FROM v_converter_set_option))
       OR v_has_converter_create_after IS DISTINCT FROM v_has_converter_create_before THEN
        RAISE EXCEPTION 'Temporary recurrence converter privileges were not restored exactly';
    END IF;
END;
$$;

COMMIT;
