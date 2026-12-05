# Contracts between the packages

> The interfaces every builder of the P0 rebuild programs against, who owns which files, how to run each package's checks, and what the current versions of the toolchain require. The source files named here are the authority; this page says where they are and why they have the shape they have.

Written by the foundation step of P0 at hub commit `597934f9402574a2e31c6b6c5ce6b59c0d27be6e` (see [PORTED.yml](PORTED.yml)) and brought up to date by the integration step, which records here where the build departs from [docs/rebuild-plan.md](../docs/rebuild-plan.md) § 3. The rules are constitution v2 (invariants I1-I14).

## Ownership

| Builder | Owns | Notes |
| --- | --- | --- |
| Foundation | `packages/` top-level files: `package.json`, `package-lock.json`, `tsconfig.json`, `tsconfig.base.json`, `tsconfig.tools.json`, `biome.json`, `vitest.config.ts`, `.gitignore`, `README.md`, `CONTRACTS.md`, `PORTED.yml` | Changes to these go through the integrator |
| Engine | `packages/engine/**` and `tools/gen_hub_parity.py` | Including `engine/src/schemas.ts`, `engine/src/schemas/*` and `engine/src/policy.ts` from here on |
| GitHub | `packages/github/**` | Including `github/src/types.ts` |
| Core | `packages/core/**` | Including `core/src/types.ts` and the `createApp` stub |
| CLI and VS Code | `packages/cli/**` and `packages/vscode/**` | |
| Web | `packages/web/**` | Including `web/src/api/types.ts` |
| Repository | Everything outside `packages/` except `tools/gen_hub_parity.py` | |
| Integrator | Content updates to `packages/PORTED.yml` (builders report them), merging the commits | |

The table is how P0 was built. From here on any change may touch any package, through review; a change to a contract file another package depends on (`schemas.ts`, `policy.ts`, `github/src/types.ts`, `core/src/types.ts`, the bridge in `vscode/src/bridge.ts`) updates this page in the same pull request, and a new dependency updates `package-lock.json` in it too.

## Layering, imports and compile environments

`engine` < `github` < `core` < {`cli`, `web`, `vscode`}. A package imports only those to its left.

