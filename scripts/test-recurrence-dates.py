"""Compare shared TypeScript goldens with native PostgreSQL 17 date/time arithmetic.

Only a new, network-isolated disposable container is used. No application migrations,
tables, hosted connections, credentials or existing Docker resources are used.
Requires Python 3.11+, Node 24 and the existing local PostgreSQL Docker image.
"""
import argparse
import importlib.util
import json
import os
import pathlib
import subprocess
import sys

sys.dont_write_bytecode = True
ROOT = pathlib.Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('hierarchy_lab', ROOT / 'scripts/test-project-hierarchy-db.py')
fixture = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fixture)


class DateLab(fixture.Lab):
    def bootstrap(self, database):
        # Reuse only disposable-container lifecycle; never install app migrations.
        pass


def literal(value):
    return "'" + value.replace("'", "''") + "'"


def fixed_sql(case):
    rule = case['rule']
    anchor = f"DATE {literal(rule['anchorDate'])}"
    interval = rule['interval']
    index = case['index']
    if rule['frequency'] == 'week':
        days = rule.get('weekdays')
        selected = ','.join(map(str, days)) if days else f'EXTRACT(isodow FROM {anchor})'
        span = (index + 2) * interval * 7 + 14
        candidates = f"""SELECT {anchor} + n AS d FROM generate_series(0,{span}) n
            WHERE EXTRACT(isodow FROM {anchor}+n) IN ({selected})
            AND ((({anchor}+n)-date_trunc('week',{anchor}::timestamp)::date)/7) % {interval}=0"""
    else:
        unit = {'day': 'days', 'month': 'months', 'year': 'years'}[rule['frequency']]
        candidates = f"SELECT ({anchor}+make_interval({unit} => n*{interval}))::date d FROM generate_series(0,{index+1}) n"
    end = f"WHERE d <= DATE {literal(rule.get('endDate') or '9999-12-31')}"
    return f"SELECT coalesce(json_agg(d::text),'[]') FROM (SELECT d FROM ({candidates}) dates {end} ORDER BY d OFFSET {index} LIMIT 2) next_dates"


def completion_sql(case):
    rule, event = case['rule'], case['event']
    if event['kind'] == 'completed':
        base = f"(TIMESTAMPTZ {literal(event['completedAt'])} AT TIME ZONE {literal(rule['timeZone'])})::date"
        anchor = base
    else:
        base = f"DATE {literal(event['expectedDate'])}"
        anchor = f"DATE {literal(event['calendarAnchorDate'])}"
    unit = {'day': 'days', 'week': 'weeks', 'month': 'months', 'year': 'years'}[rule['frequency']]
    target = f"({base}+make_interval({unit} => {rule['interval']}))::date"
    if unit in ('months', 'years'):
        # Construct from retained anchor, independently of JS ordinal arithmetic.
        target = f"""make_date(EXTRACT(year FROM {target})::int,
            EXTRACT(month FROM {target})::int,
            LEAST(EXTRACT(day FROM {anchor})::int,
                EXTRACT(day FROM date_trunc('month',{target}::timestamp)+interval '1 month - 1 day')::int))"""
    end = f"WHERE d <= DATE {literal(rule['endDate'])}" if rule.get('endDate') else ''
    return f"SELECT coalesce((SELECT d::text FROM (SELECT {target} d) dates {end}),'null')"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--image', default='public.ecr.aws/supabase/postgres:17.6.1.063')
    parser.add_argument('--node', default='node')
    args = parser.parse_args()
    # Native Node type stripping executes the actual pure TS module, not a copy.
    javascript = """
        import { pathToFileURL } from 'node:url';
        const base = process.cwd() + '/src/app/features/tasks/recurrence/';
        const g = await import(pathToFileURL(base + 'recurrence-date.golden.ts'));
        const u = await import(pathToFileURL(base + 'recurrence-date.util.ts'));
        console.log(JSON.stringify({
            fixed: g.fixedGoldenCases.map(c => ({...c, actual: u.getFixedOccurrence(c.rule,c.index)})),
            completion: g.completionGoldenCases.map(c => ({...c, actual: u.getCompletionSuccessor(c.rule,c.event,7)})),
            zones: g.timezoneGoldenCases.map(c => ({...c, actual: u.getDateInTimeZone(c.instant,c.timeZone)})),
            boundaries: g.boundaryGoldenCases.map(c => ({...c, actual: u.getDateInTimeZone(c.instant,c.timeZone)}))
        }));
    """
    outputs = []
    host_zones = ['UTC', 'America/New_York', 'Asia/Tokyo']
    for zone in host_zones:
        evaluated = subprocess.run([args.node, '--input-type=module', '-'], input=javascript,
                                   cwd=ROOT, env={**os.environ, 'TZ': zone}, text=True,
                                   encoding='utf-8', capture_output=True, check=True)
        outputs.append(json.loads(evaluated.stdout))
    assert all(output == outputs[0] for output in outputs), 'Host timezone changed results'
    cases = outputs[0]
    lab = DateLab(args.image)
    checked = 0
    try:
        lab.start()
        sql = lab.admin
        sql.execute("SET TIME ZONE 'Pacific/Auckland'")
        for case in cases['fixed']:
            dates = json.loads(sql.scalar(fixed_sql(case)))
            date = dates[0] if dates else None
            expiry = dates[1] if len(dates) > 1 and case['rule']['unfinishedPolicy'] == 'replace' else None
            actual = case['actual']
            assert date == case['date'] == (actual['originalScheduledDate'] if actual else None), case['name']
            assert expiry == case['expiry'] == (actual['expiresOn']['date'] if actual and actual['expiresOn'] else None), case['name']
            checked += 1
        for case in cases['completion']:
            date = sql.scalar(completion_sql(case))
            date = None if date == 'null' else date
            assert date == case['date'] == (case['actual']['originalScheduledDate'] if case['actual'] else None), case['name']
            checked += 1
        for case in cases['zones']:
            date = sql.scalar(f"SELECT (TIMESTAMPTZ {literal(case['instant'])} AT TIME ZONE {literal(case['timeZone'])})::date")
            assert date == case['date'] == case['actual'], case
            checked += 1
        for case in cases['boundaries']:
            boundary = f"(DATE {literal(case['date'])})::timestamp AT TIME ZONE {literal(case['timeZone'])}"
            instant = sql.scalar(f"SELECT to_char(({boundary}) AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"')")
            resolved = sql.scalar(f"SELECT (({boundary}) AT TIME ZONE {literal(case['timeZone'])})::date")
            assert instant == case['instant'] and resolved == case['resolvedDate'] == case['actual'], case
            checked += 1
        assert sql.scalar("SELECT count(*) FROM information_schema.tables WHERE table_schema='public'") == '0'
        print(json.dumps({'result': 'PASS', 'postgres': lab.version, 'golden_comparisons': checked,
                          'application_migrations_applied': 0, 'database_session_timezone': 'Pacific/Auckland',
                          'node_host_timezones': host_zones}))
    finally:
        lab.stop()


if __name__ == '__main__':
    main()
