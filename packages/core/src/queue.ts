/**
 * The PR queue's reader (FR18): every open pull request of a workspace in one search, the slow fields of each in
 * small parallel batches inside a time budget, then the engine's `build()`. A slow GitHub yields a dated, partial
 * answer that says what it could not read, never a hung request and never a green it did not see (NFR6).
 *
 * Ported from hub tools/console/pr_queue.py `detail_record` :152, `read_details` :199-247 and `queue` (its read
 * half, :281-361), and tools/console/decision_index.py `item_record` :353 and `search_all` :305, on the GitHub client
 * instead of `gh`: the gate label is the policy's (`policy.gate.labels[0]`), not a fixed one, and the detail cache is
 * memory keyed by the token's digest, so two people on one core never share a read.
 */
import {
  build,
  type CheckContext,
  type Policy,
  type PrDetail,
  type PrQueue,
  type PrRecord,
  tasksOf,
  triageMarker,
} from "@bamr87/githubai-engine";
import {
  type GithubClient,
  ghPath,
  isGithubError,
  isGlobalFailure,
  isUpstreamTimeout,
  prDetailQuery,
} from "@bamr87/githubai-github";
import { CoreError } from "./errors";
import { isRaw } from "./map";
import { type QueueError, readSearch, SEARCH_SHARE, type SearchCache, searchCache } from "./queue-search";
import { redact } from "./redact";

export {
  MAX_PRS,
  recordOf,
  SEARCH_SHARE,
  SEARCH_TTL_MS,
  type SearchCache,
  type SearchEntry,
  searchCache,
  TITLE_CHARS,
} from "./queue-search";

type Raw = Record<string, unknown>;

/** The longest triage comment kept, after redaction (pr_queue.py). */
export const TRIAGE_CHARS = 4000;
/** The most detail records the memory cache keeps across tokens. */
export const DETAIL_CACHE_MAX = 3000;
/** The most errors a queue reports. */
const MAX_ERRORS = 10;
/** A detail request's shortest time limit: the first round of batches is read even when the search used the time. */
const MIN_DETAIL_REQUEST_MS = 5000;

const rec = (v: unknown): Raw => (isRaw(v) ? v : {});
const text = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
const nodesOf = (v: unknown): Raw[] => {
  const n = rec(v).nodes;
  return Array.isArray(n) ? n.filter(isRaw) : [];
};

/** What hub decision_index.py HINTS says, de-fleeted: what a person can do about each failure. */
export const HINTS: Record<string, string> = {
  unauthorized: "GitHub refused the token: sign in again, or use another token",
  forbidden: "GitHub refused the search for this token: it may need the `repo` scope or the organization's approval",
  rate_limited: "GitHub's rate limit is spent; ask again after it resets",
  secondary_rate_limited: "GitHub's secondary rate limit was hit; ask again in a minute",
  network: "GitHub is not reachable from this core",
  budget: "the time budget ran out; ask again and the queue reads what is still old",
  truncated: "GitHub's search stops at 1,000 results; open the busiest repositories one by one",
  cap: "the queue reads at most 1,000 pull requests",
  sso_required:
    "an organization uses SAML single sign-on and this token is not authorized for it: authorize the token on GitHub, then ask again",
};

const CONTEXT_KEYS = [
  "__typename",
  "name",
  "status",
  "conclusion",
  "startedAt",
  "completedAt",
  "detailsUrl",
  "checkSuite",
  "context",
  "state",
  "createdAt",
  "targetUrl",
] as const;

/**
 * One pull request's detail as the model reads it (pr_queue.py `detail_record`). The description is read for its
 * task list and not kept; the triage comment (found by the policy's marker) is kept redacted and cut short, for the
 * person to read, never as an instruction. Questions (`decisions`) arrive in P2.
 */