- **Imports between packages** use the package name (`import { createApp } from "@bamr87/githubai-core"`). `engine`, `github` and `core` export `./src/index.ts` directly and have no build step; Vite, esbuild and Vitest compile them in place, and `tsc -b` checks them through project references. A module a builder adds is exported from its package's `src/index.ts`.
- **Relative imports** are extensionless (`./schemas`), as `moduleResolution: bundler` allows.
- **Type-only imports** use `import type` (`verbatimModuleSyntax` is on; Biome's `useImportType` enforces it).
- **Each package's compile environment is its contract**, set in its `tsconfig.json`:

| Project | `lib` | `types` | What it means |
| --- | --- | --- | --- |
| `engine/tsconfig.json` (src) | `es2024` | none | `fetch`, `node:` imports, `TextEncoder`, `crypto`, `URL` and `console` do not compile (I8). Hash with a pure TypeScript SHA-256 or take a hash function as a parameter |
| `github/tsconfig.json`, `core/tsconfig.json` (src) | `es2024`, `dom` | none | Web APIs only (`fetch`, `Request`, `Response`, `crypto.subtle`, `TextEncoder`); a `node:` import does not compile, so the core runs in a tab |
| `engine/test`, `github/test`, `core/test` | `es2024`, `dom` | `node` | Tests may read files and fixtures |
| `cli/tsconfig.json` | `es2024`, `dom` | `node` | Includes `src`, `test` |
| `vscode/tsconfig.json` | `es2024`, `dom` | `node`, `vscode` | Includes `src`, `test` |
| `web/tsconfig.json` | `es2024`, `dom` | `vite/client` | `jsx: react-jsx`; tests sit beside the code (`src/**/*.test.tsx`) |
| `web/tsconfig.node.json` | `es2024`, `dom` | `node` | `vite.config.ts`, `vitest.config.ts`, `playwright.config.ts`, `e2e/` |

The base (`tsconfig.base.json`) is strict with `noUncheckedIndexedAccess`, `noImplicitOverride`, `noImplicitReturns` and `noFallthroughCasesInSwitch`; every project is `composite` and emits declarations only, into its package's `.tsbuild/` (ignored).

## The wire contract: `engine/src/schemas.ts`

`engine/src/schemas.ts` re-exports the schema modules in `engine/src/schemas/`: `common.ts` (primitives, `/health`, errors), `github.ts` (session, workspaces, repositories, issues, pulls, runs, jobs, workflows), `prs.ts` (the PR queue), `plans.ts` (plans and audit), `bridge.ts` (the VS Code bridge). Each document has `XSchema` (zod 4) and `X` (its inferred type), and `.meta({ id: "X" })` names its OpenAPI component.

Conventions every package keeps:

- Wire keys are snake_case; TypeScript identifiers are camelCase.
- Values GitHub owns (run `status`, `conclusion`, `mergeable`, `merge_state`, workflow `state`) are `z.string()`, so a new GitHub value never fails a parse. Values the engine owns (`PrWho`, `PrCheckState`, `PrVerdict`, `PrKind`, `PrFlag`, `PrGroupId`, `PlanAction`, `ErrorCode`) are closed enums.
- Lists answer `{ items, truncated, total_count?, warnings? }` (`listOf(item)`): `truncated` is true when more existed than were read, or GitHub left some out (`X-GitHub-SSO: partial-results`), and the UI never shows a truncated list as complete (NFR6); `warnings` says, in the core's words, what was left out and why. `RunList` adds `as_of`, GitHub's own clock on the answer (its `Date` header), when GitHub sent one.
- Stored records hold no GitHub text (I4). `PlanSchema` is the stored plan; `PlanViewSchema` is the response, which adds `items[].display` (titles read live) and `can_apply`. The store never receives a `PlanView`.
- The `schema` field: `githubai.prs/v1` (`PrQueue`, `PrQueueBuild`), `githubai.plan/v1` (`Plan`), `githubai.policy/v1` (`Policy`), from `SCHEMA_IDS`.

| Route (PRD § 6) | Document |
| --- | --- |
| `GET /health` | `Health` (`{ status: "ok", name: "githubai", version }`, no credential needed, nothing else said) |
| `GET /api/v1/session` | `Session`: `connected`, `mode`, `version`, `login`, `name`, `avatar_url`, `token { source, kind, scopes }` (never the value), `rate`, `github { api_url, web_url }`, `data_dir`, `capabilities { apply, connect, native_confirm }`, `error` |
| `GET /api/v1/workspaces` | `WorkspaceList` of `Workspace { id, login, kind: user/org, name, avatar_url, html_url, role }`; where GitHub refuses both organization lists (a classic token without `read:org` or `user`), the user's own account alone with a `warnings` line saying why |
| `GET /api/v1/repos?workspace=` | `RepoList` of `Repo` (with `permissions` and the derived badge `permission`) |
| `GET /api/v1/repos/{owner}/{repo}` | `RepoDetail` (Repo plus homepage, visibility, topics, forks, has_issues, `merge { merge_commit, squash, rebase }`) |
| `…/issues`, `…/pulls`, `…/runs`, `…/runs/{run_id}/jobs`, `…/workflows` | `IssueList`, `PullList`, `RunList`, `RunJobList`, `WorkflowList` |
| `GET /api/v1/prs?workspace=` | `PrQueue` = `PrQueueBuild` (what `engine` `build()` returns) plus the reader's `workspace`, `status` (`ok`, `partial` or `error`, never green for what it did not read), `complete`, `detail`, `elapsed_s`, `budget_s`, `warnings`, `errors`, `hint`; also `group=` and `refresh=force` (the search and every detail read again). The search gets at most 60 % of `policy.prs.budget_s` and is kept a minute per token digest and workspace; one the budget cut short goes on from its cursor on the next request, and the detail of what is missing is read first, the most recently updated first, so a workspace of many hundreds of pull requests answers `partial` with what is not read yet, never every row unread. A workspace GitHub does not know or hides from the token (an empty search, then 404 on `GET /users/{workspace}`) is 404 `not_found`, as `/repos` answers it. A head commit with more checks than the first 100 a detail read holds is never green on that first page: GitHub's rollup is the floor (a FAILURE or ERROR rollup is failing, anything but SUCCESS at best pending), `checks` says `incomplete` with `contexts_read` and `contexts_total`, `false_red` is claimed only from every check (the guard of the hub's `check_rollup.corrected_state`), and the live gate reads the unread checks as a failing or pending status unless GitHub's rollup is SUCCESS, so no auto-merge row rests on a first page alone |
| `POST /api/v1/plans` | Request `PlanCreateRequest { action, workspace, targets[1..50], params?, texts? }`; answer `PlanView`, 201 for a new plan and 200 when the identical plan is already applying, applied or partial (that record comes back instead of a new pending plan) |
| `GET /api/v1/plans?workspace=`, `GET /api/v1/plans/{id}` | `PlanList` (of `Plan`, the acting login's only), `PlanView` |
| `POST /api/v1/plans/{id}/apply` | Request `PlanApplyRequest { confirm: true, texts? }`; answer `PlanApplyResult`, or `ErrorBody` when refused |
| `GET /api/v1/audit?workspace=` | `AuditList` of `AuditRow` (the acting login's only) |
| `GET /api/v1/openapi.json` | The OpenAPI 3.1 document, with the `launchKey` and `githubToken` security schemes; it needs the key like every `/api` route (only `/health` does not). `core/openapi.snapshot.json` is its committed copy |
| Every 4xx and 5xx | `ErrorBody { error: { code, message, status, moved?, retry_after_s?, github?, sso? } }` (`sso { url, organization }` with `sso_required` only) |

### Renames from the hub

The PR queue documents keep the hub's shapes (`tools/console/web/src/api/prTypes.ts`, `tools/fleetcore/prqueue.py`) apart from these, which the parity test applies before comparing with the hub's Python output:

| Hub | githubai | Where |
| --- | --- | --- |
| `amr` (who moves next) | `maintainer` | `PrWho`, every `who`, `who_hint`, `counts.who` keys |
| An agent's merge (`agent_merge`, `agent_mergeable`, the `agent-merge` group, `next` `{ who: agent, act: merge }`, `readiness.merge: agent`) | The repository's own auto-merge lane: `auto_merge`, `auto_mergeable`, the `auto-merge` group ("Eligible for the auto-merge lane", the maintainer's), `next` `{ who: maintainer, act: auto-merge }` ("add the `<label>` label to hand it to the auto-merge lane"), `readiness.merge: auto-merge`. githubai's constitution § 4: no agent merges; the lane approves what its review finds minor and turns on GitHub's auto-merge. The hub's rules for its agent (merge commits only, never a private repository, the default branch) are the policy's `auto_merge` data; the parity test states them so | `PrRow`, `PrCounts`, `PrGroupId`, `PrNextAct`, `PrReadiness` |
| `loop` (who moves next) | `author` for a merge conflict; `agent` for a cancelled run to re-run; `ci` for every other wait (running or queued checks, a detail the queue has not read yet, mergeability GitHub is still computing) | The same fields |
| `needs-amr` (bulk action) | `gate-label` (adds the policy's first `gate.labels` entry) | `PrActionId`, `applies`, `act`, `standing.actions` |
| `<!-- fleet:… -->` markers | `<!-- githubai:… -->` (the namespace is `policy.markers.namespace`) | triage and decision comments |
| `pr-queue/v1` | `githubai.prs/v1` | `schema` |
| `index`, `matched`, `outside_registry`, `switches` (reader fields tied to the hub's registry and switches) | dropped | `PrQueue` |
| `op` on an action (a hub job op) | optional | `PrAction` |

`PrWho` is `maintainer`, `author`, `agent` or `ci`, the four FR18 names; the hub-only `loop` is gone from the schemas, the engine, the API and the UI, because a repository without the hub's own automation has nothing that resolves a conflict for its author. The parity test maps the hub's `loop` onto these the same way it maps `amr` onto `maintainer`. One departure from the hub is on purpose: a pull request with changes requested and nothing failing is its author's (`next.who: author`, "address the review comments", no agent act) and sits in the `author` group, where the hub lists it under failing checks for an agent; the parity test applies it before comparing. The web labels the four values You, Author, An agent and CI. `gateVerdict` returns `maintainer` where the hub's close-out returns `amr`, and the hub's maintainer name is data (`policy.markers.maintainer_names`, empty by default).

The parity test compares the hub's prose after a normalisation it lists (`engine/test/prs.parity.test.ts`): the hub's texts cite its constitution sections, its `tools/dash` commands, its token names and its weekly routine, none of which may appear in githubai source, and the bulk actions' prose and `standing.why` are compared by meaning only.

### Merge and close

They are never plan actions (`PLAN_ACTIONS`), queue bulk actions (`PR_ACTIONS`, the queue's `actions` list) or MCP tools, and the UI renders no button named for them (the verify scenario checks it): the GitHub hint is a link. `next.act`, a readiness item's `act` and a group's `act` may still name `merge` or `close` (`PR_NEXT_ACTS`), as a hint that the step is the maintainer's, on GitHub; the `decide` group reads that hint. `auto-merge` is a third hint value: the maintainer may hand the pull request to the repository's own auto-merge lane by its label (the `auto-merge` group); no bulk action applies that label yet, and nothing in githubai merges. P0 keeps the hint values, so they appear in the OpenAPI document's `PrNextAct` enum. If the P2 test "merge and close appear in no action list, API schema or MCP tool" is read to forbid even these, the hints and the grouping are renamed together and the rename is recorded above. In P0 every bulk action is offered with `enabled: false`; its `op` names the plan action that carries it from P2 (`pr.ready`, `label.add`, …), and the hub's `agent` action becomes the hand-off to the user's own agent, with no op.

### Headers

| Header | Carries | Who sets it |
| --- | --- | --- |
| `x-githubai-key` (`API_HEADERS.key`) | The per-launch token (local mode) or the operator's access key (a network bind). Never logged | The web `http` transport (from the URL fragment, then `sessionStorage`), the CLI client |
| `x-githubai-via` (`API_HEADERS.via`) | Nothing the core trusts: it is ignored for plans and the audit. `via` on plans and audit rows is derived by the server from how the request authenticated: `vscode` (the extension host's bridge), `key` (the launch token or the access key), `bearer` (a bring-your-own token) or `demo` | The web `http` transport still sends `web` and the VS Code bridge `vscode`, as a name for the surface; nothing depends on it |
| `Authorization: Bearer <GitHub token>` | The user's own GitHub token, in bring-your-own-token mode only | The web `http` transport after the Connect page; never in local or VS Code mode |

### The plan protocol (constitution I2, FR26)

- A plan is bound to `created_by` (login) and `workspace`, expires at `expires_at` (15 minutes; `policy.caps.plan_ttl_s`), holds at most 50 operations (`policy.caps.plan_ops`), and its `plan_id` covers the action, the params, each item's `observed` state, the creator and the workspace.
- `plan_id` (16 hex characters) also covers `texts_sha256`; login and workspace are compared without case and array values in the observed state are sorted. The engine's SHA-256 is plain TypeScript (`engine/src/hash.ts`, synchronous, checked against Web Crypto), because the engine compiles without `crypto` or `TextEncoder` and a plan id must also work where `crypto.subtle` is missing.
- Free text (a comment body) is sent in `texts` at create and again at apply; the plan stores only `texts_sha256`, and the apply refuses a text whose digest differs (`text_mismatch`, 409).
- A target's owner must be the plan's workspace (400). The web's `usePlanConfirm` therefore plans in the targets' owner when they share one, whatever workspace the switcher shows, so a repository opened from another workspace or by a deep link still plans where it lives. Run actions refuse `texts` and any `params` (400); an apply with nothing to do is 400.
- The apply's order: preconditions (another login's or workspace's plan answers 404 `not_found` with the same message as a missing plan, as `GET` does, because plan ids are computable from public facts; not pending 409, expired 410, text changed 409); the hourly cap (429), checked before any GitHub read, so a caller who cannot write spends no read and no audit row once the hour is full; a live push-permission read past the ETag cache (403 `no_permission`; an organization whose SAML single sign-on has not authorized the token is 403 `sso_required`, never `no_permission`); a live re-read of every target (409 `plan_moved` naming each field; the plan is marked stale); the workspace write slot, held per apply attempt (`<plan_id>/<uuid>`), with the pending state and the hourly cap checked again inside it (409, 429); then each write once with the acting token, where a refused token, a spent rate limit, an SSO requirement or no network fails the rest without a call, while GitHub refusing one item (a 403 that is not a rate limit, or a 422) is that item's own `github_refused` and the rest are still tried. The hourly cap at create only adds a warning to the plan; the refusal is at apply, and refused applies count toward the hour like applied ones (`countOps` counts `refused` rows). A login holds at most 50 pending, unexpired plans (`MAX_PENDING_PLANS`, `core/src/plan-ops.ts`): the next create is refused before any GitHub read with 429 `cap_exceeded` and `retry_after_s` set to the soonest expiry, so a shared bring-your-own-token core cannot be flooded.
- A re-run of a `workflow_dispatch` or `repository_dispatch` run is that dispatch again, so the create reads the run's workflow file at its `head_sha` (`GET /repos/{owner}/{repo}/contents/{path}?ref=`) and the engine's lane check (`laneRerunRefusal`) skips the item with `lane_refused` when the file calls a Claude lane, whatever the file is named. When the file cannot be read, a `claude-*` file name is refused and any other name is planned with a warning (`laneRerunNote`) in `plan.warnings`.
- `run.rerun_failed` plans only a run GitHub re-runs (`rerunRefusal` in `engine/src/actions/runs.ts`): a `failure`, `cancelled` or `timed_out` run created within 30 days (`RERUN_WINDOW_DAYS`). The age is judged by GitHub's own clock, the `Date` header on the create's live read of the run (`core/src/run-reads.ts`), never the host's; an answer without one (the demo recordings, a browser, where CORS hides `Date`) leaves the age to GitHub. A `startup_failure` run is skipped (no job ran, so there is no failed job to re-run; a full re-run is `run.rerun_all`, P2), where the hub re-runs it in full. The web offers the button by the same rule over `RunList.as_of`.
- `PlanItem` and `AuditRow` carry an optional `number`, the number a person knows the target by (a run's `#411`); the key, `target.id` and the URL stay id-based, and the descriptions name both (`run #411 (id 90008)`).
- The status for each refusal: `bad_request` 400 (also for a body over 256 KB, 413, and a wrong media type, 415); `confirm_required` 400; `unauthorized` 401; `forbidden` (Origin) 403; `no_permission` (the live push re-check) 403; `sso_required` 403; `lane_refused` 403; `not_found` 404; `plan_moved` 409 with `moved[]` naming each field; `plan_not_pending` 409; `write_slot_busy` 409; `text_mismatch` 409; `plan_expired` 410; `misdirected` (Host) 421; `github_refused` 422 (an apply item's own result, never a whole answer); `cap_exceeded` and `rate_limited` 429 with `retry_after_s`; `github_error` 502; `unavailable` 503. GitHub errors map to: 401 `unauthorized`; a 403, or a 404, with `X-GitHub-SSO: required` to 403 `sso_required` with `error.sso { url, organization }` (GitHub's own authorization link, kept only on the GitHub web host); 403 `forbidden` (during an apply an item's 403 or 422 is that item's own `github_refused`, audited as `refused`, and the rest are still tried; `no_permission` is only the live push re-check); 404 `not_found`; rate limits 429 `rate_limited` with `retry_after_s` (60 when GitHub names none); 422 to 400 `bad_request`; 409 `conflict`; server, network and GraphQL failures 502 `github_error`; a spent request budget 503 `unavailable`. The message is the core's own wording plus the method and path, never GitHub's text; `error.github` carries `{ status, kind, documentation_url }`. `plan_not_yours` stays in the `ErrorCode` enum for compatibility but is never answered: another login's plan is `not_found`.
- Each attempted operation writes one `AuditRow` (`outcome` `ok` or `failed`; `no_permission` and `plan_moved` refusals and an item GitHub refused (`github_refused`) are audited as `refused`) with `via`, `status` (GitHub's HTTP status) and `error` (an `ErrorCode`, never GitHub's text).
- `confirm: true` is a guard against an accidental apply, not proof that a person confirmed: the API applies for any caller holding a credential that could make the same write on GitHub anyway. The person-confirms guarantee lives in the surfaces githubai ships (only `ConfirmPlan.tsx` sends `confirm: true` in the web UI, the VS Code bridge strips a webview's `confirm` and asks with a native modal, MCP has no apply tool), and constitution I2 and I3 say so.

### The VS Code bridge

Webview to host: `BridgeRequest { type: "githubai.request", id, method: GET|POST, path, headers?, body? }` and `BridgePlatformRequest { type: "githubai.platform", id, op: openExternal|copy, url?, text? }` (`BridgeInboundSchema` parses both). Host to webview: `BridgeOutboundSchema`, one of `githubai.response { id, status, headers, body }`, `githubai.platform.result { id, ok, error? }` and `githubai.event { event: refresh|session-changed }`. No message type carries a token; the host strips any `confirm` from an apply body and asks with a modal before it sets `confirm: true` itself.

What `vscode/src/bridge.ts` allows, kept narrow on purpose:

- GET anywhere under `/api/v1/`; POST only to `/api/v1/plans` and `/api/v1/plans/{id}/apply` (`PLAN_CREATE`, `PLAN_APPLY`). A later write route needs a row there. Paths with `%`, `.`, `..`, empty segments, white space or a fragment are refused.
- Request headers forwarded: `content-type`, `accept`, `if-none-match`; the core records every request that arrives through the bridge as `via: vscode`, whatever headers it carries. Response headers returned: `content-type`, `etag`, `retry-after`, `cache-control`.
- Refusals: a refused path 403 `forbidden`; a malformed message or a non-object body 400; a body over 256 KB 413; a dismissed modal 400 `confirm_required` ("Not applied: the plan was not confirmed in VS Code, and nothing was written to GitHub."), which the web's `ConfirmPlan` shows as a cancellation and lets the person apply again. An apply whose plan cannot be read returns the core's refusal without asking.
- "Improve this page" (`web/src/components/Feedback.tsx`) opens its prefilled issue through the `openExternal` platform request. The bridge still accepts the vendored widget's `{ type: "fleet-feedback:file", issue }` and opens it the same way, but the web no longer mounts that widget (it reads the page address and the console log), so nothing sends it today. Any `githubai.event` makes the web refetch every query.
- The panel's HTML (`vscode/src/webview.ts`) loads `webview.js`, `webview.css` and the feedback widget's scripts by name from `dist/webview` under a `<base>`, with `data-route` on `#root` for the page to open. Its CSP: `default-src 'none'; connect-src 'none'; script-src 'nonce-…'; style-src ${cspSource} 'unsafe-inline'; img-src ${cspSource} data: https://avatars.githubusercontent.com; font-src ${cspSource}; frame-src 'none'; object-src 'none'; form-action 'none'; base-uri ${cspSource}`. Inline styles are allowed because sonner, Radix's scroll lock and the feedback widget's shadow root add `<style>` elements at run time that cannot carry a nonce (with the stricter `style-src` the panel logs a CSP error for each, checked in Chromium); it admits no script and no new destination (ADR 0008).
- `vscode/test/webview.browser.test.ts` (`npm run e2e -w vscode`) loads that HTML in Chromium against the extension with the demo recordings and checks the pages render with no console error, no message carries a credential, a dismissed modal writes nothing and a confirmed one writes once.

## The policy: `engine/src/policy.ts`

```ts
export const CAPS: { planOps: 50; hourlyOps: 200; planTtlS: 900 };
export const PolicySchema: z.ZodObject<…>;            // id "Policy", schema "githubai.policy/v1"
export type Policy = z.infer<typeof PolicySchema>;
export const DEFAULT_POLICY: Policy;
export const DEFAULT_HARNESS_PATHS: readonly string[];
export type PolicyInput = { [K in keyof Omit<Policy, "schema">]?: Partial<Policy[K]> };
export function policyOf(input?: PolicyInput | null, base?: Policy): Policy;   // throws ZodError when invalid
```

Sections: `markers { namespace, maintainer_names }`, `gate { labels, hold_labels, paths, repo_paths, release_heads, never_merge }`, `readiness { hold_labels, reviewed_loops }`, `trust { people, bots, dependabot }`, `auto_merge { label, methods, private_repos, default_branch_only }` (which pull requests the repository's own auto-merge lane may take: the lane's label, which stands in for a trusted author as in the lane, the merge methods it may use, empty for any the repository allows, private repositories and the default branch; defaults `claude:auto-merge`, any method, private repositories allowed, any branch), `prs { ttl_s, budget_s, detail_batch, concurrency, batch_min_repos, draft_stale_days, rerun_wait_s, harness_paths, harness_heads }`, `standing { enabled, actions, per_hour }`, `caps { plan_ops, hourly_ops, plan_ttl_s }`. There is no merge or close switch.

Defaults (rebuild plan § 3): gate labels none; hold labels `do-not-merge`, `blocked`, `claude:needs-human` (for the gate and for readiness); gated paths `(^|/)\.github/workflows/`; release heads `release-please--`; trusted bots `dependabot[bot]`, `renovate[bot]`; marker namespace `githubai`; standing approval off; caps 50, 200 and 900 s. Path and head patterns are JavaScript regular expression sources matched case-insensitively (the hub close-out's form), so the hub-policy parity fixture can state the hub's rules exactly; a source that does not compile is refused. `policyOf` merges section by section and replaces lists, except that `gate.paths`, `gate.labels`, `gate.hold_labels` and `readiness.hold_labels` only grow (as the hub's built-in gate labels cannot be switched off) and an empty `gate.release_heads` keeps the base; it refuses caps above `CAPS`. `standing.enabled` is `z.literal(false)` (constitution I3: agents never apply), and the default `standing.actions` is the reversible list. The NWO pattern (`NWO_PATTERN` in `schemas/common.ts`, equal to `validate.ts`'s `NWO_RX`) refuses a repository name of `.` or `..`; its owner half and `LOGIN_PATTERN` are `LOGIN_SOURCE`, GitHub's rule for a login: letters, digits and hyphens, not starting with a hyphen, at most 39 characters, with one optional underscore and letters-and-digits suffix, the shortcode of an Enterprise Managed User (`mona-cat_octo`, `octo_admin`).

## The GitHub client: `github/src/types.ts`

```ts
export type TokenProvider = () => Promise<string | null>;
export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
export type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
export type RateInfo = RateLimit;          // { resource, limit, remaining, used, reset } from the engine

export interface GithubClient {
  readonly apiUrl: string;                 // https://api.github.com or https://<ghes>/api/v3
  readonly webUrl: string;                 // https://github.com or https://<ghes>
  rest<T = unknown>(method: HttpMethod, path: string, opts?: RestOptions): Promise<GithubResponse<T>>;
  paginate<T = unknown>(path: string, opts?: PaginateOptions): Promise<PageResult<T>>;
  graphql<T = unknown>(query: string, variables?: Record<string, unknown>, opts?: GraphqlOptions): Promise<GraphqlResult<T>>;
  rate(resource?: string): RateInfo | null;
  budget(): BudgetSnapshot;
}

export interface RestOptions { query?; body?; etag?: boolean | string; headers?; okStatuses?: readonly number[]; signal? }
export interface GithubResponse<T> { status; data: T; etag: string | null; fromCache: boolean; rate: RateInfo | null; headers: Record<string, string> }
export interface PaginateOptions { query?; perPage?; maxPages?; maxItems?; itemsKey?: string; keep?: (item) => boolean; headers?; signal? }
export interface PageResult<T> { items: T[]; truncated: boolean; pages: number; totalCount: number | null; ssoPartial?: string[]; date?: string }
export interface GraphqlOptions { strict?; signal?; timeoutMs? }   // timeoutMs only ever shortens the client's limit
export interface GraphqlResult<T> { data: T; errors: GraphqlErrorItem[]; rate: RateInfo | null; sso?: SsoNotice }
export interface BudgetSnapshot { requests; graphqlPoints; cacheHits; refused; maxRequests: number | null }
export interface GithubClientOptions { tokenProvider; fetch?; apiUrl?; webUrl?; maxRequests?; userAgent?; sleep?;
  cache?: EtagCache; timeoutMs?; retries?; maxRetryWaitS?; now? }     // added by the github builder
export interface EtagCache { get(key): CachedResponse | undefined; set(key, value): void; … }   // bounded LRU

export type GithubErrorKind = "unauthorized" | "forbidden" | "not_found" | "rate_limited" | "secondary_rate_limited"
  | "validation" | "conflict" | "server" | "network" | "graphql" | "budget" | "sso_required";
export class GithubError extends Error {   // name "GithubError"
  readonly status: number;                 // GitHub's HTTP status; 0 for a network failure or a refused budget
  readonly kind: GithubErrorKind; readonly method: string; readonly path: string;   // path without query; never a token
  readonly retryAfterS: number | null; readonly rate: RateInfo | null; readonly documentationUrl: string | null;
  readonly graphqlErrors: GraphqlErrorItem[]; readonly sso: SsoRequirement | null;   // { url, organization } for sso_required
  get rateLimited(): boolean; get permission(): boolean; get notFound(): boolean;
  constructor(init: GithubErrorInit);
}
export function isGithubError(value: unknown): value is GithubError;   // matches across bundle copies
```

The class lives in `types.ts` so every package can match on it; `errors.ts` adds the constructors from a `Response` and re-exports it. `github/src/index.ts` also exports `createGithubClient(opts)`, `createEtagCache(maxEntries?)` (one cache can serve many clients: a BYOT host shares one across per-token clients), `tokenKind(token)` (the engine's `TokenKind`: `classic`, `fine-grained`, `oauth`, `app-user`, `installation`, `unknown`), `tokenDigest`, `sha256Hex`, `scrubTokens`, `githubUrls(base)` and `ghPath` (encodes each path value and refuses `.` and `..`), the GraphQL helpers `graphqlPages` (a port of the hub's `search_all`, with a caller's time share `left()`, a resume cursor `after` and `offset`, and the `next` cursor of a read it stopped) and `inHalves` (of `read_details`), `ssoOf(headers, webUrl)` (GitHub's `X-GitHub-SSO`), the PR queue's documents `PR_SEARCH_QUERY`, `prDetailQuery({ gateLabel? })`, `prByNumberQuery()` and `workspacePrSearch(login, kind)` (any GitHub login, an Enterprise Managed User's `_shortcode` included, by the engine's `LOGIN_PATTERN`), and the fixtures: `fixtureClient(recordings, opts?)` (the real client over a fake fetch) and `demoClient()`, `demoRecordings()` and `DEMO` (the fictional `acme` world on `github.example`, documented in `github/fixtures/demo/README.md`). The ETag cache is keyed by a SHA-256 of the token, never the token. A provider that answers null makes anonymous requests; it does not throw. Keep demo imports out of the webview and browser bundles (the package is `sideEffects: false`, so an unused demo import costs nothing).

## The core: `core/src/types.ts` and `core/src/app.ts`

```ts
export interface CoreDeps {
  github: (token: string | null) => GithubClient;   // one client per token digest; the fixture client in demo
  tokenProvider: TokenProvider;                      // the host's own token; BYOT hosts answer null
  tokenSource?: () => TokenSource | null;            // "GH_TOKEN" | "GITHUB_TOKEN" | "GH_ENTERPRISE_TOKEN" | "GITHUB_ENTERPRISE_TOKEN" | "gh" | "vscode" | "request" | "demo"
  store: Store;
  audit?: AuditSink;
  policy: PolicySource;                              // (workspace) => Policy | Promise<Policy>; P0 hosts answer DEFAULT_POLICY
  now: () => Date;
  mode: Mode;                                        // "local" | "byot" | "demo" | "vscode"
  version: string;
  guards: GuardConfig;
  log?: Logger;
  dataDir?: string | null;
}

export interface GuardConfig { allowedHosts: string[]; launchToken?: string; accessKey?: string; allowedOrigins?: string[] }

export interface Store {                              // the domain store the core calls: no token, no GitHub text
  readonly kind: string;                             // "memory" | "sqlite" | "d1"
  putPlan(plan: Plan): Promise<void>;
  getPlan(planId: string): Promise<Plan | null>;
  listPlans(filter: PlanFilter): Promise<Plan[]>;    // PlanFilter { login (required), workspace?, state?, limit? }
  acquireWriteSlot(workspace: string, holderId: string, nowMs: number, ttlMs: number): Promise<boolean>;
  releaseWriteSlot(workspace: string, holderId: string): Promise<void>;
  countOps(workspace: string, sinceIso: string): Promise<number>;
  appendAudit(rows: readonly AuditRow[]): Promise<void>;
  listAudit(filter: AuditFilter): Promise<AuditRow[]>;   // AuditFilter { login?, workspace?, before?, limit? }
  prune?(cutoffIso: string): Promise<void>;
  health(): Promise<{ plans: number; audit: number }>;
}

export interface SqlDatabase { prepare(sql: string): SqlStatement; batch?(statements: SqlStatement[]): Promise<SqlRunResult[]> }
export interface SqlStatement {                       // Cloudflare D1's shape (app/relay/src/store.js:45-48)
  bind(...values: SqlValue[]): SqlStatement;          // SqlValue = string | number | null
  run(): Promise<SqlRunResult>;
  first<T = Record<string, SqlValue>>(column?: string): Promise<T | null>;
  all<T = Record<string, SqlValue>>(): Promise<{ results: T[] }>;
}
export interface AuditSink { write(rows: readonly AuditRow[]): Promise<void> }
export interface Logger { debug(m, f?); info(m, f?); warn(m, f?); error(m, f?) }

export function createApp(deps: CoreDeps): OpenAPIHono<…>;   // every route chained, so AppType types them for hc
export type AppType = ReturnType<typeof createApp>;
```

`core/src/index.ts` also exports `memoryStore(opts?)` (bounded: 2,000 plans and 50,000 audit rows; `countOps` counts applied, failed and refused rows; returns copies; the per-login cap on pending plans is the create's, `MAX_PENDING_PLANS`), `jsonlAuditSink(writer)` (the writer gets whole lines ending in `\n`; the host appends them to a 0600 file) and `parseAuditJsonl` (to reload one), `redact`, `redactingLogger`, `hostAllowed`, `keyMatches`, `originRefusal`, `pagePolicy`, `API_CSP`, `SECURE_HEADERS`, `CoreError`, `errorBody`, `OPENAPI_PATH`, `openApiDocument` and `MAX_BODY_BYTES` (256 KB). Each app `createApp` makes keeps one set of PR queue caches (`queueCaches()` in `core/src/queue.ts`): detail records and searches, both in memory only and keyed by the token's digest, so two people on one core never share a read; a search is kept a minute from the last page it read (`SEARCH_TTL_MS`, at most 200), a detail until the cache evicts it (at most 3,000), current while its pull request's `updatedAt` is unchanged and `policy.prs.ttl_s` has not passed, and counted as stale otherwise until it is read again.

The guards, in order: the secure headers and the CSP on every response, refusals included (`/api` answers get `API_CSP`, `default-src 'none'`, and `Cache-Control: no-store`; pages get `pagePolicy()`: `script-src 'self'`, `style-src 'self' 'unsafe-inline'`, `img-src 'self' data:` plus GitHub's avatar host, `connect-src 'self'`, `frame-ancestors 'none'`, `object-src 'none'`, `base-uri 'none'`; `SECURE_HEADERS` include `Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=()`, with no retired feature such as `interest-cohort`); the Host allowlist (421), read from `deps.guards` on every request so a host can fill in its port after binding, where `host:port` matches exactly, a bare name matches only with no port and `name:*` matches any port, and whose answer names the refused host (stripped to host characters) with both fixes, `--allowed-host` and `GITHUBAI_ALLOWED_HOSTS`; the Origin check on writes (403, also for a `null` origin and `Sec-Fetch-Site: cross-site`), before the key, so a cross-origin POST without a key gets 403; then under `/api` the `x-githubai-key` launch token or access key (401, compared in constant time over SHA-256 digests) and the body limit (413); then identity under `/api/v1`. Identity: BYOT uses only the request's bearer; local and vscode use the host's provider and ignore a request's `Authorization`; demo uses no token; a provider that throws counts as no token; the login is cached 5 minutes under the token's SHA-256; `via` is set here from how the request authenticated (`vscode` in vscode mode, `bearer` for a BYOT bearer, `key` for the launch token or access key, `demo` in demo mode), and `x-githubai-via` is never read for it. `GET /api/v1/session` answers 200 in BYOT before a token is connected (`connected: false`, `capabilities.connect: true`).

The store has two layers, as the relay's `app/relay/src/store.js` does: the `Store` holds every statement behind domain methods; `memoryStore()` implements it in plain JavaScript (P0, and VS Code's default), and a SQL store implements it over a D1-shaped `SqlDatabase` that `node:sqlite` (P2, in the CLI host) or D1 provides. The core never imports `node:`; a host that writes files (the JSONL `AuditSink`, `server.json`) does it on its side.

For `hc<AppType>` to type every route, the core builder registers routes by chaining onto the app `createApp` returns (or with `app.route()` of chained sub-apps) and returns the chained value. The web client then calls `hc<AppType>(base, { fetch })`, which the contract test in `core/test/contract.test.ts` exercises with no socket, the way the VS Code host and a tab will.

## The web types: `web/src/api/types.ts`

Re-exports, type-only, every document type from `@bamr87/githubai-engine` and `AppType` from `@bamr87/githubai-core`. It adds no shape of its own; a page that needs a new field asks the engine builder for it.

## The CLI host: `cli/src/`

- **Modes.** A loopback bind (the default 127.0.0.1) runs local mode with a per-launch key, printed in the URL fragment (`http://127.0.0.1:4400/#key=…`) and kept by the web in `sessionStorage`. A network bind runs bring-your-own-token mode; with the API host's token variable in the environment (`GH_TOKEN` or `GITHUB_TOKEN` for github.com, `GH_ENTERPRISE_TOKEN` or `GITHUB_ENTERPRISE_TOKEN` for any other host) it runs local mode instead, which exits 2 unless `GITHUBAI_ACCESS_KEY` (16 characters or more, never echoed) is set. A `gh` login alone does not make a network bind local. Demo binds anywhere. Demo and BYOT ask for no key unless `GITHUBAI_ACCESS_KEY` is set, and then every mode asks for it.
- **Host allowlist.** `127.0.0.1`, `localhost` and `[::1]` on any port (so a Docker port map works), the bound address, every non-link-local interface address on a wildcard bind, and the entries of the repeatable `--allowed-host <host[:port]>` and of `GITHUBAI_ALLOWED_HOSTS` (comma-separated; a bare name also gets `name:*`). The 421 answer names both. A server or a TLS proxy in front of the container needs its public name here (`-e GITHUBAI_ALLOWED_HOSTS=githubai.example.com`), and the proxy must pass the browser's `Host` through, because the Origin check compares against it.
- **Tokens.** For github.com, `GH_TOKEN`, then `GITHUB_TOKEN`; for a GitHub Enterprise Server `--api-url`, `GH_ENTERPRISE_TOKEN`, then `GITHUB_ENTERPRISE_TOKEN` (never `GH_TOKEN` or `GITHUB_TOKEN`, which are github.com credentials); then `gh auth token --hostname <host>` through `execFile` (no shell, 10 s, stdin closed, the token variables removed from its environment), cached 60 s. An `http://` API URL is refused unless its host is loopback.
- **Files.** With `--data DIR`: `audit.jsonl` (0600, reloaded at start, no rotation yet) and `server.json` (0600, `schema: githubai.server/v1`: pid, port, the base URL without the key, mode and version; never the launch key, the access key or a GitHub token), removed by the run that wrote it on SIGINT or SIGTERM. On Windows a file mode sets only the read-only attribute, so both files take the data directory's access list (docs/DATA-HANDLING.md).
- **Public flags and variables** (add-only from 1.0, constitution I11): `serve [--demo] [--host] [--port] [--mode local|byot|demo] [--data] [--open] [--check] [--api-url] [--allowed-host]… [--verbose]`, `doctor [--demo] [--json] [--data] [--api-url]`, `version [--json]`; `GH_TOKEN`, `GITHUB_TOKEN`, `GH_ENTERPRISE_TOKEN`, `GITHUB_ENTERPRISE_TOKEN`, `GITHUBAI_ACCESS_KEY`, `GITHUBAI_API_URL`, `GITHUBAI_ALLOWED_HOSTS`. Exit codes: 0 done, 1 failed, 2 usage or a refused configuration.
- **Bundle.** `cli/build.mjs` writes `dist/githubai.mjs` (esbuild, not minified) with the web UI beside it, `dist/package.json` (named `githubai`, `dependencies: {}`) and `THIRD_PARTY_NOTICES.txt`; it fails when the manifest would declare a dependency, when the metafile shows a run-time import other than a Node built-in, or when the web UI is not built.

## Running each package's checks

From `packages/`:

| Package | Tests | Typecheck |
| --- | --- | --- |
| all | `npm test` | `npm run typecheck` (`tsc -b`) |
| engine | `npm test -w engine` (or `npx vitest run --project engine`) | `npx tsc -b engine engine/test` |
| github | `npm test -w github` | `npx tsc -b github github/test` |
| core | `npm test -w core` | `npx tsc -b core core/test` |
| cli | `npm test -w cli` | `npx tsc -b cli` |
| web | `npm test -w web`, `npm run e2e -w web` (Playwright and axe against `serve --demo`) | `npx tsc -b web web/tsconfig.node.json` |
| vscode | `npm test -w vscode`, `npm run e2e -w vscode` (the panel in Chromium) | `npx tsc -b vscode` |

`npm run lint` (Biome) covers every package; `npm run format` writes its fixes. `npm run test:coverage` adds coverage and fails when the engine's line coverage drops under 90 % (NFR13). `npm run e2e` runs both browser suites after `npm run build` and `npx playwright install chromium`.

## Version notes

Every dependency is at its current latest as a caret floor, with the lockfile committed. What the current majors require:

- **npm workspaces refuse two packages with one name.** The extension's manifest must be named `githubai` (its id is `bamr87.githubai`), so the CLI's workspace package is `@bamr87/githubai-cli`. `cli/build.mjs` writes the published manifest, `cli/dist/package.json`, with `"name": "githubai"`, the `bin`, `engines` and `dependencies: {}`, and the release publishes `packages/cli/dist`. Both workspace packages are `private: true`, so a stray `npm publish -w` publishes neither.
- **TypeScript 7** is the native compiler (`typescript@7`, the `tsc` binary carries its own libs). `tsc -b` with composite project references works; `types` defaults to none, so each project names the globals it may use. There is no `lib/*.d.ts` on disk to read.
- **zod 4 with @hono/zod-openapi 1.6** (and @asteasolutions/zod-to-openapi 9): import `z` from `"zod"` in the engine and name components with zod's own `.meta({ id })`; no `extendZodWithOpenApi` and no Hono import is needed there. The core uses `createRoute` and `OpenAPIHono` from `@hono/zod-openapi`; `getOpenAPI31Document` emits the components (checked by `core/test/contract.test.ts`, including an exhaustive `z.record(enum, …)`). zod 4 spellings: `z.record(key, value)` takes two arguments and an enum key is exhaustive; prefer `z.strictObject` and `z.looseObject` to the deprecated `.strict()` and `.passthrough()`. `.meta({ id })` registers in zod's global registry, which accepts a duplicate id silently (checked on 4.6.7), so keep ids unique by hand: two schemas with one id would collide as one OpenAPI component.
- **Vitest 5** has no workspace file: `vitest.config.ts` lists the projects under `test.projects`, and each package's own `vitest.config.ts` (`defineProject`) sets its name, `include` and environment. That file is the package builder's: the web builder adds setup files and jest-dom there, the VS Code builder aliases `vscode` to a mock there. `@testing-library/jest-dom@8` needs Vitest 5 (`import "@testing-library/jest-dom/vitest"`).
- **Biome 2.6** uses `"preset": "recommended"` (the old `recommended: true` is deprecated) and formats `package.json` with arrays expanded. `css.parser.tailwindDirectives` is on, so Tailwind v4 CSS lints. `noConsole` is an error outside `cli/` and the build scripts (`console.error` and `console.warn` are allowed).
- **Tailwind v4** needs no `tailwind.config.js` or PostCSS: add `tailwindcss()` from `@tailwindcss/vite` beside `react()` in `vite.config.ts`, start the CSS with `@import "tailwindcss";` and `@import "tw-animate-css";` (the v4 replacement for `tailwindcss-animate`), declare the role variables on `:root` and `.dark`, map them with `@theme inline { --color-<role>: var(--<role>); }`, and declare dark mode with `@custom-variant dark (&:where(.dark, .dark *));`. A probe build with React 19.3, React Router 8, TanStack Query 5, TanStack Table 9, cmdk, sonner, lucide and Radix built and typechecked against this lockfile. shadcn's `sonner.tsx` imports `next-themes`, which is not installed: read the theme from the shell instead.
- **TanStack Table 9** replaced `useReactTable`: `const features = tableFeatures({ rowSortingFeature, sortedRowModel: createSortedRowModel(), sortFns: { alphanumeric: sortFn_alphanumeric } })`, then `useTable({ features, columns, data })` (checked). The v8 API the hub's `DataTable.tsx` uses is under `@tanstack/react-table/legacy` (`useLegacyTable`, `getCoreRowModel`, `getSortedRowModel`).
- **React Router 8** is imported from `"react-router"`; `react-router-dom` is not installed.
- **Node floors.** The product runs on Node 22.13 or newer, so `@types/node` stays on the 22 line (a newer major would type APIs Node 22 lacks). Some dev tools want more: React Router 8 declares Node 22.22 or newer and jsdom 31 Node 22.22.2 or 24.15; npm only warns, and CI runs the tests on Node 24. The `product-os` matrix only builds and serves, which needs neither at run time.
- **VS Code.** `@types/vscode` stays at `~1.101.0` because `vsce` refuses types newer than `engines.vscode`. `vscode/package.json` is `"type": "module"` with `main: ./dist/extension.cjs`, so the bundle is CommonJS by its extension. `vsce ls` accepts the manifest; `vsce package` needs the extension's `README.md`, `LICENSE` (a copy of the repository's, kept in step with it) and `.vscodeignore`, which ships only `dist/`, those two files and the manifest.
- **npm 11.19 holds install scripts** behind its `allowScripts` list: `esbuild`'s and `@vscode/vsce-sign`'s postinstall did not run when the lockfile was made. esbuild works without it (checked: `npx esbuild --version` answers 0.28.2 from its platform package), and vsce-sign is needed only to sign a vsix, so nothing in the build depends on either script.
