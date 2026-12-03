# Data handling

> Everything githubai's core stores, caches or writes to disk, per mode and surface, why, for how long, and what it never stores: the inventory the custody tests hold the code to.

This is the factual inventory of what the githubai core (`githubai serve`, the container and the VS Code extension) holds. It is written to be checked against the code: the `Store` interface in [`packages/core/src/types.ts`](../packages/core/src/types.ts) names every table, the stored documents are `PlanSchema` and `AuditRowSchema` in [`packages/engine/src/schemas/plans.ts`](../packages/engine/src/schemas/plans.ts), `packages/core/test/custody.test.ts` proves that no stored field, response or log line holds a token, and [`tests/test_product_contract.py`](../tests/test_product_contract.py) fails when a store table or an on-disk file exists that this page does not list (constitution I4, § 5). The GitHub App relay keeps its own inventory in [app/DATA-HANDLING.md](../app/DATA-HANDLING.md) until P4 replaces it. A phase tag such as P2 names the release that brings a part: P0 is 0.8.0, P1 0.9.0, P2 0.10.0, P4 1.0.0 ([rebuild plan](rebuild-plan.md) § 1).

## Never stored

- **GitHub tokens.** A user's token is read from the host's token source or the request's `Authorization` header, used for that request (or for the life of a write job the same user started, at most 50 operations) and dropped. No store table, file, cookie, browser storage the core writes, or log line holds one. [ADR 0008](adr/0008-token-custody-and-write-path.md) § 1 says where each surface keeps it instead.
- **GitHub content.** Titles, bodies, comments, review threads, diffs and job logs are read live for display and never stored. A plan that carries free text, such as a comment body, keeps only its SHA-256 (`texts_sha256`), and the apply refuses a text whose digest differs.
- **Claude credentials and model traffic.** githubai never reads, stores or proxies a Claude credential and calls no model.
- **githubai's own secrets.** The access key (`GITHUBAI_ACCESS_KEY`) is read from the environment and never written. The per-launch token is held in process memory and in the tab that opened it, and is never written to disk: not to `server.json`, not to any other file.

## Store tables

The core's `Store` keeps three tables. P0's memory store (and the VS Code default) holds them in process memory; the SQLite store (P2) holds the same columns. A new table is added here in the same pull request (constitution § 5).

| Table | Holds | Keyed and listed by | Retention |
| --- | --- | --- | --- |
| `plans` | `plan_id`, `action`, the server's own `title` and `description` (made from ids and states, never GitHub text), `workspace`, `created_by` (a login), `created_at`, `expires_at`, `via`, `state`, `items` (each target's repository, kind and number, its observed state such as a run's status and conclusion or a head SHA, the server's description and the REST method and path the apply makes), `counts`, `params`, `texts_sha256`, `warnings`, `proposed_by`, `applied_at`, `applied_by` | `plan_id`; listed only for the creator's login and workspace | A pending plan expires 15 minutes after creation. Memory store: until the process exits. SQLite (P2): pruned with the audit retention |
| `audit` | `id`, `at`, `login`, `workspace`, `via`, `action`, `plan_id`, `repo`, `target`, `outcome` (`ok`, `failed`, `refused`), GitHub's HTTP `status`, an `error` code, `texts_sha256` | Login and workspace; a bring-your-own-token user sees only their own rows | Memory store: until the process exits (the JSONL file below keeps the record). SQLite (P2): 90 days by default, exportable as JSONL |
| `write_slots` | A workspace, the id of the apply holding its single write slot, and the slot's expiry | Workspace | Released when the apply ends, or at its expiry if the process stopped mid-apply |

