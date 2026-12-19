import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

import { resolveProductionBuild } from './resolve-production-mode.mjs';

describe('production recurrence deployment mode', () => {
    it('publishes and deploys Pages artifacts only for push or dispatch on main', () => {
        const workflow = readFileSync(
            new URL('../.github/workflows/deploy-pages.yml', import.meta.url),
            'utf8',
        );
        const mainOnly =
            "if: github.ref == 'refs/heads/main' && (github.event_name == 'push' || github.event_name == 'workflow_dispatch')";
        assert.equal(
            (workflow.match(new RegExp(mainOnly.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g')) ?? [])
                .length,
            2,
        );
        assert.match(
            workflow,
            /build:[ \t]*\r?\n[ \t]*if: .*\r?\n[ \t]*needs: \[verify, backup-validation\]/,
        );
        assert.match(
            workflow,
            /deploy:[ \t]*\r?\n[ \t]*if: .*\r?\n[ \t]*needs: \[verify, backup-validation, build\]/,
        );
        assert.match(workflow, /Select durable production mode/);
    });

    it('selects the task-only production configuration before activation', () => {
        assert.equal(
            resolveProductionBuild({
                productionMode: 'task-only',
                mainMode: 'task-only',
                committedModes: [],
            }),
            'production',
        );
    });

    it('selects the explicit recurrence-aware production configuration after opt-in', () => {
        assert.equal(
            resolveProductionBuild({
                productionMode: 'recurrence-aware',
                mainMode: 'task-only',
                committedModes: [],
            }),
            'production,production-recurring',
        );
    });

    it('rejects a task-only downgrade after activation on main or in history', () => {
        for (const state of [
            { mainMode: 'recurrence-aware', committedModes: [] },
            { mainMode: 'task-only', committedModes: ['recurrence-aware'] },
        ]) {
            assert.throws(
                () =>
                    resolveProductionBuild({
                        productionMode: 'task-only',
                        ...state,
                    }),
                /cannot be downgraded|must preserve recurrence support/,
            );
        }
    });

    it('fails closed for missing or unknown configuration values', () => {
        for (const mode of ['', 'enabled', null, undefined]) {
            assert.throws(() =>
                resolveProductionBuild({
                    productionMode: mode,
                    mainMode: 'task-only',
                    committedModes: [],
                }),
            );
        }
    });
});
