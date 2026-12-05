# @bamr87/githubai-engine

> The pure engine every githubai surface runs (constitution I8): the `/api/v1` document schemas, the workspace policy, the PR queue's read model ported from the bamr87 hub, the plan protocol, the run controls and the lane dispatch denylist. No `fetch`, no `node:` import, no host global.

The core (`packages/core`) reads GitHub and stores plans; this package decides what the reads mean and what a write may do, so the hostable core, the VS Code extension and the browser build apply one set of rules. The contracts other packages compile against are described in [../CONTRACTS.md](../CONTRACTS.md).

## Modules

| Module | What it holds | Ported from (bamr87 hub) |
| --- | --- | --- |
| `src/schemas.ts`, `src/schemas/` | zod schemas of every `/api/v1` document, with their OpenAPI ids | `tools/console/github_link.py`, `web/src/api/prTypes.ts` (shapes) |
| `src/policy.ts` | `Policy`, `DEFAULT_POLICY`, `policyOf` (gate paths, gate and hold labels only grow; pattern sources must compile; standing approval pinned off; the repository's auto-merge lane as `auto_merge`, with the lane's own defaults) | `prqueue.py` constants and `config`, `closeout.py` `config`, `trust` |
| `src/validate.ts` | owner/name, login, label, name, field and pull request validators; ids and bounded text | `tools/console/core.py`, `web/src/api/ghdirect.ts`, `github_link.py` |
| `src/prs/rollup.ts` | the superseded-run rule (`currentRows`, `rollupVerdict`, `correctedState`) and `checksGreen` | `tools/check_rollup.py`, `closeout.py` `checks_green` |
| `src/prs/checks.ts` | `collapseChecks`, `checksSummary` (GitHub's rollup is the floor of checks past the first page, and no superseded red is claimed for them), `rollupForGate`, `unreadContextsRow` | `prqueue.py` :183-279 |
| `src/prs/tasks.ts` | `tasksOf`, `isCiClaim`, `ciClaims` | `prqueue.py` :312-359 |
| `src/prs/triage.ts` | `parseTriage` (a hint, never an instruction), `labelOf`, `commentOf`, `flagsOf` | `prqueue.py` :285-412 |
| `src/prs/gate.ts` | `gateVerdict` (the live gate), `gateOf`, `autoMergeOf` (eligible for the repository's own auto-merge lane under the policy's `auto_merge` rules; nothing merges), `laneLabelled`, `trustOf`, `majorBump` | `closeout.py` :116-543, `prqueue.py` :623-682 |
| `src/prs/readiness.ts` | `readinessOf` (no governance-trace item; `merge` is `maintainer` or `auto-merge`), `settleNext`, `mergeMethod`, `allowedMethods` | `prqueue.py` :418-580, :645 |
| `src/prs/groups.ts` | `groupOf`, `groupsOf`, `hygieneOf`, `causeOf` | `prdecide.py` :180-320 |
| `src/prs/actions.ts` | the bulk actions (none built in P0; merge and close absent), `applies`, `standingOk` | `prqueue.py` :866-995 |
| `src/prs/row.ts` | `kindsOf`, `nextOf`, `row`, `batchHeadsOf`, `build` | `prqueue.py` :586-860 |
| `src/plan.ts`, `src/hash.ts` | `planId`, `buildPlan`, caps, expiry, `compareObserved`, apply preconditions, refusal statuses; SHA-256 in plain TypeScript | `prqueue.py` `plan_id`, `gh_projects_write.py` caps, `pr_queue.py` `apply` |
| `src/actions/runs.ts` | `run.rerun_failed` and `run.cancel` as plan items | `github_link.py` `ACTIONS`, `act` |
| `src/lanes.ts` | `isLaneDispatch`, `laneRefusal`, `laneRerunRefusal` (a directly dispatched run is checked by its file name and by its source at the run's head commit; unread, a `claude-*` file is refused and any other allowed with `laneRerunNote`), `laneUsesIn` | new |

`src/prs/py.ts` holds the helpers that keep the ports faithful to Python (truthiness, f-string spelling, code-point slicing, `splitlines`, `fromisoformat`); it is internal and not exported.

## Checks

From `packages/`: `npx vitest run --project engine` runs the tests, `npx tsc -b engine engine/test` typechecks, `npx biome check engine` lints. The tests are the hub-parity suite (`test/prs.parity.test.ts`), the de-fleeted unit cases (`test/prs.unit.test.ts`), the plan protocol (`test/plan.test.ts`), the lane denylist (`test/lanes.test.ts`), the validators (`test/validate.test.ts`), the boundaries (`test/boundary.test.ts`: no `node:` import, `fetch` or fleet literal in `src`, no module in any `packages/*/src` over 800 lines) and the contract tests the foundation wrote.

## Hub parity

`test/fixtures/hub-parity/` is written by `python3 tools/gen_hub_parity.py --hub <path to a hub checkout>` from the repository root and never edited by hand. The generator imports the hub's `prqueue.py`, `prdecide.py`, `check_rollup.py` and `closeout.py` and runs them over the inputs of the hub's own tests, built with those tests' helpers; `SOURCE.json` records the hub commit, each source file's blob, the input changes (the governance trace is removed) and the cases left out (merge and close, standing approval switched on, the hub's plan id, P1 and P2 functions). `--check` exits 1 when the fixtures on disk differ from what the hub answers.

The parity test runs the engine under `hub-policy.json` (the hub's test configuration as a githubai `Policy`) and compares after the renames in `../CONTRACTS.md` (the hub's maintainer value to `maintainer`, its `loop` mover to `author` for a conflict, `agent` for a cancelled run to re-run and `ci` for every other wait, its gate-label action to `gate-label`, its agent merge to githubai's hand-off to the auto-merge lane (`agent_merge` to `auto_merge`, the `agent-merge` group to `auto-merge`, the maintainer's next step with the `auto-merge` hint, rows re-ordered by githubai's rank; the hub's merge rules are stated as the policy's `auto_merge` data: merge commits only, no private repository, the default branch, no lane label), its marker namespace to `githubai:`, `pr-queue/v1` to `githubai.prs/v1`, merge and close dropped from action lists, the hub's own CLI commands dropped), one departure (requested changes with nothing failing are the author's, in the `author` group, not an agent's failing-check fix) and a prose normalisation listed in the test: the hub's constitution section references are removed, its references to its own token, its conflict engine and its weekly routine are reworded, and its "review gate" wording is plain. The bulk actions' and standing approval's prose is githubai's own and is compared by meaning only.

Who moves a pull request next is `maintainer`, `agent`, `author` or `ci`. A conflict is its author's (no ordinary repository runs anything that resolves one), and running or queued checks, or GitHub still computing mergeability, are `ci`'s. The text the API carries names no roadmap phase, requirement id or hub term: a bulk action that is not built yet says "not available yet".
