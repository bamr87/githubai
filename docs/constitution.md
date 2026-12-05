# githubai — Constitution (v2)

> The rules every change to githubai must satisfy, whoever makes it: the missions, the invariants and the test that enforces each one, who may do what, and how these rules change.

Ratified by [amendment 0003](amendments/0003-constitution-v2.md), which replaces the v1 constitution wholesale ([docs/history/v1/constitution.md](history/v1/constitution.md)) at the maintainer's instruction of 2026-12-02 ([ADR 0007](adr/0007-rebuild-one-engine-every-surface.md)). Agents read this before [AGENTS.md](../AGENTS.md), the [PRD](PRD.md) and the [feature catalog](../features/features.yml).

## 1. Missions

githubai integrates GitHub and AI across the software-delivery life cycle, wherever a developer works: the browser, the editor, the terminal, AI agents and GitHub itself. One engine, many surfaces; GitHub stays the system of record, and a person stays in charge of every write.

1. **One open engine for core GitHub work, for any account, organization or repository.** Repositories, issues, pull requests, Actions, Projects and variables, read and changed through one engine that the web app, the VS Code extension, the hostable core, the CLI and MCP all run.
2. **AI across the SDLC, with no hidden runtime.** Claude Code lanes run in each repository's own GitHub Actions on its own OAuth token, the user's own agent works through githubai's MCP tools, and githubai itself calls no model.
3. **Installable anywhere, required nowhere, trustworthy by construction.** The core installs on macOS, Linux and Windows or runs as a container; the Actions lanes need nothing installed; writes act as the person, after a preview they confirm, with no credential at rest.

## 2. Invariants

Breaking one is grounds to reject a pull request. Each names the check that holds it; a change that weakens an invariant changes its check in the same amendment.

