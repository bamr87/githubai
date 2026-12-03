# githubai Product Requirements Document (v2)

> What githubai must do: the problem, its users, the surfaces, every functional and non-functional requirement with a stable id, the public API, the milestones and what is out of scope.

This PRD replaces the v1 PRD wholesale ([docs/history/v1/PRD.md](history/v1/PRD.md)); requirement ids start again at FR1 and NFR1, and v1's ids (MR1 and the § 1 stories) are retired, never reused. Why: [ADR 0007](adr/0007-rebuild-one-engine-every-surface.md). The rules every requirement must respect: [constitution v2](constitution.md) § 2.

## 0. Why

**Problem.** GitHub is where software is planned, written, reviewed, merged and released, but working across many repositories and organizations means many tabs, no single view of what waits on whom, and writes that are easy to fire by mistake. AI now helps at every stage, yet it arrives as separate tools, each with its own runtime and its own copy of the user's credentials. The bamr87 Harness Console solved this for one owner, and only for that owner: its GitHub logic is welded to one fleet's registry and rules.

**North star.** Everything you do on GitHub, from any tool you work in, with AI where it helps and a person where it matters.

**Key focus indicators.**

- Weekly active workspaces that applied at least one plan.
- The share of a workspace's open pull requests moved forward (made ready, re-run, labelled, answered) from a githubai surface or lane rather than by hand on github.com.
- Median time from a failed check to green on pull requests a githubai surface touched.

**Why now.** The maintainer asked for it on 2026-12-02. The console proved the read models and the plan-and-confirm safety story in daily use. Nobody depends on githubai's v1 surface (no adopters of its workflows, actions or config; the relay was never deployed), so the rebuild breaks nothing.

## 1. Users

- **Maintainer.** Owns repositories, decides what merges, wants one queue of what waits on them across every org, and wants AI to do the routine work behind labels they apply.
- **Contributor.** Works in an editor and a terminal, wants their pull requests' state, failing checks and review threads where they already are, and hands work to their own Claude Code.
- **Organization owner.** Installs githubai for an org, narrows what automation may touch from one policy file in the org's own `.github` repository, and wants no credential or code held by a third party.
- **Self-hoster.** Runs the core for a team on a laptop, a NAS, a VM or a container platform.
- **AI agent as a tool user.** Claude Code, VS Code agent mode, Cursor or JetBrains AI calling githubai's MCP tools to read and to propose plans a person applies.

## 2. Surfaces

All of them run the same core (constitution I8), so a capability lands once and reaches every surface.

| Surface | What it is | Required by | First phase |
| --- | --- | --- | --- |
| **Hostable core** | `githubai serve` on macOS, Linux or Windows (Node ≥ 22.13, `npx githubai@<version>`), and `ghcr.io/bamr87/githubai` on any OCI runtime; modes local, bring-your-own-token, demo, hosted | Message 3 | P0 |
| **Web app** | The React UI the core serves at `/`; installable as a PWA window | Message 3 | P0 |
| **VS Code extension** | `bamr87.githubai` on the Marketplace and Open VSX: the core in-process on the editor's GitHub session, the same UI in a webview, native trees, a status bar item and native confirms | Message 3 | P0 skeleton, P1 complete |
| **Browser-direct build** | The web app with the core running in the tab against api.github.com, served from a dedicated static origin | Mode of the web app | P1 |
| **CLI** | `githubai <command> [--json] [--server URL]` | Message 2 (any OS, any IDE) | P0 (`serve`, `doctor`), P1 |
| **MCP** | `githubai mcp` (stdio) for any MCP client | Message 2 (AI across the SDLC) | P1 |
| **GitHub itself** | The reusable `claude-*.yml` lanes, the installer and profiles (kept), and from P4 the githubai Apps | v1, kept | P0 (kept), P4 (Apps) |

## 3. AI across the SDLC, stage by surface

githubai calls no model (constitution I5). AI runs in the repository's Actions lanes or in the user's own agent; githubai puts each lever in front of a person as a plan they confirm. A dash marks a cell left empty on purpose.

