-- Narrow server-side stop for new recurring conversions; receipt replay remains available.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';
DO $$
BEGIN
    IF current_user <> 'postgres' THEN
        RAISE EXCEPTION 'Recurring conversion stop requires the postgres migration principal';
    END IF;
END;
$$;

CREATE TABLE recurrence_private.conversion_controls (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    enabled boolean NOT NULL DEFAULT false,
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE recurrence_private.conversion_controls ENABLE ROW LEVEL SECURITY;
CREATE POLICY conversion_control_read ON recurrence_private.conversion_controls
    FOR SELECT TO recurrence_converter USING (singleton);
GRANT SELECT ON recurrence_private.conversion_controls TO recurrence_converter;
REVOKE ALL ON recurrence_private.conversion_controls FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON TABLE recurrence_private.conversion_controls IS
    'Owner-operated emergency control for new recurring conversions. API roles have no access; conversion receipts are checked before the series insert guard.';

CREATE FUNCTION recurrence_private.lock_conversion_control_shared()
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
    -- Fixed application lock key; the deployment runbook uses its exclusive partner.
    PERFORM pg_catalog.pg_advisory_xact_lock_shared(741123, 20261216);
END;
$$;
REVOKE ALL ON FUNCTION recurrence_private.lock_conversion_control_shared()
    FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION recurrence_private.lock_conversion_control_shared() TO recurrence_converter;
COMMENT ON FUNCTION recurrence_private.lock_conversion_control_shared() IS
    'Transaction-scoped shared half of the owner-operated recurring-conversion stop lock; API roles cannot execute it directly.';

CREATE FUNCTION recurrence_private.guard_recurring_series_creation()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
BEGIN
    -- Database owners need to restore/repair durable recurrence rows. The stop
    -- protects API and SECURITY DEFINER conversion paths, not trusted operators.
    IF current_user = 'postgres' THEN
        RETURN NEW;
    END IF;
    PERFORM recurrence_private.lock_conversion_control_shared();
    IF NOT EXISTS (
        SELECT 1 FROM recurrence_private.conversion_controls AS c
        WHERE c.singleton AND c.enabled
    ) THEN
        RAISE EXCEPTION USING ERRCODE = '55000',
            MESSAGE = 'New recurring-task conversions are temporarily disabled';
    END IF;
    RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION recurrence_private.guard_recurring_series_creation()
    FROM PUBLIC, anon, authenticated, service_role, recurrence_converter;
CREATE TRIGGER recurring_series_conversion_control
    BEFORE INSERT ON public.recurring_series
    FOR EACH ROW EXECUTE FUNCTION recurrence_private.guard_recurring_series_creation();
COMMENT ON TRIGGER recurring_series_conversion_control ON public.recurring_series IS
    'Blocks API/SECURITY DEFINER series creation unless the private conversion control is explicitly enabled; an empty control table is the fail-closed default. Trusted postgres restoration/repair is allowed. Matching committed conversion receipts return before this trigger is reached.';

COMMIT;
