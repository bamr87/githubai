# The demo fixtures

> Recorded GitHub answers for a fictional organization, `acme`, as its member `octo-demo` sees it: what `githubai serve --demo` serves, what the core's route tests read and what the verify scenarios drive. No token, no network, no real data.

Written to GitHub's documented REST (API version 2022-11-28) and GraphQL response shapes, trimmed to the fields a reader uses. Every URL is on the reserved `github.example` and `*.example` domains (RFC 2606), so no link in the demo reaches a real account; every avatar is an inline SVG data URI, so the demo needs no network (the core's CSP needs `img-src data:`). `packages/github/test/demo.test.ts` holds the world consistent (REST and GraphQL tell one story) and fictional (reserved hosts only, no fleet literal, nothing shaped like a token).

## Using them

```ts
import { DEMO, demoClient, demoRecordings, fixtureClient, mergeRecordings } from "@bamr87/githubai-github";

const gh = demoClient();                       // the real client over the recordings; anonymous
const gh2 = demoClient({ tokenProvider: async () => "ghp_test_xxx" });   // calls[i].bearerSha256 says which token acted
const moved = mergeRecordings({ rest: [{ path: "/repos/acme/web/actions/runs/90009", body: { /* ... */ } }] }, demoRecordings());
```

`demoClient()` is `fixtureClient(demoRecordings(), { apiUrl: "https://api.github.example", webUrl: "https://github.example" })`. `fixtureClient` is `createGithubClient` over a fake `fetch`, so pagination, the ETag cache, rate tracking, `GithubError` and GraphQL errors behave as they do against GitHub. `client.calls` lists every request (method, path, query, GraphQL operation and variables, status, whether a recording matched, and the SHA-256 of the bearer token, never the token).

| File | Holds |
| --- | --- |
| `account.json` | The signed-in user, the organizations and memberships, `/rate_limit` |
| `repos.json` | Repository lists, each repository, its labels |
| `issues.json` | Open issues and open pull requests per repository |
| `actions.json` | Workflow runs, each run, its jobs, workflows, and the re-run and cancel writes |
| `graphql.json` | The PR queue's GraphQL operations |
| `nodes.json` | The pull request nodes `PrDetail` and `PrByNumber` answer from |

Each file is a recordings document (`{ rest?, graphql?, nodes? }`, checked by `asRecordings`); `demoRecordings()` merges them and hands every caller its own copy.

## Matching rules

- **REST:** method (default `GET`) and path exactly, where the path is the API path without the base and without the query (`/repos/acme/web/actions/runs`). A recording's `query` lists the keys that must match; keys it does not name are ignored, so `GET /repos/acme/web/issues?state=open&sort=updated` answers from the `/repos/acme/web/issues` recording. Filters are therefore not applied: the lists hold what the demo shows.
- **Paging:** `page` and `per_page` are applied by the fixture to a list body (an array, or an object with `total_count` and one array): GitHub's default page of 30, at most 100, and a `Link` header when there are more pages.
- **GraphQL:** by the operation name of the document (`query PrSearch(...)` is `PrSearch`; an anonymous query matches nothing) and the recording's `variables`, each of which must match.
- **Matchers:** a literal (compared as JSON; as text for a query value) or `{ "$match": "<regex>" }`.
- **Ties:** the recording that names the most keys wins; among equals, the first listed (`mergeRecordings` puts earlier sets first, so overrides go first).
- **Misses:** REST answers `404 Not Found` and GraphQL a `NOT_FOUND` error with no data, as GitHub does; `calls[i].matched` is false.
- **Live reads:** recordings are read when a request arrives, so a test can change one between two calls (a run that moved between plan and apply). A GET 200 carries an ETag computed from its body, so a changed body is never served from the cache.
- **Rate:** every answer carries `x-ratelimit-*` headers (core and GraphQL 5,000, search 30) counting down per request; a recording's own headers win.

## The world

