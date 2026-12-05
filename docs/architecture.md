# Architecture

> How githubai is built: one engine and one web-standard core in layered packages, the hosts and modes the core runs in, the transports between the UI and the core, how a read and a write flow, where state lives, and the Actions half that runs inside GitHub.

githubai has two halves. The **product** is a TypeScript workspace in [`packages/`](../packages/README.md): an engine, a GitHub client and a core that every surface runs, so the web app, the VS Code extension and the command line show the same documents and enforce the same write rules. The **Actions half** is the set of reusable `claude-*.yml` lanes, the config loader, the profiles and the installer, which run inside each adopting repository's own GitHub Actions and need nothing installed. githubai calls no model: AI runs in those lanes or in the user's own agent. The decisions are [ADR 0007](adr/0007-rebuild-one-engine-every-surface.md) and [ADR 0008](adr/0008-token-custody-and-write-path.md); the v1 page this replaces is in [history/v1/architecture.md](history/v1/architecture.md). A phase tag such as (P1) names the release that brings a part: P1 is 0.9.0, P2 0.10.0, P3 0.11.0, P4 1.0.0, P5 1.1.0 ([rebuild plan](rebuild-plan.md) § 1).

## The shape

```text
 surface                     transport                host running createApp(deps)            GitHub
 ───────                     ─────────                ────────────────────────────            ──────
 browser tab (web UI)  ──── http /api/v1 ────────▶  githubai serve (Node ≥ 22.13)  ─┐
                                                    local · bring-your-own-token ·  │
                                                    demo (fixtures, no network)     │
 container (any OCI)   ──── http /api/v1 ────────▶  the same bundle, node:24-alpine  ├──▶ api.github.com
 VS Code webview       ──── postMessage ─────────▶  extension host: bridge → app.fetch (no port)
 browser-direct (P1)   ──── in the tab ──────────▶  createApp in the tab              │    (or a GHES base URL)
 CLI, MCP client (P1)  ──── http or stdio ───────▶  the same core                    ─┘

 GitHub itself: claude-*.yml lanes in each repository's own Actions, on its own CLAUDE_CODE_OAUTH_TOKEN (kept from v1)
```

## Layers

The packages are layered `engine` < `github` < `core` < {`cli`, `web`, `vscode`}. A package imports only those to its left; `tests/test_product_contract.py::test_layering` and `packages/engine/test/boundary.test.ts` fail on an import against the order (constitution I8).

| Package | What it holds | What it may not do |
| --- | --- | --- |
| `engine` | The `/api/v1` document schemas (zod 4, each an OpenAPI component), the read models ported from the hub's Harness Console (PR rows, checks, readiness, the gate, who moves next, the queue's groups), the plan protocol, the workspace `Policy`, the lane denylist | Call `fetch` or import a `node:` module; it compiles against the ES library only |
| `github` | A thin REST and GraphQL client over an injected `fetch`: pagination, an in-memory ETag cache keyed by a digest of the token, a rate budget, backoff, typed errors, a GHES base URL; `fixtureClient` for tests, `--demo` and verify | Import a `node:` module |
| `core` | `createApp(deps)`, a Hono app on Web APIs only: routes, guards, identity, plans and audit, the `Store` interface and a memory store, the OpenAPI document | Import a `node:` module or write a file; a host does that on its side |
| `cli` | The `githubai` command: `serve`, `doctor`, `version`; the Node host (bind rules, token sources, `server.json`, the JSONL audit file); published bundled, with no dependencies | Reimplement a route or a rule |
| `web` | The React UI: the console's information architecture, keymap v1 and token roles on Tailwind v4, shadcn/ui, Radix, lucide, cmdk and sonner; two builds, for the browser and the webview | Talk to GitHub; it talks only to the core |
| `vscode` | The extension: the core in-process on the editor's GitHub session, the webview panel, the bridge, native modal confirms | Post a token to the webview or open a port |