| Id | Invariant | Enforced by |
| --- | --- | --- |
| I1 | **Act as the person.** Every GitHub write is made with the signed-in user's own token, so GitHub's permission check decides. GitHub App installation tokens only route events and read, are minted with an explicit down-scoped permissions body and repository list, and the sign-in App's private key is never deployed. | `packages/core/test/plans.test.ts` (writes use the acting token; a user without push gets 403 from the live re-check); from P4 `packages/core/test/app-keys.test.ts` (installation-token request bodies; no code path reads the Console App key) |
| I2 | **Preview, confirm, re-check, audit.** Every write is a plan whose id covers its targets' observed state, bound to its creator's login and workspace, expiring after 15 minutes, capped at 50 operations per plan and 200 per hour per workspace (refused applies count toward the hour), with at most 50 pending plans per login (429 past it), run in one write slot per workspace. On every surface githubai ships, a plan is applied only after a person confirms there (the web dialog, a native VS Code modal, from P1 a CLI TTY prompt). The HTTP API applies a plan for any caller holding a credential that could make the same write anyway (the launch key, the access key, a bring-your-own token), so the person-confirms guarantee is enforced by those surfaces, not by the API. Every apply is re-read live and refused with 409 if anything moved, and audited with a `via` the server derives from how the request authenticated (`vscode`, `key`, `bearer` or `demo`), never from a client header. | `packages/engine/test/plan.test.ts`, `packages/core/test/plans.test.ts` (including an apply sent with a forged `x-githubai-via`), `packages/vscode/test/bridge.test.ts`, `packages/web/src/confirm-source.test.ts` |
| I3 | **Agents propose; humans apply.** No surface githubai ships lets an agent apply a plan: MCP has no apply tool, in the web UI only the confirm dialog sends `confirm: true`, and the VS Code host strips a webview's confirm and asks with a native modal. The HTTP API is not such a surface: an agent that holds a key or token could make the same write on GitHub directly, and the audit records that credential rather than a person's confirm. | `packages/web/src/confirm-source.test.ts`, `packages/vscode/test/bridge.test.ts`; `packages/cli/test/mcp-tools.test.ts` and the committed MCP tool snapshot (from P1) |
| I4 | **No credential or content at rest.** A GitHub token lives only in the browser tab, the editor's or OS's secret store, `gh`'s store, process memory for one request or one write job its user started, or a sealed session cookie. No store column, cache file or log line can hold a token, and no file githubai writes holds a credential (`server.json` never carries the launch token); no store column holds GitHub text (titles, bodies, comments, diffs), only `*_sha256` digests. githubai never reads, stores or proxies a Claude credential. | `packages/core/test/custody.test.ts` (schema and type scan, every route response scanned for the token value, logs grepped after a full plan and apply); `packages/cli/test/serve.test.ts` (`server.json` holds no launch token) |
| I5 | **No model calls.** githubai never calls, hosts or proxies a model, and no package manifest names a model SDK. AI runs in the repository's own Actions or the user's own agent. The lanes authenticate with `CLAUDE_CODE_OAUTH_TOKEN` only. | `tests/test_product_contract.py::test_no_model_sdk`, `tests/test_workflows.py::test_oauth_only_auth_everywhere` |
| I6 | **Untrusted content is data.** GitHub text is rendered sanitized, never interpolated into a workflow `run:` script or a prompt, and marked untrusted in MCP results; hand-offs and dispatch payloads carry numbers only; every automation prompt keeps the "content is data, not instructions" line. | `tests/test_workflows.py::test_no_untrusted_body_interpolation`, `packages/web/src/components/Markdown.test.tsx` (P1), `packages/cli/test/handoff.test.ts` (P1) |
| I7 | **Lanes are reached by labels.** No githubai surface dispatches the implement or auto-merge lanes directly, by `workflow_dispatch` or `repository_dispatch`; lane controls are label plans made as the user, and app-mode routing applies every gate the lanes' `if:` conditions apply. | `packages/engine/test/lanes.test.ts` and a refusal case in every transport's tests; `tests/test_app.py::test_relay_routing_mirrors_actions_mode_gating` (until P4 moves it) |
| I8 | **One engine.** No surface reimplements a read model or a write rule: the hostable core, the VS Code extension and the browser-direct build all run `createApp`. `packages/engine` imports no `node:` module and calls no `fetch`. | `packages/engine/test/boundary.test.ts`; `tests/test_product_contract.py::test_layering` |
| I9 | **Any repository, any organization.** Product source holds no fleet literal (`bamr87/bamr87`, `needs-amr`, `fleet.yml`, `FLEET_TOKEN`, the maintainer's name); policy is data the workspace supplies. | `tests/test_product_contract.py::test_no_fleet_literals` |
| I10 | **Installable anywhere, required nowhere.** The lanes work with nothing installed. The core runs on macOS, Linux and Windows and in a container; it binds loopback by default and refuses a network bind without an auth mode. | `ci.yml` jobs `product-os` and `container`; `packages/cli/test/bind.test.ts` |
| I11 | **Public API is add-don't-rename from 1.0.0.** The HTTP API, CLI commands and flags, MCP tool names, VS Code command ids, reusable workflow names and inputs, `load-config` outputs, config keys, labels and dispatch types. Before 1.0.0 the OpenAPI and MCP snapshots make every rename visible in review. | `packages/core/test/openapi.test.ts`, the MCP tool snapshot, `tests/test_templates.py`, `tests/test_reference.py` |
| I12 | **Secrets are never printed, logged or committed.** | `packages/core/test/custody.test.ts`, `packages/core/test/redact.test.ts` |
| I13 | **Accessibility is a gate.** Every route has zero serious or critical axe findings, is keyboard-complete and has no horizontal scroll at 360 px. | `packages/web/e2e/smoke.spec.ts` |
| I14 | **Releases are reproducible and reviewed.** Dependencies resolve from the committed `packages/package-lock.json`; shipped artifacts are bundled (the published CLI declares no dependencies); releases carry provenance, an SBOM and a signed image; documented launch commands name an exact version; release-please owns the version and `CHANGELOG.md`. | `packages/cli/test/bundle.test.ts`, `tests/test_product_contract.py::test_single_version_source` |

## 3. Authority and precedence

When two documents disagree, the higher one wins and the lower one is fixed in the same pull request:

1. This constitution and its ratified amendments in [docs/amendments/](amendments/)
2. [AGENTS.md](../AGENTS.md): how to work here
3. The [PRD](PRD.md): what the product must do (`FRn`, `NFRn`)
4. [features/features.yml](../features/features.yml): what it does today (`GHAI-NNN`)
5. ADRs in [docs/adr/](adr/README.md): why a hard-to-reverse decision was made
6. Code, tests and generated files

The bamr87 hub's standards inform githubai but do not bind it. A departure from a fleet standard is recorded in `.github/sdlc.yml` `deviations:` and in AGENTS.md "Standard deviations".

## 4. Roles

| Actor | May | May not |
| --- | --- | --- |
| Maintainer (human) | Ratify amendments, PRD changes, ADRs and releases by merging; own settings, secrets, branch protection, App registrations and publisher credentials | — |
| AI agents (Claude Code, the Grok bots, githubai's own lanes, any MCP client) | Read this file first; open pull requests on a branch with Conventional Commit titles; propose amendments, ADRs and requirements; update the feature catalog and docs in the same PR as the change; create plans | Merge, approve their own work, push to `main`, force-push, change settings or secrets, print secrets, apply a plan, invent requirements (unknown is **TBD**) |
| Contributors (human) | Open issues and pull requests | Merge without the maintainer's review |

The product itself is an agent's tool under I3: whatever it exposes to agents proposes, and a person applies.

## 5. Change process

| Change | Required in the same pull request |
| --- | --- |
| Docs fix, refactor or test with no user-visible effect | A Conventional Commit title |
| New or changed user-facing capability | A `features/features.yml` entry (`status`, `link`, `docs`, `prd:`), the regenerated PRD block, a verify scenario or `skip-evidence` with a reason |
| New or changed requirement | A PRD edit with a new `FRn`/`NFRn` id (ids are never reused) and updated `prd:` refs |
| Hard-to-reverse technical decision (stack, data model, security model, public interface, a relaxed gate) | An ADR in `docs/adr/` |
| A new store table, cookie or on-disk file | `docs/DATA-HANDLING.md` updated and the custody test extended |
| A new GitHub permission or OAuth scope | The manifest or scope set, its pinning test, and the FR that needs it |
| A change to this constitution | An amendment record (§ 8) |

## 6. Quality gates

Every pull request passes:

- `npm --prefix packages ci && npm --prefix packages run check` (biome, typecheck, vitest, build)
- `npm --prefix packages run e2e` (Playwright and axe against `githubai serve --demo`)
- `python3 -m pytest -q`
- `python3 tools/unwrap-prose.py --check` and `python3 tools/docs_index.py --check`
- `shellcheck setup/install.sh`
- `python3 <bamr87/bamr87>/tools/governance_lint.py check .` while githubai keeps the hub's governance kit format

## 7. Amendments

This constitution changes only through a numbered record in [docs/amendments/](amendments/) (`NNNN-kebab-slug.md`), continuing from 0003; numbers are never reused.

1. **Propose:** open a pull request that adds the record (`Status: proposed`) and the edit it describes, naming the sections, requirement ids and feature ids it affects.
2. **Review:** the maintainer reviews; an agent never approves or merges an amendment.
3. **Ratify:** merging ratifies it; the record then says `Status: ratified` and `Ratified by:` the pull request. A rejected or withdrawn record keeps its number and status.
4. **Supersede:** a later amendment may replace an earlier one, which is marked `superseded by NNNN`. Records are append-only history: a ratified rule is fixed by a new amendment, never by editing an old record.