| Stage | Web app | VS Code | CLI and MCP (the user's agent) | Actions lanes |
| --- | --- | --- | --- | --- |
| **Plan and triage** | Triage verdict and labels on issue rows (P1); "Re-triage" as a fixed-template `@claude` comment plan (P2); Projects board and PM-lane plans to apply (P5) | Issues in the panel; hand-off of an issue to the user's Claude Code (P1) | `decision_queue`, `issue_thread`, `brief` tools (P1); `project_items` (P5) | `claude-triage.yml` (kept); `claude-pm.yml` writes Projects plans, never applies (P5) |
| **Code** | "Implement with Claude" = `claude:implement` label plan (P2) | "Hand to my Claude Code" opens a terminal running the user's `claude` with githubai's MCP attached and only `owner/repo#n` in the prompt (P1); label plan (P2) | `githubai handoff owner/repo#n` (P1) | `claude-implement.yml` behind its label (kept); never dispatched directly by githubai |
| **Review** | PR detail shows the AI review marker and whether it covers the head commit (P1); "Request AI review" = `claude:review` label plan (P2) | PRs waiting on me tree; hand-off for a review (P1) | `pr_detail`, `brief` (P1) | `claude-review.yml` (kept) |
| **Test and CI** | Runs view and "Re-run failed" plan (P0); failure classes including the Claude-lane causes, with fix hints (P3); "Ask Claude" fixed-template `@claude` comment naming the run id (P2) | Status bar: the current branch's latest run (P1); "Fix CI with my Claude Code" hand-off with the run id (P1) | `runs_list`, `run_log` (P1); `run_health` (P3) | `claude.yml` answers `@claude` (kept) |
| **Merge** | PR queue: readiness, gate and who moves next (P0); "Auto-merge lane" = `claude:auto-merge` label plan (P2); githubai merging by itself: — (not built in 1.0) | PRs waiting on me, with readiness (P1) | `pr_queue` (P1) | `claude-auto-merge.yml`: structured verdict, low risk only, waits on required checks (kept) |
| **Release** | Typed `workflow_dispatch` of `claude-release.yml` prepare mode with spend-aware confirm text (P1); pushing a tag: — (stays a human act on github.com or git) | Same form in the panel (P1) | `githubai dispatch` plan, applied at a TTY (P1) | `claude-release.yml` (kept) |
| **Operate and maintain** | Lane kill switches as variable plans (P3); lanes panel graded against the lane standard and "Adopt githubai" PR (P4); repo health report (P5) | Same pages in the panel | `switches_list` (P3) | `claude-maintenance.yml` weekly (kept) |

## 4. Functional requirements

Phase tags say where each requirement first lands; the plan's acceptance criteria are the test of done.

### A. Identity, connection and workspaces

- **FR1 Sign-in on every surface.** The local core, CLI and MCP take a token from `GH_TOKEN` or `GITHUB_TOKEN` (github.com only), from `GH_ENTERPRISE_TOKEN` or `GITHUB_ENTERPRISE_TOKEN` (a GitHub Enterprise Server), or from `gh auth token --hostname <host>`, or from `githubai login` (the githubai Console App's device flow; P1). The container's bring-your-own-token mode takes a token per request, typed on the Connect page. VS Code uses the editor's GitHub session. The browser-direct build takes a pasted fine-grained token (P1). Hosted mode signs in through the Console App's web flow (P4). P0.
- **FR2 Connection status.** Login, token kind, granted scopes, remaining rate limit, mode and data directory, never the token itself, on the Home page, in `githubai doctor` and in the VS Code status bar tooltip. P0.
- **FR3 Workspaces.** A workspace is the signed-in user's account or one of their organizations (and from P4 a Console App installation); a switcher in the header selects it, and every list, queue and plan is scoped to it. P0.

### B. Repositories, issues and pull requests

- **FR4 Repository browser.** The repositories of a workspace the user can see, with live permission badges (admin, maintain, push, triage, read), filter and sort. P0.
- **FR5 Repository detail.** Tabs for issues, pull requests, Actions runs and workflows; labels from P2. P0.
- **FR6 Issue and pull request threads.** The body and comments rendered as sanitized Markdown, relative links resolved against the repository, remote images shown as links. P1.
- **FR7 Issue and pull request writes.** Create an issue, comment, close or reopen, add or remove labels, mark a pull request ready, all as plans. P2.

### C. Actions

- **FR8 Runs view.** Runs per repository, branch and status, with jobs and steps; a job's log tail as an append-only ANSI log from P1. P0.
- **FR9 Run controls.** Re-run failed jobs and cancel as plans (P0); re-run all (P2).
- **FR10 Typed workflow dispatch.** A form built from the workflow's declared `workflow_dispatch` inputs at the chosen ref, validated on the server (unknown inputs, invalid choices and malformed values refused before any GitHub call), applied as a plan; the lane denylist refuses the implement and auto-merge lanes; a `claude-*` lane's confirm text says the run spends that repository's Claude usage. P1.
- **FR11 Workflow enable and disable,** as plans. P3.
- **FR12 Workflow model and lint.** Every workflow in a workspace with its facts read from `@bamr87/fleet-engines` (by dependency) and a generic rule pack (permissions, timeout, concurrency, untrusted interpolation, bare push, pinning direction), with severities an org can override in its policy file. P3.
- **FR13 Run health and failure classes.** Each repository's recent failures classified (including the Claude-lane causes usage-limit, budget-cap, turn-limit and agent-error) with a fix hint per class and a capped failed-job log read; a repository that could not be read is shown as unknown, never green. P3.
- **FR14 Variables as switches.** Kill switches derived from each workflow's `vars.*_ENABLED` gate with its opt-in or opt-out reading, the live value, and flips as plans with read-back; an unreadable variable shows unknown, never off. Repository and organization variables. P3.
- **FR15 Variables and secrets presence audit.** Which declared variables and secrets exist, by name only. githubai never writes a secret. P3.
- **FR16 Schedules.** Every cron in a workspace on a calendar, hour collisions above a configurable cap, schedules GitHub disabled after inactivity, and each schedule's last run. P3.
- **FR17 Actions usage.** Job minutes per repository and workflow, and organization billing where the token may read it; "not readable" is shown as such, never as zero. P3.

### D. Pull requests and decisions

- **FR18 PR queue.** Every open pull request in a workspace in one view: superseded check runs collapsed, a checks summary, readiness (ready, waiting, not ready, with its items), the gate verdict under the workspace policy, who moves next (maintainer, author, agent, CI), groups and filters. P0.
- **FR19 PR detail.** Checks, reviews, unresolved threads, task list progress, the AI review marker and whether it covers the head commit, with HTML comments stripped and text redacted. P1.
- **FR20 Decision index.** What waits on the maintainer in one call within a time budget: gated pull requests, questions awaiting an answer, failing pull requests, ready to merge, Dependabot updates; counts in the header and the VS Code tree. P1.
- **FR21 PR bulk plans.** Mark ready, update branch, re-run checks, comment, label, over up to 50 pull requests in one plan with a per-item before and after. Merge and close are not built in 1.0. P2.
- **FR22 Questions.** Ask the maintainer a question on an issue or pull request as a marker comment (`<!-- githubai:decision ... -->`) and record the answer the same way; open questions feed the decision index. P2.

### E. Projects and health

- **FR23 Projects v2 read.** A workspace's boards, items as a table or a status board, and the issue/PR graph they link. P5.
- **FR24 Projects write plans.** Allowlisted operations only (the console's `gh_projects_write.py` `ALLOWLIST` and `DENY_WORDS`), dragging a card stages a plan, applied after confirm. P5.
- **FR25 Repository health.** An attention ranking and a health report per repository (issue #111), including code-scanning and secret-scanning counts where readable. P5.

### F. Plans, jobs, audit and policy

- **FR26 The plan protocol.** Constitution I2 on every surface: `POST /api/v1/plans`, a preview with the server's own description of the effect, a confirm, `POST /api/v1/plans/{id}/apply`, refusal with 409 naming what moved, audit. P0.
- **FR27 Jobs.** Long or bulk work runs as a job with a streamed log, exclusive keys, one write slot per workspace, cancel, and `interrupted` after a restart; a job drawer in the web UI. P2.
- **FR28 Audit log.** Every applied operation listed with login, workspace, `via`, action, target, plan id and outcome (P0); export as JSONL and 90-day default retention (P2).
- **FR29 Workspace policy.** Gate and hold labels, protected paths, trusted authors and bots, the marker namespace and caps, read live from the org's `.github` repository (`.github/githubai-org.yml`, `console:` section) or, for a personal account, from the user's own `.github` repository or `~/.config/githubai/policy.yml`; defaults apply when none exists; edits are pull requests (P4). P2.

### G. AI across the SDLC

- **FR30 The Actions lanes.** The reusable `claude-triage`, `claude-implement`, `claude-review`, `claude-auto-merge`, `claude-maintenance`, `claude-release` and `claude.yml` workflows, `agent-handoff.yml`, `actions/load-config`, `actions/agent-identity`, the repo-type profiles and `setup/install.sh`, kept as they are. P0 (kept).
- **FR31 Lane controls.** "Implement with Claude", "Request AI review" and "Auto-merge lane" apply the matching `claude:*` label as the signed-in user, as plans; "Ask Claude" and "Re-triage" post fixed-template `@claude` comments that name only numbers. P2.
- **FR32 Hand to my Claude Code.** From VS Code or `githubai handoff`, open a terminal running the user's own `claude` with githubai's MCP server attached and a prompt carrying only `owner/repo#number` or a run id; githubai launches nothing else and calls no model. P1.
- **FR33 Brief.** A document (`GET /api/v1/brief/...` and the MCP `brief` tool) that gives an agent an issue, pull request or failed run's facts: numbers, links, failing checks, unresolved threads, with every piece of GitHub text wrapped as untrusted data. P1.
- **FR34 Lanes panel.** Per repository: which lanes are installed and at what ref, whether the Claude secret exists (by name), the resolved config, and a grade against githubai's lane standard (exact model, caps, OAuth only, kill switch, trusted-author gate, least privilege, timeout, off-the-hour cron). P4.
- **FR35 Adopt githubai.** A plan that opens a pull request adding the template stubs at a chosen ref, `githubai.yml` and `CLAUDE.md`, and applies the label taxonomy, identical to `setup/install.sh --dry-run` for the same profile; it tells the user to set `CLAUDE_CODE_OAUTH_TOKEN` and never writes it. P4.
- **FR36 Config view and editors.** The resolved config for a repository (`resolveConfig`, held equal to `load_config.py --print`), and editors for `githubai.yml` and `githubai-org.yml` whose saves are pull requests that keep comments. P4.
- **FR37 Projects PM lane.** `claude-pm.yml` (issue #134) runs in Actions with read tools and writes a Projects plan; the web UI lists it under pending plans for a person to apply. P5.

### H. Surfaces and hosting

- **FR38 Hostable core.** `githubai serve` with modes local (loopback, per-launch token), bring-your-own-token, demo and hosted (P4); `--data` for state; the container image. P0.
- **FR39 Web UI.** The shell: a sidebar generated from the route registry, a header with workspace switcher, login and rate chip, the ⌘K palette, keymap v1, light and dark themes, the "Improve this page" widget; the job drawer from P2; a PWA manifest from P1. P0.
- **FR40 VS Code extension.** The core in-process (default), a local core or a remote core; the UI in a webview panel (P0); trees for pull requests waiting on me, the current branch's runs and decisions, a status bar item, native modal confirms, MCP server registration (P1).
- **FR41 Browser-direct build.** The web app with the core running in the tab, a pasted token, and a CSP that allows connections only to the page's own origin and api.github.com. P1.
- **FR42 CLI.** `serve`, `doctor`, `version` (P0); reads, plans and applies with `--json` and `--server` (P1); more per phase (§ 6).
- **FR43 MCP server.** `githubai mcp` over stdio with read tools generated from the API's read operations, `plan_propose`, `plans_list` and `brief`, and no apply tool. P1.
- **FR44 Demo mode.** `--demo` serves the whole UI from recorded fixtures of a fictional organization, with no token and no network. P0.
- **FR45 Hosted mode.** Console App sign-in with a sealed 8-hour session, installations as workspaces (paginated), live permission checks, and tenant isolation of every store read. P4.
- **FR46 Webhook router.** The Router App's `/webhook`: signature check, deduplication, the routing gates the lanes apply, subtractive org policy, `repository_dispatch` into the repository's own lanes, one activity row per delivery, and an Activity page that answers "why didn't Claude run". P4.
- **FR47 Agent identity App.** The maintainer-owned bot identity of ADR 0006, kept; `githubai identity register|run` replaces its Python scripts. P0 (kept), P4.
- **FR48 CI consumer command.** `githubai pr row --repo R --pr N --json` and `githubai pr readiness`, and a single-file `githubai.mjs` with its sha256 on every release, so a workflow can run githubai without installing anything. P2.
- **FR49 Public snapshot.** A static, read-only build of a workspace's public repositories only. P5.
- **FR50 VS Code web extension.** The extension on vscode.dev and github.dev. P5.
- **FR51 Shared packages.** `@bamr87/githubai-engine` and `@bamr87/githubai-ui` (the shell, tokens, primitives and GitHub pages behind a page-registry plugin API, with Storybook). P5.

## 5. Non-functional requirements

- **NFR1 No credential or content at rest** (constitution I4).
- **NFR2 Identity and tenant isolation.** Plans, audit rows and jobs are keyed by login and workspace; a plan applies only for its creator; in hosted mode every store read is filtered by the session's installations.
- **NFR3 Web security.** A Host allowlist (421; the loopback names on any port plus hosts named with `--allowed-host` or `GITHUBAI_ALLOWED_HOSTS`), an Origin check on every non-GET request (403), the per-launch token or access key (401), a CSP with `script-src 'self'` and `connect-src 'self'` (plus `https://api.github.com` in the browser-direct build only), secure headers, SameSite cookies; a non-loopback bind needs an auth mode; the access key is never printed or logged.
- **NFR4 Content safety** (constitution I6).
- **NFR5 Portability.** Node 22.13 or newer on macOS, Linux and Windows (CI: Node 22 and 24 on all three); the image on linux/amd64 and linux/arm64; VS Code 1.101 or newer and its Open VSX forks; current Chrome, Firefox, Safari and Edge.
- **NFR6 GitHub API budget.** ETag conditional reads, a per-token rate budget, a GraphQL point budget, page halving on 502 and 504, and a repository not read is never shown green.
- **NFR7 Performance.** Demo first paint under 2 s; the PR queue for 50 repositories and about 300 open pull requests under 10 s cold and under 1 s warm; the webview bundle under 1.5 MB (under 500 KB gzipped); the image under 200 MB.
- **NFR8 Accessibility.** WCAG 2.1 AA; constitution I13.
- **NFR9 Write caps** (constitution I2): 50 operations per plan, 200 per hour per workspace (refused applies count toward it), at most 50 pending plans per login (429 `cap_exceeded` past it), one write slot per workspace.
- **NFR10 Audit.** Login, workspace, `via` (derived by the server from how the request authenticated: `vscode`, `key`, `bearer` or `demo`; never from a client header), action, target, plan id, outcome and `*_sha256` digests, never GitHub text; 90-day default retention; JSONL export.
- **NFR11 Supply chain** (constitution I14). No surface downloads and runs code at activation time; documented launch commands name exact versions.
- **NFR12 Observability.** Structured JSON logs through a redactor; `/health`; `githubai doctor`.
- **NFR13 Tests.** Engine line coverage of 90 % or more; a contract test per route; parity fixtures, generated from the hub's own tests at a recorded commit, for every piece of ported logic; from P1 the same page suite passes under every transport.
- **NFR14 GitHub Enterprise Server.** A base URL setting on every surface; a github.com token is never sent to it, and an `http://` base URL is refused unless its host is loopback.
- **NFR15 No telemetry.** githubai sends nothing anywhere except the configured GitHub API and OAuth endpoints.
- **NFR16 API stability** (constitution I11).
- **NFR17 Time to first value.** From `npx githubai@<version> serve --demo` to a rendered UI in under 60 s on a warm npm cache; with an existing `gh` login, the user's own repositories and PR queue with one more command.
- **NFR18 Module size.** No source module over 800 lines.
- **NFR19 Frontend fidelity.** The console's information architecture, keymap v1 and token role names; side-by-side screenshots against the console at P0 and P2 as evidence.
- **NFR20 Least privilege.** VS Code and the device flow start with `repo` and `read:org` and ask for `workflow` and `project` only when a feature needs them; every App manifest and scope set is pinned by a test.

## 6. Public API

Everything below is public API from 1.0.0 (constitution I11). Before then the OpenAPI and MCP snapshots make each change visible in review.

**Core HTTP API** (`/api/v1`, OpenAPI at `/api/v1/openapi.json`; every write is a plan):

| Method and path | What | Phase |
| --- | --- | --- |
| `GET /health` | Liveness and version | P0 |
| `GET /api/v1/session` | Login, token kind, scopes, rate limit, mode, capabilities | P0 |
| `GET /api/v1/workspaces` | The user's account and organizations (installations from P4) | P0 |
| `GET /api/v1/repos?workspace=` | Repositories with permissions | P0 |
| `GET /api/v1/repos/{owner}/{repo}` | Repository detail summary | P0 |
| `GET /api/v1/repos/{owner}/{repo}/issues`, `/pulls`, `/workflows` | Lists | P0 |
| `GET /api/v1/repos/{owner}/{repo}/runs`, `/runs/{run_id}/jobs` | Runs and jobs | P0 |
| `GET /api/v1/repos/{owner}/{repo}/runs/{run_id}/log` | Job log tail | P1 |
| `GET /api/v1/repos/{owner}/{repo}/issues/{number}` | Thread | P1 |
| `GET /api/v1/prs?workspace=&group=` | PR queue (`githubai.prs/v1`) | P0 |
| `GET /api/v1/prs/{owner}/{repo}/{number}` | PR detail | P1 |
| `GET /api/v1/decisions?workspace=` | Decision index | P1 |
| `GET /api/v1/brief/{owner}/{repo}/{kind}/{id}` | Agent brief | P1 |
| `GET /api/v1/repos/{owner}/{repo}/workflows/{id}/inputs?ref=` | Dispatch form schema | P1 |
| `POST /api/v1/plans`, `GET /api/v1/plans`, `GET /api/v1/plans/{id}` | Create and read plans | P0 |
| `POST /api/v1/plans/{id}/apply` | Apply with `{confirm: true, texts?}` | P0 |
| `GET /api/v1/audit` | Audit rows (`?format=jsonl` from P2) | P0 |
| `GET /api/v1/ops`, `GET /api/v1/jobs`, `GET /api/v1/jobs/{id}`, `GET /api/v1/jobs/{id}/log`, `POST /api/v1/jobs/{id}/cancel` | Jobs | P2 |
| `GET /api/v1/policy?workspace=` | Effective workspace policy | P2 |
| Workflows, run health, switches, schedules, usage routes | Actions intelligence | P3 |
| `/auth/login`, `/auth/callback`, `/auth/logout`, `/setup/app`, `POST /webhook`, `GET /api/v1/activity`, lanes and config routes | Hosted mode and the Apps | P4 |
| Projects and health routes | | P5 |

Plan actions (the `action` field): `run.rerun_failed`, `run.cancel` (P0); `workflow.dispatch` (P1); `run.rerun_all`, `issue.create`, `issue.comment`, `issue.close`, `issue.reopen`, `label.add`, `label.remove`, `pr.ready`, `pr.update_branch`, `pr.rerun_checks`, `pr.comment`, `question.ask`, `question.answer`, `lane.implement`, `lane.review`, `lane.auto_merge` (P2); `workflow.enable`, `workflow.disable`, `variable.set` (P3); `repo.adopt`, `config.edit` (P4); `project.*` from the allowlist (P5).

**CLI** (`githubai`, every read command takes `--json` and `--server URL`):

| Command | Phase |
| --- | --- |
| `serve [--host --port --data --demo --open]`, `doctor`, `version` | P0 |
| `open`, `login [--store keyring]`, `logout`, `repos`, `repo`, `runs`, `prs`, `decisions`, `plan`, `apply <plan-id>` (TTY confirm), `dispatch`, `handoff owner/repo#n`, `mcp` | P1 |
| `jobs`, `pr row`, `pr readiness`, `ask`, `answer` | P2 |
| `workflows`, `health`, `switches`, `schedules`, `usage` | P3 |
| `identity register`, `identity run`, `adopt`, `setup app` | P4 |
| `projects`, `snapshot` | P5 |

**MCP tools** (`githubai mcp`; read tools generated from the API's read operations; no apply tool): `session`, `workspaces_list`, `repos_list`, `repo_detail`, `issue_thread`, `runs_list`, `run_log`, `pr_queue`, `pr_detail`, `decision_queue`, `brief`, `plan_propose`, `plans_list` (P1); `jobs_list` (P2); `workflows_lint`, `run_health`, `switches_list` (P3); `lanes_status`, `activity` (P4); `projects_list`, `project_items` (P5).

**VS Code** (extension id `bamr87.githubai`):

- Commands: `githubai.open`, `githubai.signIn`, `githubai.refresh` (P0); `githubai.openRepo`, `githubai.useCore`, `githubai.rerunFailed`, `githubai.handoff`, `githubai.fixCi`, `githubai.showDecisions`, `githubai.showAudit` (P1); `githubai.applyLabelLane` (P2).
- Views: `githubai.prs` (pull requests waiting on me), `githubai.runs` (the current branch's runs), `githubai.decisions` (P1).
- Settings: `githubai.core` (`inProcess` | `local` | `remote`), `githubai.remoteUrl`, `githubai.githubBaseUrl` (P1).
- An MCP server definition provider for `githubai mcp` (P1).

**GitHub-side contracts** (kept from v1, unchanged):

| Surface | Contract |
| --- | --- |
| Reusable workflows | `bamr87/githubai/.github/workflows/claude-{triage,implement,review,auto-merge,maintenance,release}.yml@ref` and `claude.yml`; inputs per file; secret `CLAUDE_CODE_OAUTH_TOKEN` (and the optional, ignored `ANTHROPIC_API_KEY` declaration); optional `AGENT_APP_CLIENT_ID`, `AGENT_APP_PRIVATE_KEY`; `agent-handoff.yml` |
| `actions/load-config` | input `config_path`; outputs `config`, `type`, `model`, `max_turns`, `*_enabled`, `prompt_context` |
| `actions/agent-identity` | as documented in `app/identity/README.md` |
| `setup/install.sh` | flags `--profile`, `--ref`, `--source`, `--app`, `--labels`, `--force`, `--dry-run` |
| `.github/githubai.yml` | schema in [docs/configuration.md](configuration.md) |
| `.github/githubai-org.yml` | `org.enabled`, `org.repos.{include,exclude}`, `automation.<area>.enabled` (subtractive), and from P2 the `console:` section of FR29 |
| Labels | inputs `claude:implement`, `claude:auto-merge`, `claude:review`, `claude:skip`; outputs `claude:triaged`, `claude:in-progress`, `claude:needs-human` |
| Dispatch types | `githubai-{triage,implement,review,auto-merge,maintenance}` with numbers-only `client_payload` |
| Markers | `<!-- githubai:decision ... -->` (P2) |

## 7. Milestones

| Phase | Release | Delivers |
| --- | --- | --- |
| P0 | 0.8.0 | The governance reset; the hostable core (local, BYOT, demo) on any OS and in a container; the web UI with repositories, issues, runs, the PR queue, re-run and cancel as plans, and audit; the VS Code skeleton hosting the same UI |
| P1 | 0.9.0 | Every surface: the complete VS Code extension, the browser-direct build, the CLI, MCP, decisions, PR detail, threads, typed dispatch, hand-off to the user's Claude Code |
| P2 | 0.10.0 | Writes and jobs: issue and pull request writes, bulk plans, questions, lane controls, workspace policy, SQLite, the CI consumer command |
| P3 | 0.11.0 | Actions intelligence: workflow lint, run health, switches, presence audit, schedules, usage |
| P4 | 1.0.0 | Hosted mode with the two Apps, the webhook router (the relay retired), the lanes panel, adopt, config editors; the public API freezes |
| P5 | 1.1.0 | Projects, the PM lane, repository health, the published engine and UI packages for the hub, the VS Code web extension, the public snapshot |

## 8. Out of scope

- Calling, hosting or proxying a model, or holding a Claude credential.
- Storing GitHub credentials or GitHub content at rest.
- A hosted service operated by the project. Hosted mode is software anyone can run; whether bamr87 runs a public instance is a separate business decision.
- Writes to repository or organization settings, rulesets, branch protection, secret values, webhooks, collaborators, visibility, deletion or transfer.
- githubai merging or closing pull requests in 1.0; the auto-merge lane and GitHub's own merge remain the paths. Revisiting it needs a PRD change.
- Agents applying plans by any route.
- Auto-merging anything the lane rates above low risk.
- Non-GitHub forges, and AI lanes for models other than Claude.
- Native desktop or mobile apps, a JetBrains plugin, and Bun, Deno or Cloudflare Workers as supported hosts.
- The Harness Console's fleet-only areas: bashOS desktop, profile site, overview, loops, lines, scorecard, telemetry, lake and observability, content, containers and nodes, refine, stars, work board, inbox, PR agent dispatch through `claude -p`.

## Feature catalog

<!-- features:start v1 · generated by bamr87/bamr87 tools/governance_lint.py prd-sync from features/features.yml — edit the catalog, then re-run; do not edit this table by hand -->
Every user-facing capability has a stable id in the feature catalog [`features/features.yml`](../features/features.yml). Each entry names the PRD requirements it serves (`prd:`); the trace below is the reverse view.

| ID | Feature | Status | Where | Requirements |
| --- | --- | --- | --- | --- |
| [GHAI-001](../features/features.yml) | One-command install of the Claude lanes | shipped | [`setup`](../setup) · [`README.md`](../README.md) | FR30 |
| [GHAI-002](../features/features.yml) | Repo-type profiles | shipped | [`profiles`](../profiles) · [`README.md`](../README.md) | FR30 |
| [GHAI-003](../features/features.yml) | Issue triage | shipped | [`.github/workflows/claude-triage.yml`](../.github/workflows/claude-triage.yml) · [`README.md`](../README.md) | FR30 |
| [GHAI-004](../features/features.yml) | Implement and auto-merge lanes | shipped | [`.github/workflows/claude-implement.yml`](../.github/workflows/claude-implement.yml) · [`README.md`](../README.md) | FR30 |
| [GHAI-005](../features/features.yml) | PR review, maintenance and release lanes | shipped | [`.github/workflows/claude-review.yml`](../.github/workflows/claude-review.yml) · [`README.md`](../README.md) | FR30 |
| [GHAI-006](../features/features.yml) | GitHub App relay and org policy | shipped | [`app`](../app) · [`README.md`](../README.md) | FR46 |
| [GHAI-007](../features/features.yml) | Constitution missions | deprecated | [`docs/history/v1/constitution.md`](history/v1/constitution.md) · [`docs/amendments/0003-constitution-v2.md`](amendments/0003-constitution-v2.md) | TBD |
| [GHAI-008](../features/features.yml) | The agent identity App | shipped | [`app/identity`](../app/identity) · [`app/identity/README.md`](../app/identity/README.md) | FR47 |
| [GHAI-009](../features/features.yml) | The hostable core and the container | partial | [`packages/cli`](../packages/cli) · [`docs/getting-started.md`](getting-started.md) | FR38, FR44, FR1, FR2 |
| [GHAI-010](../features/features.yml) | The web UI shell | partial | route `/` · [`docs/architecture.md`](architecture.md) | FR39, FR3 |
| [GHAI-011](../features/features.yml) | The PR queue | partial | route `/prs` · [`docs/architecture.md`](architecture.md) | FR18 |
| [GHAI-012](../features/features.yml) | Repositories, issues, runs and run plans | partial | route `/repos` · [`docs/security.md`](security.md) | FR4, FR5, FR8, FR9, FR26, FR28 |
| [GHAI-013](../features/features.yml) | The VS Code extension | partial | [`packages/vscode`](../packages/vscode) · [`docs/getting-started.md`](getting-started.md) | FR40 |

**Requirement → feature trace**

| Requirement | Features |
| --- | --- |
| FR30 | GHAI-001, GHAI-002, GHAI-003, GHAI-004, GHAI-005 |
| FR46 | GHAI-006 |
| TBD | GHAI-007 |
| FR47 | GHAI-008 |
| FR38 | GHAI-009 |
| FR44 | GHAI-009 |
| FR1 | GHAI-009 |
| FR2 | GHAI-009 |
| FR39 | GHAI-010 |
| FR3 | GHAI-010 |
| FR18 | GHAI-011 |
| FR4 | GHAI-012 |
| FR5 | GHAI-012 |
| FR8 | GHAI-012 |
| FR9 | GHAI-012 |
| FR26 | GHAI-012 |
| FR28 | GHAI-012 |
| FR40 | GHAI-013 |
<!-- features:end -->
