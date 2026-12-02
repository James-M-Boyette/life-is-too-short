BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

-- Leave historical completions unknown; updated_at is not a completion date.
ALTER TABLE public.tasks ADD COLUMN completed_at timestamptz;

CREATE FUNCTION public.set_task_completed_at()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        NEW.completed_at := CASE WHEN NEW.is_done THEN statement_timestamp() ELSE NULL END;
    ELSIF NEW.is_done IS DISTINCT FROM OLD.is_done THEN
        NEW.completed_at := CASE WHEN NEW.is_done THEN statement_timestamp() ELSE NULL END;
    ELSE
        -- Ignore client timestamp edits, including edits to legacy NULL values.
        NEW.completed_at := OLD.completed_at;
    END IF;
    RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.set_task_completed_at() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER set_task_completed_at
BEFORE INSERT OR UPDATE ON public.tasks
FOR EACH ROW EXECUTE FUNCTION public.set_task_completed_at();

COMMIT;