A route the UI calls is typed end to end: the core exports `AppType`, and the web client is `hc<AppType>` from `hono/client`, so a renamed field fails the UI's typecheck. The OpenAPI document is committed as `packages/core/openapi.snapshot.json`, so every change to the public API shows in review (constitution I11).

## Hosts and modes

| Host | How it runs the core | Token provider | Store and audit |
| --- | --- | --- | --- |
| `githubai serve` (macOS, Linux, Windows) | `@hono/node-server` on 127.0.0.1:4400 by default | `GH_TOKEN` or `GITHUB_TOKEN` for github.com, `GH_ENTERPRISE_TOKEN` or `GITHUB_ENTERPRISE_TOKEN` for an Enterprise Server, then `gh auth token --hostname`; none in bring-your-own-token mode | Memory store; JSONL audit in `--data` |
| The container (`ghcr.io/bamr87/githubai`) | The same bundle as a non-root user, `VOLUME /data`, port 4400 | Bring-your-own-token by default; an operator token with `GITHUBAI_ACCESS_KEY` | Memory store; JSONL audit in `/data` |
| The VS Code extension host | `app.fetch` in-process, behind the bridge | `vscode.authentication` (`repo`, `read:org`) | Memory store; JSONL audit in the extension's global storage |
| A browser tab (P1) | `app.fetch` in the tab | A pasted fine-grained token | Memory store |

The modes are **local** (the operator's own token, a per-launch token guards the API), **bring-your-own-token** (each request carries its own GitHub token; plans and audit are keyed by the login), **demo** (recorded fixtures of the fictional `acme` organization, no token, no network) and, from P4, **hosted** (sign-in through a GitHub App). A non-loopback bind is refused unless the mode is bring-your-own-token, demo, hosted, or local with `GITHUBAI_ACCESS_KEY` set (constitution I10).

## Transports

- **http.** The web build calls `/api/v1/*` on its own origin. Local mode adds the per-launch token in `x-githubai-key`, read once from the URL fragment into `sessionStorage`; bring-your-own-token mode adds the user's token as `Authorization: Bearer`. The core records each write's `via` from how the request authenticated (`key` for the launch token or access key, `bearer` for a bring-your-own token, `demo`), never from a header the client sends.
- **postMessage.** The webview build posts `githubai.request` messages to the extension host, whose bridge checks the path, method and headers against an allowlist, passes the request to the in-process core, which records it as `via: vscode`, and answers with `githubai.response`. No message type carries a token.
- **in the tab (P1).** The browser-direct build calls `app.fetch` directly, with the core bundled into the page.

The engine's bridge schemas and `API_HEADERS` are the contract both ends compile against.

## A read

The UI asks for a document (say `GET /api/v1/prs?workspace=acme`). The core's guards check the Host, the Origin of a non-GET request and the key; the identity middleware resolves the acting token for this request and the login behind it; the GitHub client reads through its ETag cache and budget; the engine turns the answers into the document (for the PR queue: superseded checks collapsed, readiness and its items, the gate verdict under the workspace's policy, who moves next, the groups); and the response is the schema's shape. A list read only in part says `truncated: true` with the core's `warnings` (also when GitHub left out the organizations whose SAML single sign-on has not authorized the token), and a repository that could not be read is shown as unknown, never as green (NFR6). The PR queue works inside a time budget (`policy.prs.budget_s`): the search for the workspace's open pull requests gets at most 60 % of it and is kept a minute per token and workspace, a search the budget cut short goes on from its cursor on the next request, and the detail of each pull request is read newest first in small batches with whatever is left, so a workspace of many hundreds of pull requests fills in over a few requests and answers `partial`, naming what is not read yet, until it is complete. A check that was not read is never green either: past the first 100 checks of a head commit, GitHub's own rollup is the floor.

## A write

