# ADR 0008 — Token custody and the write path

> Where every credential githubai touches lives on each surface and in each mode, how the core is guarded against DNS rebinding, cross-site requests and leaked keys, and how every GitHub write becomes a plan that a person previews and confirms on a surface githubai ships, and that is re-checked live and audited by the credential that sent it.

- **Status**: proposed
- **Date**: 2026-12-02
- **Deciders**: drafted by Claude Code at the maintainer's request, with [ADR 0007](0007-rebuild-one-engine-every-surface.md); the maintainer (bamr87) decides by merging the P0 pull request that adds both
- **Related**: ADR 0007 decisions 5 and 6, which this record carries in full; [constitution v2](../constitution.md) invariants I1, I2, I3, I4, I6, I7, I10 and I12; [PRD v2](../PRD.md) FR1, FR2, FR26, FR28, FR31, FR43, NFR1, NFR2, NFR3, NFR9, NFR10 and NFR20; [docs/DATA-HANDLING.md](../DATA-HANDLING.md); [docs/security.md](../security.md); the hub sources it generalizes: `tools/console/app.py` (`ALLOWED_HOSTS` :112, `host_refusal` :135, `token_ok` and `require_token` :264-281), `tools/console/core_auth.py` (`_scrub`), `tools/console/github_link.py` (`token_source` :132), `tools/console/pr_queue.py` (`apply` :947-1027), `tools/console/gh_projects_write.py` (caps), `tools/console/core_jobs.py` (`_remote_lock` :245) and the relay's `app/relay/src/http.js` (`BASE_HEADERS`)

## Context

Before the rebuild githubai held no user credential anywhere: the lanes ran on each repository's own secrets and the relay discarded the sign-in token after reading a login. The rebuild adds a core that acts on GitHub with people's own tokens, in four modes (local, bring-your-own-token, demo and, from P4, hosted), on three hosts (a Node process, the VS Code extension host and, from P1, a browser tab), and it serves agents through MCP. That opens two classes of failure the old design never had:

- **Credential exposure.** A token at rest in a store, cache file or log; a token in argv, where other local users can read it; a token posted into a webview that renders attacker-controlled GitHub text; a token in a cached MCP definition; two users of one container seeing each other's work.
- **Unwanted writes.** A script, an agent or a page on another origin firing a write; a write against state that changed after the person looked; a write by someone GitHub would not have allowed; a runaway bulk write.

The hub's Harness Console answers these for one operator on one machine: a loopback bind, a Host allowlist, an optional bearer token, `gh` as the token source, plan-and-confirm for the PR queue and Projects with caps, and an audit trail. githubai keeps those answers and extends them to many users, a container on a network, an editor webview and agents.

## Decision

### 1. Where each credential lives

| Surface and mode | Where the GitHub token lives | Never |
| --- | --- | --- |
| Local core, CLI, MCP | Process memory. For github.com, from `GH_TOKEN`, then `GITHUB_TOKEN`; for a GitHub Enterprise Server `--api-url`, from `GH_ENTERPRISE_TOKEN`, then `GITHUB_ENTERPRISE_TOKEN`; then `gh auth token --hostname <that host>`; then (P1) `githubai login` (the Console App's device flow; memory, or the OS keyring with `--store keyring`) | Written to disk by githubai; handed to `gh auth login`; in argv; a github.com token sent to another host |
| Browser to the local core | Nothing: the browser holds only the per-launch token, from the URL fragment, then `sessionStorage` | Sent back by the core; logged |
| Container, bring-your-own-token | The request's `Authorization: Bearer` header, sent by the tab that pasted it (held in that tab's memory or `sessionStorage`, never `localStorage` or a cookie); the core caches the login, not the token, for 5 minutes under the token's SHA-256 | Stored; shared between users |
| Container, hosted (P4) | An AES-GCM sealed, HttpOnly, Secure, SameSite=Lax cookie holding the 8-hour user token and no refresh token | Persisted server-side |
| VS Code | The editor's GitHub session (`vscode.authentication`, scopes `repo` and `read:org`), read in the extension host per request | Posted to the webview (CSP `connect-src 'none'`); in a cached MCP definition or a setting |
| Browser-direct (P1) | Memory or `sessionStorage`; `localStorage` only on "Remember" and only on the dedicated origin; sent only to api.github.com | Served from `bamr87.github.io`, which every Pages site of that account shares |

A user's token may sit in server memory for one request, or for the life of a write job that user started (at most 50 operations), and nowhere else. The GitHub client's ETag cache is in memory and keyed by a digest of the token, so a response read with one token is never served to another. githubai never reads, stores or proxies a Claude credential.

