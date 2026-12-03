# @bamr87/githubai-github

> githubai's thin GitHub client: REST and GraphQL over an injected `fetch`, with pagination, an in-memory ETag cache, a request budget, rate tracking, backoff, typed errors, the GHES base URL, and a fixture client for tests and `--demo`. No runtime dependencies; web-standard APIs only, so the same code runs in Node, a browser tab and the VS Code extension host.

The contract is `src/types.ts` (summarized in [../CONTRACTS.md](../CONTRACTS.md)); the core programs against `GithubClient` and never against `fetch`.

| Module | What it gives |
| --- | --- |
| `src/client.ts` | `createGithubClient({ tokenProvider, fetch, apiUrl, webUrl, maxRequests, cache, timeoutMs, retries, maxRetryWaitS, sleep, now })`: `rest`, `paginate` (with `keep`, which counts only the items it keeps toward `maxItems`), `graphql` (with a caller's shorter `timeoutMs`), `rate`, `budget` |
| `src/errors.ts` | `GithubError` kinds from GitHub's answers (`kindOf`, `errorFromResponse`, `retryAfterOf`), `isUpstreamTimeout`, `isGlobalFailure` |
| `src/token.ts` | `tokenKind` (classic, fine-grained, oauth, app-user, installation, unknown), `tokenDigest` and `sha256Hex` (Web Crypto), `scrubTokens` |
| `src/urls.ts` | `githubUrls` (github.com, `*.ghe.com`, GHES under `/api/v3`; an `http:` API base is refused unless its host is loopback), `ghPath` (encodes every value, refuses `.` and `..`) |
| `src/cache.ts` | `createEtagCache` (bounded, least recently used out), `cacheKey` |
| `src/graphql.ts` | `operationName`, `graphqlPages` (a connection read page by page, the page halved on a time-out), `inHalves` (a batch split in two on a time-out) |
| `src/queries.ts` | The PR queue's GraphQL documents: `PR_SEARCH_QUERY`, `prDetailQuery`, `prByNumberQuery`, and `workspacePrSearch` (any GitHub login, Enterprise Managed Users' `_shortcode` included) |
| `src/fixtures.ts` | `fixtureClient(recordings)`, `fixtureFetch`, `mergeRecordings`, `asRecordings` |
| `src/demo.ts` | `DEMO`, `demoRecordings()`, `demoClient()`: the fictional `acme` organization in [fixtures/demo/](fixtures/demo/README.md) |

## Behaviour worth knowing

- **Token custody.** The token is asked of the `tokenProvider` on every request and sent only as `Authorization: Bearer` to the configured API origin. It is never stored, logged, returned, put in an error or used as a cache key (the cache is keyed by its SHA-256). A caller's `Authorization` or `Cookie` header is dropped. A path with a `.` or `..` segment, or an absolute URL (a `Link`) outside the API base, is refused before anything is sent. A provider that answers `null` makes anonymous requests, which GitHub answers for public data.
- **ETags.** A GET answered 200 with an ETag is cached; the next identical GET sends `If-None-Match`, and a 304 (free against the rate limit) answers from the cache with `fromCache: true` and the cached status. `etag: false` skips the cache; a string `etag` is sent as given and a 304 then answers `status: 304` with null data.
- **SAML single sign-on.** A 403, or the 404 GitHub uses to hide an organization, with `X-GitHub-SSO: required; url=…` is kind `sso_required` and carries `sso { url, organization }`, the link kept only on the client's web origin; it stops a read like a refused token. `X-GitHub-SSO: partial-results` on a list makes `paginate` answer `truncated` with `ssoPartial` (the organization ids), and puts `sso` on a GraphQL result. `ssoOf(headers, webUrl)` reads the header.
- **Time budgets.** `graphqlPages` takes `left()` (milliseconds left of the caller's share): it starts no page with none left, or with less than the last page took, bounds each request by what is left, and says `budget` with `next`, the cursor a later call goes on from (`after`, with `offset` for the nodes it already holds). `paginate` keeps GitHub's `Date` header of the first page as `date`.
- **Budget.** `maxRequests` caps the requests one client sends (each retry and each page counts); past it the client throws `kind: "budget"` without sending and counts `refused`. `graphqlPoints` adds each answer's `rateLimit.cost`, or 1 when the query did not ask for it.
- **Rate limits.** `rate(resource)` is the last `x-ratelimit-*` state seen for `core`, `graphql`, `search` and so on; the client never refuses on it, so a caller applies its own floor. A spent primary limit throws `rate_limited` with `retryAfterS` until the reset. A secondary limit (403 or 429 with `Retry-After`, or GitHub's "secondary rate limit" message) is retried up to `retries` times when the wait is at most `maxRetryWaitS` (default 5 s); a longer wait, or no `Retry-After` (assumed 60 s), throws `secondary_rate_limited` with `retryAfterS`.
- **Time-outs.** Each request gives up after `timeoutMs` (20 s) as a `network` error; a caller's `AbortSignal` aborts with the caller's reason, never as a `GithubError`. A 502, 503 or 504, or a GraphQL "timed out" or "something went wrong" with no data, is an upstream time-out: `paginate` and `graphqlPages` halve the page (never under 10, keeping a numbered page's offset), and `inHalves` splits a batch.
- **GraphQL.** Errors beside data are returned in `errors`; `strict: true` throws on any. Errors with no data throw `kind: "graphql"`; a `RATE_LIMITED` error throws `rate_limited`.

## Checks

From `packages/`: `npm test -w github` (or `npx vitest run --project github`), `npx tsc -b github github/test`, `npx biome check github`.
