# CI and branch protection

The repository uses pnpm **9.15.9**, pinned by `package.json`'s `packageManager` field and `pnpm-lock.yaml`. Use `pnpm install --frozen-lockfile`; `package-lock.json` is not maintained. Do not regenerate or update dependencies as part of ordinary CI maintenance.

`.github/workflows/deploy-pages.yml` runs the `Verify` job on pull requests targeting `main`, pushes to `main`, and manual dispatches. It installs from the frozen pnpm lockfile, checks formatting, runs the non-watch Angular unit suite, and builds the production application. On pull requests, the Pages build and deploy jobs are skipped. On the existing `main` push and `workflow_dispatch` triggers, the Pages build still uses `/life-is-too-short/` as its base href and deploys the same `dist/life-is-too-short/browser` artifact to the existing `github-pages` environment. Deployment waits for successful verification and build.

The Angular unit-test target explicitly builds with the `testing` configuration, which replaces `environment.ts` with the tracked `environment.test.ts`. That file contains only a synthetic key, a loopback Supabase URL, and `api-only` synchronization, so an accidental default-client request cannot reach hosted Supabase. Production and development build configurations are unchanged. `environment.development.ts` remains ignored and local-only; `pnpm start` continues to use it when present. The opt-in `.local.spec.ts` integration tests remain disabled in the ordinary suite and, when launched by their local harnesses, receive an explicit disposable loopback URL and local anon key through their existing test-specific inputs.

## Repository owner setup

GitHub repository settings cannot be changed from this checkout. After the `Verify` check has appeared on a pull request, configure a branch protection rule or repository ruleset for `main`:

1. Require a pull request before merging.
2. Require the successful **Verify** status check. Select the check reported by the `Verify` job in `Deploy to GitHub Pages`; GitHub may show the workflow and job together in the selector.
3. Apply the rule to administrators or prevent bypass if that matches the repository's merge policy.
4. Optionally require the branch to be current with `main` before merging; rerun verification after updates if required by the chosen rule.

Do not require an unrelated or stale check name. A workflow check must run at least once before GitHub can offer it as a required status check. Branch protection is what prevents an unverified pull request from merging and thereby reaching the existing Pages push deployment trigger; workflow configuration alone cannot enforce repository merge policy.