The `gh auth token` fallback runs `gh` with `execFile` (no shell), a timeout, stdin ignored and the token variables (`GH_TOKEN`, `GITHUB_TOKEN`, `GH_ENTERPRISE_TOKEN`, `GITHUB_ENTERPRISE_TOKEN`) removed from the child's environment, so the child cannot echo the parent's token back. `GH_TOKEN` and `GITHUB_TOKEN` are github.com credentials, as `gh` itself treats them, so they are never sent to an Enterprise Server. An `http://` API URL is refused unless its host is loopback, so no token crosses a network unencrypted.

githubai's own secrets follow the same rule:

| Secret | Guards | Lives in | Never |
| --- | --- | --- | --- |
| Launch token | The local core's API in local mode | Generated per launch from a cryptographic random source; process memory; the URL fragment printed, or handed to the system opener by `--open` (a known limitation, [security.md](../security.md#known-limitations)); the tab's `sessionStorage` | On disk (`server.json` keeps the core's pid, port, base URL without the key, mode and version, never the key); in a query string, a request line, a `Referer`, a response body or a log line |
| `GITHUBAI_ACCESS_KEY` | A local-mode core bound to a network address | The operator's environment | Printed, logged or written by githubai |
| `GITHUBAI_SESSION_KEY` (P4) | Sealing hosted session cookies | A server secret | In a log or a response |
| Router App private key (P4) | Minting installation tokens that route and read | A server secret | Used to write as a person |
| Console App private key (P4) | Nothing | Discarded at registration; setup refuses to store it and no code path reads it | Deployed |

### 2. Modes and bind rules

The core binds `127.0.0.1:4400` by default. The mode is chosen with `--mode`, and defaults to local on a loopback bind and to bring-your-own-token on a network bind without an operator token. A non-loopback bind is refused, with the reason and a non-zero exit, unless the mode is bring-your-own-token, demo, hosted, or local with `GITHUBAI_ACCESS_KEY` set. Demo mode serves recorded fixtures and makes no GitHub call at all.

### 3. The request guards

Every response passes these, in this order, on every host adapter:

1. **Host allowlist (DNS rebinding): 421.** The core answers only to the loopback names (`127.0.0.1`, `localhost`, `[::1]`, on any port), the bound address, the machine's own addresses on a wildcard bind, and the host names the operator configures with a repeatable `--allowed-host <host[:port]>` or `GITHUBAI_ALLOWED_HOSTS` (comma-separated), which a server or a TLS proxy needs. A page on an attacker's domain that rebinds its name to 127.0.0.1 sends its own name as `Host` and is refused before any route runs; the 421 answer names both settings.
2. **Origin check on every non-GET request (CSRF): 403.** A `POST`, `PUT`, `PATCH` or `DELETE` must carry an `Origin` equal to the core's own origin or a configured one. The core answers no CORS, and the launch token or access key rides a custom header (`x-githubai-key`), which a cross-site form or simple request cannot send without a preflight the core never approves. No cookie carries authority before P4; hosted cookies are SameSite=Lax and still pass the Origin check.
3. **Launch token or access key: 401.** Compared in constant time. The launch token travels in the URL fragment, which browsers never send to a server, moves into `sessionStorage` and is removed from the address bar. `/health` is the one route that needs neither, and it says only status, name and version.
4. **Headers on every response.** A CSP with `script-src 'self'`, `connect-src 'self'` (plus `https://api.github.com` in the browser-direct build only), `object-src 'none'`, `base-uri 'none'` and `frame-ancestors 'none'` (until P5's embedded mode names its framing origins); `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Cross-Origin-Opener-Policy: same-origin`, and `Cache-Control: no-store` on API responses.

Logs are structured JSON through one redactor that removes GitHub token shapes (`gh*_…`, `github_pat_…`, `Bearer …`), the access key and the launch token by value and by pattern. An error that reaches a response carries the core's own message, an error code, and GitHub's status and error kind, never GitHub's text or a credential.

### 4. The VS Code webview and its bridge

The webview is the least trusted surface: it renders GitHub text. It runs under `default-src 'none'; connect-src 'none'; script-src 'nonce-…'; style-src ${cspSource} 'unsafe-inline'`, so it cannot reach any network. Inline styles are allowed because the toaster, Radix's scroll lock and the feedback widget add `<style>` elements at run time that cannot carry a nonce; that admits no script and, with images and fonts listed, no new destination. Every API call is a postMessage to the extension host's bridge, which allows only `/api/v1/*` paths and methods on a list, allows only listed headers, and passes the request to the in-process core through `app.fetch`, with no TCP port; the core audits every request that arrives this way as `via: vscode`. The token is read by the core's token provider inside the extension host when the core calls GitHub; no bridge message type has a field for it, and a test walks every message. An apply request from the webview has any `confirm` field stripped, and the host asks with a native modal (`showWarningMessage` with `modal: true`) before it sets `confirm: true` itself.

### 5. The write path

Every GitHub write on every surface is a plan (constitution I2, FR26):

1. **Create.** `POST /api/v1/plans` with `{action, workspace, targets[1..50], params?, texts?}`. The engine refuses an action the policy does not allow and any lane dispatch (§ 6) with 403 before a GitHub call. The core reads each target's observed state live (a run's status and conclusion; from P2 a head SHA, labels, a variable's value) and computes `plan_id` as a SHA-256 over the canonical form of the action, the params, every target's observed state, the creator's login, the workspace and the digests of any free text. It returns a preview: each target, its observed state, the server's own description of the effect and the plan id. Display text such as a title is read live for the preview and never stored. One login may hold at most 50 pending plans; a new plan past that cap is refused with 429 (`cap_exceeded`, with `retry_after_s` until the soonest expiry) before any GitHub read, so a shared bring-your-own-token core cannot be flooded with plans that push out other users' plans. A re-run of a directly dispatched run reads the run's workflow file at its head commit, so a renamed caller of a lane is refused like the lane itself (§ 6). A re-run of failed jobs is planned only where GitHub would make it: a failed, cancelled or timed-out run created within GitHub's 30-day re-run window, judged by GitHub's own clock (the `Date` header on the live read of the run), never the host's; a run that failed to start ran no job and is skipped.
2. **Store.** The stored plan holds no GitHub text and no token: free text is kept only as its SHA-256 (`texts_sha256`). It expires 15 minutes after creation.
3. **Confirm.** On every surface githubai ships, a person confirms before a plan is applied: in the web UI's confirm dialog (`ConfirmPlan.tsx`, the only component allowed to send `confirm: true`, held by a source test); in a native VS Code modal, which the extension host shows itself after stripping any `confirm` the webview sent; or (P1) at a CLI prompt that refuses without a TTY. MCP has no apply tool, and no flag confirms for a person. This guarantee is enforced by those surfaces, not by the HTTP API: the API applies a plan for any caller that holds a credential that could make the same write on GitHub anyway (the launch token, the access key or a bring-your-own token), and it does not claim to know whether a person or a script sent `confirm: true`.
4. **Apply.** `POST /api/v1/plans/{id}/apply` with `{confirm: true, texts?}`. The core refuses: without `confirm` (400); for a login or workspace other than the creator's (404 `not_found`, exactly as for a plan that does not exist, because a plan id is computable from public facts and its existence is not another login's to learn); after expiry (410); when the plan is not pending (409); when the user's live permission no longer allows the write, read with the acting token at apply time (403 `no_permission`; when an organization's SAML single sign-on has not authorized the token, 403 `sso_required` with GitHub's own authorization link, never `no_permission`); when the workspace's write slot is held (409 `write_slot_busy`); beyond 200 operations per hour per workspace (429 with `retry_after_s`), where refused applies count toward the hour like applied ones and the cap is checked before any GitHub read; when a supplied text's digest differs from the stored one; and when any target's state moved since the preview (409 `plan_moved`, naming each moved field), in which case nothing is written. Then it writes each operation with the signed-in user's own token, so GitHub's permission check is the authority and githubai's re-check only makes a refusal early and readable. GitHub refusing one operation (a 403 that is not a rate limit, or a 422) is that operation's own outcome, `github_refused`, audited as `refused`, and the remaining operations are still tried; a refused token, a spent rate limit, an SSO requirement or a lost network stops the rest without a call, because each would fail the same way.
5. **Audit.** Each applied operation writes one audit row, and a refused apply, or an operation GitHub refused, is audited as `refused`: time, login, workspace, `via`, action, target, plan id, outcome, GitHub's HTTP status and an error code. The server derives `via` from how the request authenticated, never from a client header (`x-githubai-via` is ignored for the audit): `vscode` (through the extension host's bridge), `key` (the launch token or the access key), `bearer` (a bring-your-own token) or `demo`. A row holds identifiers and digests, never GitHub text or a token.