Every write is a plan ([ADR 0008](adr/0008-token-custody-and-write-path.md) § 5). `POST /api/v1/plans` reads each target's state live and returns a preview whose `plan_id` covers that state, the creator and the workspace. A person confirms on the web dialog, a native VS Code modal or (P1) a CLI prompt; those surfaces enforce the confirm, while the API applies for any caller holding a credential that could make the same write anyway ([security.md](security.md#known-limitations)). `POST /api/v1/plans/{id}/apply` re-reads every target and refuses with 409 if anything moved, answers another login's plan 404 as if it did not exist, refuses an expired plan (410), a user who no longer has permission (403) or a spent hourly cap (429, refused applies included), takes the workspace's single write slot, writes with the signed-in user's own token and appends one audit row per operation. An operation GitHub itself refuses (403 or 422) is that operation's own `github_refused` outcome and the others are still tried; a refused token, a spent rate limit or an SSO requirement stops the rest. P0 builds `run.rerun_failed` and `run.cancel`; merge and close are not built in 1.0.

## State

The core keeps plans, audit rows and write slots behind the `Store` interface (written to the D1 `prepare/bind/run/first/all` shape so a SQL store is a thin adapter), plus in-memory caches: the login per token digest for 5 minutes, the ETag cache, and the PR queue's searches (a minute) and detail records, both keyed by the token's digest so two people on one core never share a read. No store field can hold a token or GitHub text; free text is kept only as a SHA-256 digest. P0 ships the memory store and a JSONL audit sink; P2 adds SQLite through `node:sqlite`. [DATA-HANDLING.md](DATA-HANDLING.md) is the complete inventory per mode, and `packages/core/test/custody.test.ts` holds it.

## The Actions half

These decisions from v1 still hold, unchanged, for the lanes:

- **Reusable workflows over copied workflows.** Adopting repositories hold thin stubs that call `bamr87/githubai/.github/workflows/claude-*.yml` at a ref; each lane re-checks its own gating `if:` so a mis-wired stub fails closed.
- **One dual-use file per lane.** Each `claude-*.yml` runs on this repository's events and declares `workflow_call`, so dogfooding and the consumer path are the same code.
- **Layered config resolved at runtime.** `profiles/_base.yml` ← `profiles/<type>.yml` ← the repository's `githubai.yml`, merged by `actions/load-config` and rendered into each prompt ([ADR 0005](adr/0005-layered-config-merge.md)).
- **The framework ships to the runner version-matched.** Each lane checks out githubai at `${{ github.job_workflow_sha || github.sha }}`, uses `load-config` from that checkout and deletes it before Claude runs.
- **Labels are the control plane.** `claude:implement` and `claude:auto-merge` authorize work, so no githubai surface dispatches those lanes directly (constitution I7); lane controls in the UI are label plans made as the user (P2).
- **Structured output where automation acts on the verdict.** The auto-merge lane's Claude returns schema-validated JSON and deterministic shell performs the merge.
- **App mode routes, never runs.** The relay in `app/relay/` (frozen until P4, when the core's webhook router replaces it) applies the lanes' gates itself ([ADR 0002](adr/0002-relay-routing-parity.md)) and reads org policy that can only subtract ([ADR 0003](adr/0003-subtractive-org-policy.md)).

## What guards it

| Guard | Holds |
| --- | --- |
| `npm --prefix packages run check` | Biome, `tsc -b`, every vitest suite (engine parity with the hub, routes, guards, plans, custody, the bridge, the UI's view-models), the build |
| `npm --prefix packages run e2e` | Every route at 1280 px and 360 px against `serve --demo`, with axe, console errors and horizontal scroll (constitution I13); the plan flow including a 409; the evidence screenshots; and the VS Code panel loaded in Chromium under its own CSP against the extension's bridge and in-process core |
| `ci.yml` `product-os` and `container` | The build and `serve --demo --check` on Linux, macOS and Windows with Node 22 and 24; the image under 200 MB, non-root, answering `/health` |
| `python3 -m pytest -q` | The Actions half (workflows, templates, installer, profiles, load-config, identity, reference, app) and `tests/test_product_contract.py` (no root `package.json`, no model SDK, no fleet literals, layering, one version source, the lane denylist, DATA-HANDLING against the store) |
| `app/relay/test/` | The frozen relay, until P4 |