The signed-in user is `octo-demo` (scopes `read:org, repo, workflow`, from the `x-oauth-scopes` header of `GET /user`). The workspace switcher shows three workspaces: `octo-demo` (the user's account), `acme` (role `member`) and `acme-labs` (role `admin`).

| Repository | Visibility | `octo-demo`'s permission | Notes |
| --- | --- | --- | --- |
| `acme/web` | public | admin | The Repo page's first repository: 3 issues, 5 open pull requests, 11 runs, 4 workflows (one `disabled_manually`); squash merges only |
| `acme/api` | private | maintain | 2 issues, 2 pull requests, a running Docker build |
| `acme/docs` | public | push | 1 issue, 1 approved pull request with a commit status |
| `acme/infra` | private | admin | 1 issue, 1 pull request touching `.github/workflows/`, a queued run |
| `acme/mobile` | private | pull | Read-only: a re-run is refused by GitHub with 403, so the UI must disable it |
| `acme/legacy-billing` | private | pull | Archived, default branch `master`, a workflow `disabled_inactivity` |
| `octo-demo/dotfiles` | public | admin (owner) | 1 issue, no workflows, no runs |
| `acme-labs/sandbox` | public | admin | 1 issue, a failed run |

### Open pull requests (all in `acme`; `octo-demo` and `acme-labs` have none)

| Pull request | Node id | Case for the PR queue |
| --- | --- | --- |
| `acme/web#41` | `PR_kwDEMOacmeweb0041` | Approved, clean, but GitHub's rollup is `FAILURE` only because a cancelled run (90005) was superseded by a later run of the same checks (90007): the queue must show it green |
| `acme/web#43` | `PR_kwDEMOacmeweb0043` | Draft, checks running, an unticked task in the description |
| `acme/web#44` | `PR_kwDEMOacmeweb0044` | Dependabot (a `Bot`, `dependabot` in GraphQL and `dependabot[bot]` in REST), behind its base |
| `acme/web#45` | `PR_kwDEMOacmeweb0045` | Release Please (`release-please--branches--main`, by `github-actions`) |
| `acme/web#46` | `PR_kwDEMOacmeweb0046` | Changes `.github/workflows/ci.yml` (gated by the default policy), a failing test job, review required from `octo-demo`, one unresolved thread |
| `acme/api#112` | `PR_kwDEMOacmeapi0112` | `octo-demo`'s own: conflicting (`DIRTY`), changes requested, lint failing, two unresolved threads, an unticked task |
| `acme/api#115` | `PR_kwDEMOacmeapi0115` | Dependabot with a `security` label, clean and green |
| `acme/docs#27` | `PR_kwDEMOacmedocs0027` | Approved and green, with a `StatusContext` beside its check run |
| `acme/infra#9` | `PR_kwDEMOacmeinfr0009` | Changes `.github/workflows/plan.yml` (gated), a queued check, review required |
| `acme/mobile#58` | `PR_kwDEMOacmemobi0058` | Labelled `do-not-merge` (a default hold label), changes requested, in a repository `octo-demo` can only read |

### Runs

| Run | Repository | Workflow | Event | Status, conclusion | Pull request |
| --- | --- | --- | --- | --- | --- |
| 90001 | `acme/web` | CI | push to `main` | completed, success | |
| 90002 | `acme/web` | Release | push to `main` | completed, success | |
| 90003 | `acme/web` | CI | pull_request | completed, success | #45 |
| 90004 | `acme/web` | CI | pull_request | completed, success | #44 |
| 90005 | `acme/web` | CI | pull_request | completed, cancelled | #41 (superseded) |
| 90006 | `acme/web` | CodeQL | pull_request | completed, success | #41 |
| 90007 | `acme/web` | CI | pull_request | completed, success | #41 |
| 90008 | `acme/web` | CI | pull_request | completed, failure | #46 |
| 90009 | `acme/web` | CI | pull_request | in_progress | #43 |
| 90010 | `acme/web` | CI | push to `main` | in_progress | |
| 90011 | `acme/web` | CodeQL | schedule | queued | |
| 91001 | `acme/api` | CI | push to `main` | completed, success | |
| 91002 | `acme/api` | CI | pull_request | completed, success | #115 |
| 91003 | `acme/api` | CI | pull_request | completed, failure | #112 |
| 91004 | `acme/api` | Docker | push to `main` | in_progress | |
| 92001 | `acme/docs` | Pages | push to `main` | completed, success | |
| 92002 | `acme/docs` | Pages | pull_request | completed, success | #27 |
| 93001 | `acme/infra` | Terraform plan | push to `main` | completed, success | |
| 93002 | `acme/infra` | Terraform plan | pull_request | queued | #9 |
| 94001 | `acme/mobile` | Android CI | pull_request | completed, success | #58 |
| 94002 | `acme/mobile` | Android CI | push to `main` | completed, failure | |
| 95001 | `acme/legacy-billing` | Build | push to `master` | completed, success | |
| 96001 | `acme-labs/sandbox` | Tests | push to `main` | completed, failure | |

Job ids are the run id times ten plus the job's position (run 90008's jobs are 900081, 900082 and 900083), and each job lists its steps; a queued job has none.

## What the core calls

Every path below is recorded; anything else answers 404. `paginate` the lists (`itemsKey` for the wrapped ones).

