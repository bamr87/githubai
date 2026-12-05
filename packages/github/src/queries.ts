/**
 * The GraphQL documents the PR queue reads, named so recordings can match them (fixtures/demo/README.md):
 * `PrSearch` (every open pull request of a workspace, the cheap fields), `PrDetail` (the slow fields by node id,
 * in small batches) and `PrByNumber` (one pull request, both halves).
 *
 * Ported from hub tools/console/decision_index.py `_ITEM` and `SCAN_Q` :116-122 and tools/console/pr_queue.py
 * `DETAIL_FIELDS`, `DETAIL_Q` and `PR_Q` :84-102, de-fleeted: the gate label is a variable the policy names, not a
 * fixed label; the rollup's contexts also carry `pageInfo { hasNextPage }`, which tools/check_rollup.py needs to
 * prove a red was only a superseded cancellation.
 */

/** The fields of a search hit (decision_index.py `_ITEM` plus the pull request's draft and branches). */
const SEARCH_FIELDS = `id number title url createdAt updatedAt isDraft baseRefName headRefName
        author { login __typename }
        repository { nameWithOwner isPrivate isArchived }
        labels(first: 30) { nodes { name } }`;

/** `PrSearch($q, $n, $after)`: one page of a pull request search, with the point cost. */
export const PR_SEARCH_QUERY = `query PrSearch($q: String!, $n: Int!, $after: String) {
  search(query: $q, type: ISSUE, first: $n, after: $after) {
    issueCount
    pageInfo { hasNextPage endCursor }
    nodes {
      __typename
      ... on PullRequest {
        ${SEARCH_FIELDS}
      }
    }
  }
  rateLimit { cost remaining resetAt }
}`;

/** The slow fields of one pull request (pr_queue.py `DETAIL_FIELDS`); `gateLabel` only when asked. */
function detailFields(gateLabel: boolean): string {
  const gate = gateLabel ? "\n      gateLabel: label(name: $gateLabel) { name }" : "";
  return `id number updatedAt isDraft isCrossRepository mergeable mergeStateStatus reviewDecision headRefOid body
    autoMergeRequest { enabledAt }
    repository {
      nameWithOwner isPrivate isArchived mergeCommitAllowed squashMergeAllowed rebaseMergeAllowed
      defaultBranchRef { name }${gate}
    }
    files(first: 100) { totalCount nodes { path changeType } }
    reviewThreads(first: 100) { totalCount nodes { isResolved } }
    comments(last: 25) { nodes { databaseId url updatedAt author { login } body } }
    commits(last: 1) {
      nodes {
        commit {
          oid committedDate
          statusCheckRollup {
            state
            contexts(first: 100) {
              totalCount
              pageInfo { hasNextPage }
              nodes {
                __typename
                ... on CheckRun {
                  name status conclusion startedAt completedAt detailsUrl
                  checkSuite { workflowRun { databaseId event workflow { name } } }
                }
                ... on StatusContext { context state createdAt targetUrl }
              }
            }
          }
        }
      }
    }`;
}

/** `PrDetail($ids[, $gateLabel])`: the detail of a batch of pull requests by node id (pr_queue.py `DETAIL_Q`). */
export function prDetailQuery(opts: { gateLabel?: boolean } = {}): string {
  const gate = opts.gateLabel === true;
  return `query PrDetail($ids: [ID!]!${gate ? ", $gateLabel: String!" : ""}) {
  nodes(ids: $ids) {
    ... on PullRequest {
    ${detailFields(gate)}
    }
  }
  rateLimit { cost remaining resetAt }
}`;
}

/** `PrByNumber($owner, $name, $number[, $gateLabel])`: one pull request with both halves (pr_queue.py `PR_Q`). */
export function prByNumberQuery(opts: { gateLabel?: boolean } = {}): string {
  const gate = opts.gateLabel === true;
  return `query PrByNumber($owner: String!, $name: String!, $number: Int!${gate ? ", $gateLabel: String!" : ""}) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      title url state createdAt baseRefName headRefName
      author { login __typename }
      labels(first: 50) { nodes { name } }
    ${detailFields(gate)}
    }
  }
  rateLimit { cost remaining resetAt }
}`;
}

/**
 * A GitHub login, Enterprise Managed Users (`mona-cat_octo`) included: the engine's `LOGIN_PATTERN`, copied because
 * this package takes only types from the engine at run time (github/test/graphql.test.ts holds the two equal).
 */
export const SEARCH_LOGIN_RX = /^(?=[A-Za-z0-9_-]{1,39}(?![A-Za-z0-9_-]))[A-Za-z0-9][A-Za-z0-9-]*(?:_[A-Za-z0-9]+)?$/;

/**
 * The search string for every open pull request of a workspace: `org:` for an organization, `user:` for a
 * personal account (the repositories it owns), archived repositories left out, most recently updated first.
 */
export function workspacePrSearch(login: string, kind: "user" | "org"): string {
  if (!SEARCH_LOGIN_RX.test(login)) throw new TypeError("not a GitHub login");
  return `is:pr is:open archived:false ${kind === "org" ? "org" : "user"}:${login} sort:updated-desc`;
}
