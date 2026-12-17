import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const modePath = 'deployment/production-mode.json';

export function resolveProductionBuild({ productionMode, mainMode, committedModes }) {
    if (!['task-only', 'recurrence-aware'].includes(productionMode)) {
        throw new Error('Production mode must be task-only or recurrence-aware.');
    }
    if (!['task-only', 'recurrence-aware'].includes(mainMode)) {
        throw new Error('The main branch production mode is missing or invalid.');
    }
    if (productionMode === 'task-only' && mainMode === 'recurrence-aware') {
        throw new Error('A deployed recurrence-aware client cannot be downgraded to task-only.');
    }
    if (productionMode === 'task-only' && committedModes.includes('recurrence-aware')) {
        throw new Error(
            'Production history contains recurrence-aware mode; rollback must preserve recurrence support.',
        );
    }
    return productionMode === 'recurrence-aware' ? 'production,production-recurring' : 'production';
}

function readMode(contents, label) {
    let parsed;
    try {
        parsed = JSON.parse(contents);
    } catch {
        throw new Error(`${label} production-mode file is not valid JSON.`);
    }
    if (
        !parsed ||
        typeof parsed !== 'object' ||
        Array.isArray(parsed) ||
        Object.keys(parsed).length !== 1 ||
        !['task-only', 'recurrence-aware'].includes(parsed.productionMode)
    ) {
        throw new Error(`${label} production-mode file is missing or invalid.`);
    }
    return parsed.productionMode;
}

export function resolveProductionBuildFromRepository({
    repoRoot = root,
    mainRef = 'origin/main',
} = {}) {
    const currentMode = readMode(fs.readFileSync(path.join(repoRoot, modePath), 'utf8'), 'Current');
    let mainMode;
    try {
        const mainContents = execFileSync('git', ['show', `${mainRef}:${modePath}`], {
            cwd: repoRoot,
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'ignore'],
        });
        mainMode = readMode(mainContents, 'Main');
    } catch (error) {
        if (error?.status !== 128) throw error;
        // Before this file was introduced, main's effective production mode was task-only.
        mainMode = 'task-only';
    }
    const history = execFileSync('git', ['log', '--format=%H', '--', modePath], {
        cwd: repoRoot,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
    })
        .trim()
        .split(/\r?\n/)
        .filter(Boolean);
    const committedModes = [];
    for (const commit of history) {
        try {
            const contents = execFileSync('git', ['show', `${commit}:${modePath}`], {
                cwd: repoRoot,
                encoding: 'utf8',
                stdio: ['ignore', 'pipe', 'ignore'],
            });
            committedModes.push(readMode(contents, `Commit ${commit}`));
        } catch (error) {
            if (error?.status !== 128) throw error;
        }
    }
    return resolveProductionBuild({
        productionMode: currentMode,
        mainMode,
        committedModes,
    });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const configuration = resolveProductionBuildFromRepository();
    const outputIndex = process.argv.indexOf('--github-output');
    if (outputIndex >= 0) {
        const outputPath = process.argv[outputIndex + 1];
        if (!outputPath) throw new Error('A GitHub output path is required.');
        const mode = configuration.includes('production-recurring')
            ? 'recurrence-aware'
            : 'task-only';
        fs.appendFileSync(
            outputPath,
            `angular_configuration=${configuration}\nproduction_mode=${mode}\n`,
        );
    }
    console.log(configuration);
}
