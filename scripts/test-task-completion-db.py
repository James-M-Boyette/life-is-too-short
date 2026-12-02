"""Completion trigger regression on disposable PostgreSQL; no hosted connections.

Run: python scripts/test-task-completion-db.py
Reuses the existing isolated role/auth fixture, not a full Supabase service stack.
"""
import importlib.util
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location('hierarchy', ROOT / 'scripts/test-project-hierarchy-db.py')
h = importlib.util.module_from_spec(spec)
spec.loader.exec_module(h)


def main():
    lab = h.Lab('public.ecr.aws/supabase/postgres:17.6.1.063')
    try:
        lab.start()
        for name in [
            '20261109020000_enforce_project_hierarchy_integrity.sql',
            '20261109040000_restrict_application_privileges.sql',
            '20261109050000_remove_raw_task_publication.sql',
        ]:
            lab.raw('hierarchy', (ROOT / 'supabase/migrations' / name).read_text(encoding='utf-8'))
        lab.reset()
        user = lab.connect(role='authenticated')
        other = lab.connect(role='authenticated', owner=h.OTHER)
        legacy, fresh, inserted_done = [h.ident(n) for n in (80, 81, 82)]
        user.execute(f"INSERT INTO public.tasks(id,user_id,title,is_done,status) VALUES ('{legacy}','{h.OWNER}','Legacy',true,'done')")
        lab.raw('hierarchy', (ROOT / 'supabase/migrations/20261202000000_add_task_completed_at.sql').read_text(encoding='utf-8'))
        assert user.scalar(f"SELECT completed_at IS NULL FROM public.tasks WHERE id='{legacy}'") == 't'
        user.execute(f"UPDATE public.tasks SET title='Edited legacy',completed_at=now() WHERE id='{legacy}'")
        assert user.scalar(f"SELECT completed_at IS NULL FROM public.tasks WHERE id='{legacy}'") == 't'
        user.execute(f"INSERT INTO public.tasks(id,user_id,title,completed_at) VALUES ('{fresh}','{h.OWNER}','Fresh','2000-01-01Z')")
        assert user.scalar(f"SELECT completed_at IS NULL FROM public.tasks WHERE id='{fresh}'") == 't'
        user.execute(f"INSERT INTO public.tasks(id,user_id,title,is_done,status,completed_at) VALUES ('{inserted_done}','{h.OWNER}','Already done',true,'done','2000-01-01Z')")
        assert user.scalar(f"SELECT completed_at >= created_at AND completed_at < created_at + interval '1 second' FROM public.tasks WHERE id='{inserted_done}'") == 't'
        user.execute(f"UPDATE public.tasks SET is_done=true,status='done' WHERE id='{fresh}'")
        first = user.scalar(f"SELECT completed_at FROM public.tasks WHERE id='{fresh}'")
        assert first
        user.execute(f"UPDATE public.tasks SET title='Edited',description='Markdown',planned_date='2026-12-03',completed_at='2000-01-01Z' WHERE id='{fresh}'")
        assert user.scalar(f"SELECT completed_at FROM public.tasks WHERE id='{fresh}'") == first
        assert user.scalar(f"SELECT updated_at >= completed_at FROM public.tasks WHERE id='{fresh}'") == 't'
        user.execute(f"UPDATE public.tasks SET is_done=false,status='todo' WHERE id='{fresh}'")
        assert user.scalar(f"SELECT completed_at IS NULL FROM public.tasks WHERE id='{fresh}'") == 't'
        user.execute(f"UPDATE public.tasks SET is_done=true,status='done' WHERE id='{fresh}'")
        assert user.scalar(f"SELECT completed_at > '{first}'::timestamptz FROM public.tasks WHERE id='{fresh}'") == 't'
        assert other.scalar(f"SELECT count(*) FROM public.tasks WHERE id='{fresh}'") == '0'
        other.execute(f"UPDATE public.tasks SET is_done=false WHERE id='{fresh}'")
        assert user.scalar(f"SELECT is_done FROM public.tasks WHERE id='{fresh}'") == 't'
        h.expect_error(other, f"INSERT INTO public.tasks(user_id,title) VALUES ('{h.OWNER}','Forbidden')", '42501')
        for role in ['anon', 'authenticated', 'service_role']:
            assert lab.admin.scalar(f"SELECT has_function_privilege('{role}','public.set_task_completed_at()','EXECUTE')") == 'f'
        assert lab.admin.scalar("SELECT relrowsecurity FROM pg_class WHERE oid='public.tasks'::regclass") == 't'
        assert lab.admin.scalar("SELECT count(*) FROM pg_publication_tables WHERE schemaname='public' AND tablename='tasks'") == '0'
        print(f'PASS: completion timestamps, legacy preservation, ordinary-role CRUD/RLS and restricted trigger function on PostgreSQL {lab.version}; #75 excluded')
    finally:
        lab.stop()


if __name__ == '__main__':
    main()
