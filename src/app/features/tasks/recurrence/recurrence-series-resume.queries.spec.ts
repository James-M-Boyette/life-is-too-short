import type { SupabaseClient } from '@supabase/supabase-js';
import { describe, expect, it, vi } from 'vitest';

import { canonicalizeRecurringTaskRuleDefinition } from './recurrence-conversion.queries';
import type { CanonicalCompletionRecurringRule, CanonicalFixedRecurringRule } from './recurrence-rule-revision.model';
import type {
    CompletionRecurringSeriesResumeRequest,
    FixedRecurringSeriesResumeRequest,
} from './recurrence-series-resume.model';
import {
    resumeCompletionRecurringSeries,
    resumeRecurringSeries,
} from './recurrence-series-resume.queries';

const seriesId = '11111111-1111-4111-8111-111111111111';
const appliedRuleId = '22222222-2222-4222-8222-222222222222';
const currentRuleId = '33333333-3333-4333-8333-333333333333';
const headId = '44444444-4444-4444-8444-444444444444';

const fixedRule = canonicalizeRecurringTaskRuleDefinition({
    mode: 'fixed',
    frequency: 'week',
    interval: 2,
    weekdays: [4],
    anchorDate: '2026-12-07',
    endDate: null,
    dateField: 'planned_date',
    timeZone: 'America/New_York',
    unfinishedPolicy: 'keep',
}) as CanonicalFixedRecurringRule;

const completionRule = canonicalizeRecurringTaskRuleDefinition({
    mode: 'after_completion',
    frequency: 'month',
    interval: 1,
    anchorDate: '2026-12-07',
    endDate: null,
    dateField: 'due_date',
    timeZone: 'America/New_York',
}) as CanonicalCompletionRecurringRule;

const fixedRequest: FixedRecurringSeriesResumeRequest = {
    operation: 'resume_fixed',
    seriesId,
    requestId: '55555555-5555-4555-8555-555555555555',
    expectedSeriesRevision: 4,
    firstOccurrenceDate: '2026-12-10',
    rule: fixedRule,
};

const retainedRequest: CompletionRecurringSeriesResumeRequest = {
    operation: 'resume_completion',
    kind: 'retain_head',
    seriesId,
    requestId: '66666666-6666-4666-8666-666666666666',
    expectedSeriesRevision: 4,
    expectedHeadId: headId,
    restartDate: null,
    rule: completionRule,
};

const restartRequest: CompletionRecurringSeriesResumeRequest = {
    operation: 'resume_completion',
    kind: 'restart_headless',
    seriesId,
    requestId: '77777777-7777-4777-8777-777777777777',
    expectedSeriesRevision: 4,
    expectedHeadId: null,
    restartDate: '2026-12-10',
    rule: completionRule,
};

function fixedReceipt(overrides: Record<string, unknown> = {}) {
    return {
        operation: 'resume',
        series_id: seriesId,
        rule_id: appliedRuleId,
        rule_version_no: 2,
        cutover_at: '2026-12-08T12:00:00.123456+00:00',
        first_occurrence_date: fixedRequest.firstOccurrenceDate,
        applied_revision: 5,
        current_rule_id: currentRuleId,
        current_series_revision: 7,
        current_state: 'ended',
        refresh_required: true,
        ...overrides,
    };
}

function completionReceipt(
    request: CompletionRecurringSeriesResumeRequest,
    overrides: Record<string, unknown> = {},
) {
    const retained = request.kind === 'retain_head';
    return {
        operation: 'resume',
        mode: 'after_completion',
        series_id: seriesId,
        rule_id: appliedRuleId,
        rule_version_no: 2,
        activation_at: '2026-12-08T12:00:00.123456+00:00',
        applied_revision: 5,
        applied_head_id: retained ? headId : '88888888-8888-4888-8888-888888888888',
        retained_head: retained,
        created_task_id: retained ? null : '88888888-8888-4888-8888-888888888888',
        affected_task_ids: retained ? [] : ['88888888-8888-4888-8888-888888888888'],
        current_rule_id: currentRuleId,
        current_advancing_task_id: null,
        current_series_revision: 8,
        current_state: 'paused',
        refresh_required: true,
        ...overrides,
    };
}

function clientFor(data: unknown, error: unknown = null) {
    const rpc = vi.fn().mockResolvedValue({ data, error });
    return { client: { rpc } as unknown as SupabaseClient, rpc };
}