export function detailOf(node: Raw, readAt: string, policy: Policy): PrDetail {
  const repo = rec(node.repository);
  const files = rec(node.files);
  const commit = rec(rec(nodesOf(node.commits)[0]).commit);
  const rollup = rec(commit.statusCheckRollup);
  const marker = triageMarker(policy);
  const comments = nodesOf(node.comments);
  let triage: PrDetail["triage"] = null;
  for (let i = comments.length - 1; i >= 0; i--) {
    const c = comments[i] as Raw;
    const body = String(c.body ?? "");
    if (body.includes(marker)) {
      triage = { body: redact(body).slice(0, TRIAGE_CHARS), url: text(c.url), updated_at: text(c.updatedAt) };
      break;
    }
  }
  const repoFacts: NonNullable<PrDetail["repo"]> = {
    merge_commit: typeof repo.mergeCommitAllowed === "boolean" ? repo.mergeCommitAllowed : null,
    squash: typeof repo.squashMergeAllowed === "boolean" ? repo.squashMergeAllowed : null,
    rebase: typeof repo.rebaseMergeAllowed === "boolean" ? repo.rebaseMergeAllowed : null,
    private: typeof repo.isPrivate === "boolean" ? repo.isPrivate : null,
    default_branch: text(rec(repo.defaultBranchRef).name),
  };
  // Only a read that asked says whether the label exists; an absent key stays unknown.
  if ("gateLabel" in repo) repoFacts.gate_label = Boolean(repo.gateLabel);
  // GitHub returns the first 100 checks: only "no next page" and a count no larger than what came back prove the rest
  // were all read (hub tools/check_rollup.py `corrected_state` keeps GitHub's state otherwise). No rollup, no checks.
  const ctx = rec(rollup.contexts);
  const ctxNodes = Array.isArray(ctx.nodes) ? ctx.nodes : [];
  const ctxTotal = typeof ctx.totalCount === "number" ? ctx.totalCount : null;
  const ctxComplete = !isRaw(commit.statusCheckRollup)
    ? true
    : rec(ctx.pageInfo).hasNextPage === false && (ctxTotal === null || ctxTotal <= ctxNodes.length);
  return {
    read: true,
    read_at: readAt,
    head_sha: text(commit.oid) ?? text(node.headRefOid),
    head_at: text(commit.committedDate),
    mergeable: text(node.mergeable),
    merge_state: text(node.mergeStateStatus),
    review: text(node.reviewDecision),
    repo: repoFacts,
    files: nodesOf(files)
      .filter((f) => text(f.path))
      .map((f) => ({ path: text(f.path), change: text(f.changeType) })),
    files_total: typeof files.totalCount === "number" ? files.totalCount : null,
    contexts: nodesOf(rollup.contexts).map((c) => {
      const out: Raw = {};
      for (const k of CONTEXT_KEYS) if (k in c) out[k] = c[k];
      return out as CheckContext;
    }),
    contexts_complete: ctxComplete,
    contexts_total: ctxTotal,
    rollup: text(rollup.state),
    triage,
    tasks: tasksOf(typeof node.body === "string" ? node.body : null),
    unresolved_threads: nodesOf(node.reviewThreads).filter((t) => t.isResolved !== true).length,
    decisions: [],
  };
}

// ---------------------------------------------------------------------------------------------------------
// The detail cache: memory only, keyed by the token's digest and the pull request's node id
// ---------------------------------------------------------------------------------------------------------

interface CachedDetail {
  detail: PrDetail;
  /** The pull request's `updatedAt` the detail was read for: a later update makes it old. */
  forUpdatedAt: string | null;
  readMs: number;
}

export function detailCache(max = DETAIL_CACHE_MAX) {
  const map = new Map<string, CachedDetail>();
  return {
    get(key: string): CachedDetail | undefined {
      return map.get(key);
    },
    set(key: string, value: CachedDetail): void {
      map.delete(key);
      map.set(key, value);
      while (map.size > max) {
        const oldest = map.keys().next().value;
        if (oldest === undefined) break;
        map.delete(oldest);
      }
    },
    get size(): number {
      return map.size;
    },
  };
}
export type DetailCache = ReturnType<typeof detailCache>;

function fresh(hit: CachedDetail | undefined, r: PrRecord, ttlMs: number, nowMs: number): boolean {
  return Boolean(hit && hit.forUpdatedAt === (r.updated_at ?? null) && nowMs - hit.readMs <= ttlMs);
}

// ---------------------------------------------------------------------------------------------------------
// The queue
// ---------------------------------------------------------------------------------------------------------

/** The caches a core keeps for its PR queues: detail records and searches, both keyed by the token's digest. */
export interface QueueCaches {
  detail: DetailCache;
  search: SearchCache;
}

export function queueCaches(): QueueCaches {
  return { detail: detailCache(), search: searchCache() };
}

export interface QueueRead {
  github: GithubClient;
  workspace: string;
  kind: "user" | "org";
  policy: Policy;
  /** The clock the model reads (ages, staleness). */
  now: Date;
  /** Milliseconds since some origin, for the time budget. */
  clock: () => number;
  cache: DetailCache;
  /** The searches kept across requests; without one, every request searches from the first page. */
  searches?: SearchCache;
  /** The acting token's digest: the caches' namespace. */
  digest: string;
  /** Read the search and every detail again, whatever the caches hold. */
  force?: boolean;
  /**
   * The workspace is another account's (not the signed-in login's): an empty search then asks GitHub whether the
   * account exists, and a 404 refuses the queue as /repos does, rather than answering an empty, complete queue.
   */
  checkOwner?: boolean;
  /** Redacts what GitHub said (token shapes and the acting token's value) before it reaches the answer. */
  redact?: (text: string) => string;
}