The caps (50 operations per plan, 200 per hour per workspace, one write slot per workspace, 15-minute expiry) are the ceiling; a workspace policy may lower them and never raise them. P0 builds two actions, `run.rerun_failed` and `run.cancel`; the PRD lists the rest by phase. Merge and close are not plan actions in 1.0.

### 6. Lanes are reached by labels, and agents propose

No githubai surface dispatches the implement or auto-merge lanes directly, by `workflow_dispatch` or `repository_dispatch`. A manual dispatch of either skips its kill switch (`.github/workflows/claude-implement.yml:61-62`) and its label, which is the authorization a person with triage rights gives. The engine's lane denylist refuses `claude-implement.yml`, `claude-auto-merge.yml` and any workflow whose `uses:` calls them, on every transport, with 403 `lane_refused`. Lane controls (P2) are label plans made as the user. `tests/test_product_contract.py::test_lane_denylist_covers_label_gated_lanes` fails when a lane whose area declares a `trigger_label` in `profiles/_base.yml` and whose workflow has `workflow_dispatch` is missing from the denylist.

Agents propose and never apply through githubai (constitution I3). MCP (P1) runs over stdio with read tools, `brief`, `plan_propose` and `plans_list`, and has no apply tool; every piece of GitHub text in a result is wrapped and marked as untrusted data. The VS Code MCP server definition provider injects the token only in `resolveMcpServerDefinition`, never in a cached definition or a setting. A plan an agent proposes waits in the pending plans list until a person applies it on a confirm surface. An agent that can run code as the user and read a key or token is outside this boundary: it could write to GitHub with that credential directly, and an apply it sends to the HTTP API is audited by that credential (`key` or `bearer`), not as a person's confirm.