describe('recurring series Resume RPC adapters', () => {
    it('sends fixed Resume parameters and accepts later current rule/state metadata', async () => {
        const { client, rpc } = clientFor(fixedReceipt());

        const receipt = await resumeRecurringSeries(client, fixedRequest);

        expect(rpc).toHaveBeenCalledExactlyOnceWith('resume_recurring_series', {
            p_series_id: seriesId,
            p_request_id: fixedRequest.requestId,
            p_expected_series_revision: 4,
            p_first_occurrence_date: '2026-12-10',
            p_rule: {
                mode: 'fixed',
                frequency: 'week',
                interval: 2,
                weekdays: [4],
                anchor_date: '2026-12-07',
                end_date: null,
                date_field: 'planned_date',
                timezone: 'America/New_York',
                unfinished_policy: 'keep',
            },
        });
        expect(receipt).toMatchObject({
            appliedRuleId,
            currentRuleId,
            currentState: 'ended',
            currentSeriesRevision: 7,
            cutoverAt: '2026-12-08T12:00:00.123456+00:00',
            firstOccurrenceDate: '2026-12-10',
        });
        expect(receipt).not.toHaveProperty('activationAt');
    });

    it('sends retained-head intent exactly and validates its no-task receipt', async () => {
        const { client, rpc } = clientFor(completionReceipt(retainedRequest));

        const receipt = await resumeCompletionRecurringSeries(client, retainedRequest);

        expect(rpc).toHaveBeenCalledExactlyOnceWith('resume_completion_recurring_series', {
            p_series_id: seriesId,
            p_request_id: retainedRequest.requestId,
            p_expected_series_revision: 4,
            p_expected_head_id: headId,
            p_restart_date: null,
            p_rule: expect.objectContaining({ mode: 'after_completion', unfinished_policy: null }),
        });
        expect(receipt).toMatchObject({
            appliedHeadId: headId,
            activationAt: '2026-12-08T12:00:00.123456+00:00',
            retainedHead: true,
            createdTaskId: null,
            affectedTaskIds: [],
            currentAdvancingTaskId: null,
            currentRuleId,
        });
    });

    it('validates the headless restart receipt independently from later current identities', async () => {
        const { client } = clientFor(
            completionReceipt(restartRequest, {
                current_advancing_task_id: '99999999-9999-4999-8999-999999999999',
                current_rule_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
                current_state: 'active',
            }),
        );

        const receipt = await resumeCompletionRecurringSeries(client, restartRequest);

        expect(receipt).toMatchObject({
            appliedHeadId: '88888888-8888-4888-8888-888888888888',
            createdTaskId: '88888888-8888-4888-8888-888888888888',
            affectedTaskIds: ['88888888-8888-4888-8888-888888888888'],
            currentAdvancingTaskId: '99999999-9999-4999-8999-999999999999',
            currentRuleId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
            currentState: 'active',
        });
    });

    it.each([
        ['wrong series', fixedReceipt({ series_id: currentRuleId })],
        ['wrong first date', fixedReceipt({ first_occurrence_date: '2026-12-11' })],
        ['wrong applied revision', fixedReceipt({ applied_revision: 6 })],
        ['invalid cutover time', fixedReceipt({ cutover_at: 'not-a-time' })],
    ])('preserves uncertain retry identity for a malformed fixed %s receipt', async (_label, data) => {
        const { client } = clientFor(data);
        await expect(resumeRecurringSeries(client, fixedRequest)).rejects.toMatchObject({
            name: 'RecurringSeriesResumeRpcError',
            outcomeUncertain: true,
        });
    });

    it.each([
        [
            'retained head changed',
            retainedRequest,
            completionReceipt(retainedRequest, { applied_head_id: currentRuleId }),
        ],
        [
            'retained request created a task',
            retainedRequest,
            completionReceipt(retainedRequest, { created_task_id: headId }),
        ],
        [
            'retained request affected a task',
            retainedRequest,
            completionReceipt(retainedRequest, { affected_task_ids: [headId] }),
        ],
        ['restart root mismatch', restartRequest, completionReceipt(restartRequest, { created_task_id: headId })],
        [
            'restart affected multiple tasks',
            restartRequest,
            completionReceipt(restartRequest, { affected_task_ids: [headId, currentRuleId] }),
        ],
        [
            'restart task omitted from effects',
            restartRequest,
            completionReceipt(restartRequest, { affected_task_ids: [] }),
        ],
        ['wrong mode', restartRequest, completionReceipt(restartRequest, { mode: 'fixed' })],
        [
            'missing current head field',
            restartRequest,
            (() => {
                const data = completionReceipt(restartRequest);
                delete (data as Record<string, unknown>)['current_advancing_task_id'];
                return data;
            })(),
        ],
    ])('rejects %s completion receipt as uncertain', async (_label, request, data) => {
        const { client } = clientFor(data);
        await expect(resumeCompletionRecurringSeries(client, request)).rejects.toMatchObject({
            name: 'RecurringSeriesResumeRpcError',
            outcomeUncertain: true,
        });
    });

    it('classifies a definitive paused-state rejection separately', async () => {
        const { client } = clientFor(null, {
            code: '23514',
            message: 'Only Paused fixed series can Resume',
        });

        await expect(resumeRecurringSeries(client, fixedRequest)).rejects.toMatchObject({
            outcomeUncertain: false,
            code: '23514',
        });
    });

    it.each(['PT409', '40001'])('classifies %s stale revision responses as definitive', async (code) => {
        const { client } = clientFor(null, { code, message: 'Series changed; refresh before retrying' });

        await expect(resumeRecurringSeries(client, fixedRequest)).rejects.toMatchObject({
            name: 'RecurringSeriesResumeRpcError',
            code,
            outcomeUncertain: false,
        });
    });
});