function errorOf(stage: string, error: unknown, clean: (text: string) => string): QueueError {
  if (isGithubError(error)) return { stage, kind: error.kind, message: clean(error.message).slice(0, 300) };
  return {
    stage,
    kind: "error",
    message: clean(error instanceof Error ? error.message : String(error)).slice(0, 300),
  };
}

/**
 * Whether an account of that login exists for this token (`GET /users/{login}`): false on a 404, which is what /repos
 * answers for it too. Any other failure is thrown (the caller answers it as GitHub's).
 */
async function ownerExists(gh: GithubClient, login: string): Promise<boolean> {
  try {
    await gh.rest("GET", ghPath`/users/${login}`);
    return true;
  } catch (error) {
    if (isGithubError(error) && error.notFound) return false;
    throw error;
  }
}

/**
 * The queue for one workspace inside the policy's time budget (pr_queue.py `queue`, its read half). The search gets
 * at most `SEARCH_SHARE` of the budget and is kept for `SEARCH_TTL_MS` per token and workspace (a search the budget
 * cut short goes on from where it stopped on the next request); the detail of what is missing is read first, the
 * pull request updated most recently first, within what is left, and what was not read is said, never shown green.
 */
export async function readQueue(q: QueueRead): Promise<PrQueue> {
  const t0 = q.clock();
  const budgetMs = q.policy.prs.budget_s * 1000;
  const left = () => budgetMs - (q.clock() - t0);
  const clean = q.redact ?? ((text: string) => redact(text));
  const errors: QueueError[] = [];
  const warnings: string[] = [];
  const note = (e: QueueError) => {
    if (errors.length < MAX_ERRORS) errors.push(e);
  };
  const nowMs = q.now.getTime();

  // 1. Every open pull request of the workspace: the cheap fields, in pages, within the search's share.
  const searched = await readSearch({
    github: q.github,
    workspace: q.workspace,
    kind: q.kind,
    digest: q.digest,
    cache: q.searches ?? searchCache(1),
    nowMs,
    force: Boolean(q.force),
    left: () => budgetMs * SEARCH_SHARE - (q.clock() - t0),
    clean,
  });
  for (const e of searched.errors) note(e);
  const entry = searched.entry;
  const records: PrRecord[] = entry ? [...entry.records] : [];
  // A kept search says again what it could not list (this request's own read said it already).
  if (searched.reused && entry?.lasting) note({ stage: "search", ...entry.lasting });
  if (searched.reused && entry?.sso) {
    note({
      stage: "search",
      kind: "sso_required",
      message:
        "GitHub left out the pull requests of organizations that use SAML single sign-on this token is not authorized for",
    });
  }

  // An empty, finished search of another account's workspace: GitHub answers an unknown owner with no results and no
  // error, so ask whether the account exists (once per search kept), and answer a missing one 404 as /repos does.
  if (q.checkOwner && entry?.finished && !records.length && !searched.errors.length) {
    if (entry.owner === undefined) entry.owner = await ownerExists(q.github, q.workspace);
    if (!entry.owner) {
      throw new CoreError(
        "not_found",
        `GitHub has no account ${q.workspace}, or hides it from this account (404 on GET /users/${q.workspace})`,
        { github: { status: 404, kind: "not_found" } },
      );
    }
  }

  // 2. The slow fields of every pull request whose detail is missing or old: missing first, then non-drafts, the most
  // recently updated first, so a large workspace shows its newest pull requests first and the next request reads on.
  const ttlMs = q.policy.prs.ttl_s * 1000;
  const keyOf = (id: string) => `${q.digest}|${id}`;
  const updatedMs = (r: PrRecord) => {
    const t = Date.parse(r.updated_at ?? "");
    return Number.isNaN(t) ? 0 : t;
  };
  const want = records
    .filter((r) => q.force || !fresh(q.cache.get(keyOf(r.id as string)), r, ttlMs, nowMs))
    .sort((a, b) => {
      const ma = Number(q.cache.get(keyOf(a.id as string)) !== undefined);
      const mb = Number(q.cache.get(keyOf(b.id as string)) !== undefined);
      if (ma !== mb) return ma - mb;
      const da = Number(Boolean(a.draft)) - Number(Boolean(b.draft));
      if (da) return da;
      return updatedMs(b) - updatedMs(a);
    });
  const byId = new Map(records.map((r) => [r.id as string, r]));
  const gateLabel = q.policy.gate.labels[0] ?? null;
  const query = prDetailQuery({ gateLabel: gateLabel !== null });
  let read = 0;
  let halted: unknown = null;
  let outOfTime = false;
  let started = 0;
  const chunks: string[][] = [];
  const size = q.policy.prs.detail_batch;
  const workers = Math.min(q.policy.prs.concurrency, Math.ceil(want.length / size));
  for (let i = 0; i < want.length; i += size) chunks.push(want.slice(i, i + size).map((r) => r.id as string));

  const readChunk = async (ids: string[]): Promise<void> => {
    const vars: Record<string, unknown> = { ids };
    if (gateLabel !== null) vars.gateLabel = gateLabel;
    const res = await q.github.graphql<Raw>(query, vars, { timeoutMs: Math.max(MIN_DETAIL_REQUEST_MS, left()) });
    for (const p of res.errors.slice(0, 2))
      note({ stage: "detail", kind: "graphql_partial", message: clean(p.message) });
    const readAt = new Date(nowMs).toISOString().replace(/\.\d{3}Z$/, "Z");
    const nodes = Array.isArray(res.data.nodes) ? res.data.nodes : [];
    for (const node of nodes) {
      if (!isRaw(node) || typeof node.id !== "string" || !byId.has(node.id)) continue;
      const r = byId.get(node.id) as PrRecord;
      q.cache.set(keyOf(node.id), {
        detail: detailOf(node, readAt, q.policy),
        forUpdatedAt: r.updated_at ?? null,
        readMs: nowMs,
      });
      read += 1;
    }
  };

  const worker = async (): Promise<void> => {
    for (;;) {
      const ids = chunks.shift();
      if (!ids) return;
      if (halted !== null) continue;
      // One round of batches is read whatever the search spent; after it, a batch starts only with time left.
      if (left() <= 0 && started >= workers) {
        outOfTime = true;
        continue;
      }
      started += 1;
      try {
        await readChunk(ids);
      } catch (error) {
        if (isUpstreamTimeout(error) && ids.length > 1 && left() > 0) {
          const mid = Math.floor(ids.length / 2);
          chunks.unshift(ids.slice(0, mid), ids.slice(mid));
          continue;
        }
        if (!isGithubError(error)) throw error;
        // The request's own time limit (what was left of the budget) ended it: the budget, not GitHub.
        if (left() <= 0 && error.kind === "network") {
          outOfTime = true;
          continue;
        }
        if (isGlobalFailure(error)) halted = error;
        note(errorOf("detail", error, clean));
      }
    }
  };
  await Promise.all(Array.from({ length: workers }, worker));
  if (outOfTime) {
    note({
      stage: "budget",
      kind: "budget",
      message: `the ${q.policy.prs.budget_s}s budget ran out with ${want.length - read} detail read(s) left`,
    });
  }

  // 3. The model, over whatever detail there is (an old one is used, and counted as stale).
  const details: Record<string, PrDetail> = {};
  let stale = 0;
  let unread = 0;
  for (const r of records) {
    const hit = q.cache.get(keyOf(r.id as string));
    if (hit) details[r.id as string] = hit.detail;
    else unread += 1;
    if (!fresh(hit, r, ttlMs, nowMs)) stale += 1;
  }
  const doc = build(records, details, q.policy, q.now);
  const searchDone = Boolean(entry?.finished) && !entry?.lasting && !entry?.sso;
  if (entry && !entry.finished) {
    warnings.push(
      `${records.length} of ${entry.total ?? "the"} open pull request(s) are listed so far: ask again to list the rest`,
    );
  }
  if (unread) {
    warnings.push(
      `${unread} of ${records.length} pull request(s) have not been read yet (the most recently updated are read first): ask again to read more`,
    );
  }
  if (stale - unread > 0) {
    warnings.push(
      `the checks, files and triage comment of ${stale - unread} of ${records.length} pull request(s) are not current: ask again to read them`,
    );
  }
  const status: PrQueue["status"] = searched.failed ? "error" : searchDone && stale === 0 ? "ok" : "partial";
  const kinds = errors.map((e) => e.kind ?? "");
  const hint = kinds.map((k) => HINTS[k]).find((h) => h !== undefined) ?? null;
  return {
    ...doc,
    workspace: q.workspace,
    status,
    complete: status === "ok",
    detail: { wanted: want.length, read, stale, ttl_s: q.policy.prs.ttl_s },
    elapsed_s: Math.round(Math.max(0, q.clock() - t0)) / 1000,
    budget_s: q.policy.prs.budget_s,
    warnings,
    errors,
    hint,
  };
}