## Consequences

**Positive**

- No store, cache file or log can hold a GitHub token or GitHub text, and a test scans the store schema, every route response and the logs of a full plan and apply to prove it (`packages/core/test/custody.test.ts`).
- A preview cannot go stale into a write: anything that moved refuses the plan with 409 and says what moved.
- A plan id is useless to another login, and an old one expires.
- A page on another origin in the same browser cannot reach the local core: it fails the Host check, the Origin check or the key.
- A prompt-injected agent that reaches githubai through its MCP tools or the VS Code panel can at most propose; the confirm happens in a dialog or modal that githubai shows to the person.
- A client cannot tell the audit which surface it is: `via` follows the credential the request carried.
- Users of one bring-your-own-token container see only their own plans and audit rows, and one of them cannot flood the plan store or reset another's hourly count.

**Negative**

- Every apply re-reads its targets, which costs API calls and time.
- A plan expires after 15 minutes, so a slow review means planning again.
- Bring-your-own-token users paste a token per tab, and local users get a new launch token per restart.
- Nothing writes unattended from githubai's own surfaces. Unattended automation stays in the Actions lanes, behind their labels and kill switches.
- The HTTP API does not prove a person confirmed: a process holding the launch token, the access key or a GitHub token can apply a plan through it. That grants nothing the credential did not already allow, and the audit names the credential, but the person-confirms guarantee is only as strong as the surfaces that enforce it.
- The guards are re-implemented per host adapter (Node, the extension host, later the tab), so each adapter needs its own guard tests.

## Alternatives considered

- **Store tokens server-side, encrypted, with refresh.** Convenient, but credentials at rest break I4, and a breach exposes every user.
- **A session cookie for local mode.** A cookie is an ambient credential, so every cross-site request would carry it; a header token cannot be sent cross-site without a preflight.
- **The launch token in a query string.** It would reach server logs, browser history and `Referer` headers.
- **Treating a client-supplied `confirm: true` as proof that a person confirmed.** A script or an agent can set it, so githubai claims no such proof: the confirm is enforced where githubai controls the client (the web dialog, the webview strip with the native modal, no MCP apply tool), and the API's `confirm` only guards against an accidental apply.
- **Taking `via` from a client header.** Any client could claim `web` or `vscode`, so the audit would record a surface that never asked anyone. The server derives `via` from how the request authenticated instead.
- **A server-checked confirm proof for HTTP callers** (a per-plan nonce that only the web dialog posts back). Every HTTP caller already holds a credential that permits the same write on GitHub, so the nonce would protect a label in the audit, not the write; the credential-derived `via` records what the server can actually know.
- **Writing the launch token to `server.json` so a local client can attach.** Any process that can read the file could then drive the core; no P0 client reads it, and on Windows a file mode does not keep other accounts out. `server.json` keeps no credential; how a local client attaches is decided when one exists.
- **Writing without the live re-check.** It would write against moved state; the console's apply re-plans for the same reason.
- **Letting agents apply within an allowlist.** The confirm would come from the agent, which prompt-injected issue text can steer.
- **The token in the webview with `connect-src https://api.github.com`.** The webview renders attacker-controlled text, so it is the last place a token should be.
- **"Implement with Claude" as a `workflow_dispatch`.** It would bypass the kill switch and the label authorization.
- **A longer plan lifetime.** Older previews are likelier to have moved, and an unattended plan is a standing write.

## Supersedes / Superseded by

- Supersedes: none. It carries ADR 0007 decisions 5 and 6 in full; ADR 0007 stays the decision of record for the rebuild.
- Superseded by: none
