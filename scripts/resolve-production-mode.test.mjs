import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { resolveProductionBuild } from './resolve-production-mode.mjs';

describe('production recurrence deployment mode', () => {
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