| Core route | GitHub call | Notes |
| --- | --- | --- |
| `GET /api/v1/session` | `GET /user` | `login`, `name`, `avatar_url`; scopes from the `x-oauth-scopes` header; the rate from the `x-ratelimit-*` headers (`GET /rate_limit` is recorded too) |
| `GET /api/v1/workspaces` | `GET /user`, `GET /user/memberships/orgs` | `organization` and `role` (`admin` or `member`) per membership; `GET /user/orgs`, `GET /orgs/{org}` and `GET /users/{login}` are recorded too |
| `GET /api/v1/repos?workspace=acme` | `GET /orgs/acme/repos` | Six repositories with `permissions` (also `acme-labs`) |
| `GET /api/v1/repos?workspace=octo-demo` | `GET /user/repos?affiliation=owner` | The user's own repositories, private ones included. `GET /user/repos` without `affiliation` answers all eight repositories the user can reach, as GitHub's default does; `GET /users/octo-demo/repos` the public ones |
| `GET /api/v1/repos/{o}/{r}` | `GET /repos/{o}/{r}` | `allow_merge_commit`, `allow_squash_merge` and `allow_rebase_merge` only where `octo-demo` can push, as GitHub sends them; `GET /repos/{o}/{r}/labels` is recorded too |
| `…/issues` | `GET /repos/{o}/{r}/issues` | Pull requests are in the list with a `pull_request` key, as GitHub returns them: filter them out |
| `…/pulls` | `GET /repos/{o}/{r}/pulls` | |
| `…/runs` | `GET /repos/{o}/{r}/actions/runs` | `itemsKey: "workflow_runs"`; `total_count` |
| `…/runs/{run_id}/jobs` | `GET /repos/{o}/{r}/actions/runs/{run_id}/jobs` | `itemsKey: "jobs"` |
| `…/workflows` | `GET /repos/{o}/{r}/actions/workflows` | `itemsKey: "workflows"`; each `GET /repos/{o}/{r}/actions/workflows/{id}` is recorded too |
| Plan create and apply, observed state | `GET /repos/{o}/{r}/actions/runs/{run_id}` | The run's `status`, `conclusion`, `path`, `head_sha` |
| Apply, the live permission re-check | `GET /repos/{o}/{r}` | `permissions.push` |
| Apply `run.rerun_failed` | `POST /repos/{o}/{r}/actions/runs/{run_id}/rerun-failed-jobs` | 201 for 90005, 90008, 91003 and 96001; 403 for 94002 (`acme/mobile` is read-only) |
| Apply `run.cancel` | `POST /repos/{o}/{r}/actions/runs/{run_id}/cancel` | 202 for 90009, 90010, 90011, 91004 and 93002; 409 ("Cannot cancel a workflow run that is completed.") for 90008, 91003 and 96001 |
| `GET /api/v1/prs?workspace=` | GraphQL `PrSearch`, then `PrDetail` | Below |

### GraphQL operations

Send the documents in `src/queries.ts` (or any document with the same operation name); the fixture matches the name and these variables.

| Operation | Document | Variables | Answers |
| --- | --- | --- | --- |
| `PrSearch` | `PR_SEARCH_QUERY` | `q` with `workspacePrSearch(login, kind)` (`is:pr is:open archived:false org:acme sort:updated-desc`), `n`, `after` | The search matches `org:acme`, `org:acme-labs` or `user:octo-demo` anywhere in `q`; one page (`hasNextPage` false) whatever `n` is, newest first: 10 hits for `acme`, none for the others |
| `PrDetail` | `prDetailQuery()` or `prDetailQuery({ gateLabel: true })` | `ids` (and `gateLabel`) | `nodes` in the order of `ids` from `nodes.json`; an unknown id is `null` with a `NOT_FOUND` error, as GitHub answers |
| `PrByNumber` | `prByNumberQuery()` | `owner`, `name`, `number` | `repository.pullRequest` from `nodes.json`; `null` and a `NOT_FOUND` error for an unknown number or repository |

Each node carries every field the three documents ask for: the search fields (`id`, `number`, `title`, `url`, `createdAt`, `updatedAt`, `isDraft`, `baseRefName`, `headRefName`, `author { login __typename }`, `repository { nameWithOwner isPrivate isArchived }`, `labels`) and the detail fields (`mergeable`, `mergeStateStatus`, `reviewDecision`, `headRefOid`, `body`, `isCrossRepository`, `autoMergeRequest`, the repository's merge settings and `defaultBranchRef`, `gateLabel` (always `null`: no demo repository has a gate label), `files`, `reviewThreads`, `comments(last: 25)`, and the head commit's `statusCheckRollup` with every context, `totalCount` and `pageInfo { hasNextPage: false }`). Check runs carry `checkSuite.workflowRun { databaseId event workflow { name } }`, and each `databaseId` is a run in `actions.json` on the same head SHA.

## Changing them

Edit the JSON by hand and keep the story consistent: a pull request's number, head SHA and node id agree across `issues.json`, `nodes.json` and `graphql.json`; a check run's run id exists in `actions.json`; `open_issues_count` counts open issues and pull requests. `npm test -w github` checks all of that, the reserved domains and the absence of fleet literals.