`via` in both tables says how the request authenticated, as the server derived it, never as a client claimed it: `vscode` (the extension host's bridge), `key` (the launch token or the access key), `bearer` (a bring-your-own token) or `demo`.

The hourly write cap (200 operations per workspace) is counted over `audit` rows, refused ones included, so retrying a refused apply spends the cap too. One login may hold at most 50 pending plans; a new plan past that is refused with 429 `cap_exceeded` before anything is read from GitHub. A store that keeps a separate counter lists it here.

## Files on disk

| File | Where | Holds | Retention |
| --- | --- | --- | --- |
| `audit.jsonl` | The data directory (`--data`; `/data` in the container; the extension's global storage in VS Code) | One audit row per line, the same fields as the `audit` table | Appended; kept until the operator deletes it (no rotation yet) |
| `server.json` | The data directory | The running core's process id, port, base URL (without the key), mode and version, so a local client on the same machine can find it. Never the launch token, the access key or a GitHub token | Written at start and removed at exit |

Both files are written with mode 0600 on macOS and Linux. On Windows a file mode sets only the read-only attribute, so both files take the data directory's access list: keep `--data` inside your user profile (for example under `%LOCALAPPDATA%`), where other accounts cannot read it. A per-user access list for Windows is planned for 0.9.0; `server.json` holds no credential either way, but `audit.jsonl` names the logins, repositories and actions of every applied write.

`githubai doctor` prints the data directory in use. githubai writes nothing else to disk: no credential (no GitHub token, access key or launch token), no cache file, no copy of GitHub content.

## Caches

All of them live in process memory only and are never written to disk.

| Cache | Holds | Lifetime |
| --- | --- | --- |
| Identity | The login, token kind and granted scopes behind a token, keyed by the token's SHA-256 | 5 minutes |
| GitHub responses (ETag) | Response bodies and their ETags, so a conditional request answered 304 costs no rate limit; keyed by a digest of the token and the request, so one token's responses are never served to another | Until the process exits or the cache evicts them |
| PR queue searches | Each open pull request a workspace's search found: repository, number, node id, URL, title (redacted, at most 300 characters), author login, labels, dates, draft, base and head branch names, and where the search goes on from; keyed by the token's digest and the workspace | A minute from the last page read; at most 200 searches |
| PR queue details | Each pull request's head commit, checks, mergeability, review decision, changed file paths, the description's task counts and up to five unticked task lines (at most 100 characters each), and the triage comment the lanes wrote (redacted, at most 4,000 characters), for the page to show; keyed by the token's digest and the pull request | Until the cache evicts them (at most 3,000); shown as stale once the pull request changes or `policy.prs.ttl_s` passes |

## In the browser

| Item | Where | Holds |
| --- | --- | --- |
| The per-launch token (local mode) | The tab's `sessionStorage`, read once from the URL fragment, which is then cleared from the address bar (the browser's history keeps the opened address; see [security.md](security.md#known-limitations)) | A key to this one core; it dies with the tab |
| The GitHub token (bring-your-own-token mode) | The tab's memory or `sessionStorage` | Sent only to the core that served the page; never `localStorage` and never a cookie |
| Preferences | `localStorage`, keys prefixed `githubai.` | Theme, density, sorting and similar choices; no credential and no GitHub text |

## Improve this page

The "Improve this page" dialog sends nothing by itself. When the person presses "Open a public issue on GitHub", it opens GitHub's new-issue form on bamr87/githubai, which is public, prefilled with: the kind of report, the page's name and route pattern from the route registry (`Repository`, `/repos/:owner/:repo`), the source file it is rendered from, the githubai version, the surface (browser or VS Code) and the person's own words (at most 4,000 characters). It never includes the page's address, its query, its title, the referrer, a repository or organization name, or the console log. When the workspace has private repositories, or githubai cannot tell, the dialog warns before the person writes. The issue is filed only if the person submits GitHub's form.

## Cookies

None before P4. Hosted mode (P4) adds one session cookie: AES-GCM sealed, HttpOnly, Secure, SameSite=Lax, holding the user's 8-hour GitHub token and the installations they may see, and no refresh token. It is listed here in full when it lands.

## Per mode

| Mode | Whose data | Where it goes |
| --- | --- | --- |
| Local (`githubai serve`) | The operator's | Memory store; `audit.jsonl` and `server.json` in the data directory |
| Bring-your-own-token (the container's default) | Each user's, keyed by their login: two tokens on one container see only their own plans and audit rows | Memory store; `audit.jsonl` in `/data` |
| Demo (`--demo`) | The fictional `acme` organization's recorded fixtures; no token, no network | Memory store only |
| VS Code | The editor user's | Memory store; `audit.jsonl` in the extension's global storage |

## Logs

The core writes structured JSON log lines to standard output and standard error through one redactor. A line may carry a time, a method and path, a status, a login, a workspace, a plan id and an error code. It never carries a GitHub token, the access key, the per-launch token or GitHub text; `packages/core/test/custody.test.ts` greps the logs of a full serve, plan and apply run to prove it, and `packages/core/test/redact.test.ts` holds the redactor's cases.

## Deletion

Stopping the process discards the memory store, every cache and every write slot. Deleting the data directory removes `audit.jsonl` and any `server.json` left by a crash. From P2 the audit has a 90-day default retention and a JSONL export.
