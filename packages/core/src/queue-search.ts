/**
 * The PR queue's search half (FR18): every open pull request of a workspace, the cheap fields, read within its own
 * share of the time budget and kept per token digest and workspace for a short time. A later request reuses a
 * finished search and spends its whole budget on detail, and a search the budget cut short goes on from where it
 * stopped, so a workspace with many hundreds of open pull requests is read over a few requests instead of never.
 *
 * Ported from hub tools/console/decision_index.py `item_record` :353, `search_all` :305 and its per-call bound
 * (`gql`, `min(HTTP_TIMEOUT_S, budget.left())` :270-274), and tools/console/pr_queue.py :309-310 (the index read gets
 * at most 60 % of the budget, and the index is kept with a time to live), on the GitHub client instead of `gh`.
 */
import type { PrQueue, PrRecord } from "@bamr87/githubai-engine";
import { type GithubClient, graphqlPages, PR_SEARCH_QUERY, workspacePrSearch } from "@bamr87/githubai-github";
import { isRaw } from "./map";
import { redact } from "./redact";

type Raw = Record<string, unknown>;
export type QueueError = PrQueue["errors"][number];

/** The longest title kept (decision_index.py TITLE_CHARS). */
export const TITLE_CHARS = 300;
/** The most pull requests one queue reads (decision_index.py `max_prs`). */
export const MAX_PRS = 1000;
/** The share of the time budget the search may spend in one request (pr_queue.py: the index read gets 60 %). */
export const SEARCH_SHARE = 0.6;
/** How long a search is reused before it is read again: new pull requests appear within a minute. */
export const SEARCH_TTL_MS = 60_000;
/** The most searches kept across tokens and workspaces. */
export const SEARCH_CACHE_MAX = 200;

const rec = (v: unknown): Raw => (isRaw(v) ? v : {});
const text = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
const nodesOf = (v: unknown): Raw[] => {
  const n = rec(v).nodes;
  return Array.isArray(n) ? n.filter(isRaw) : [];
};

/** One search hit as the model's record (decision_index.py `item_record`). Null for an issue or an empty node. */
export function recordOf(node: Raw): PrRecord | null {
  if (node.__typename !== undefined && node.__typename !== "PullRequest") return null;
  const repo = rec(node.repository);
  const nwo = text(repo.nameWithOwner);
  const id = text(node.id);
  const number = typeof node.number === "number" ? node.number : null;
  if (!id || !nwo || number === null || repo.isArchived === true) return null;
  const author = rec(node.author);
  return {
    id,
    repo: nwo,
    number,
    title: redact(String(node.title ?? "")).slice(0, TITLE_CHARS),
    url: text(node.url) ?? "",
    // A deleted account answers no author; GitHub shows it as `ghost`.
    author: text(author.login) ?? "ghost",
    bot: author.__typename === "Bot",
    private: repo.isPrivate === true,
    labels: nodesOf(node.labels)
      .map((l) => text(l.name))
      .filter((l): l is string => l !== null),
    created_at: text(node.createdAt),
    updated_at: text(node.updatedAt),
    draft: node.isDraft === true,
    base: text(node.baseRefName),
    head: text(node.headRefName),
  };
}

/** One workspace's search as one token read it: what it found so far, and where it goes on from. */
export interface SearchEntry {
  records: PrRecord[];
  /** GitHub's count of matching pull requests, from the last page read. */
  total: number | null;
  /** The cursor the next page is read from; null when nothing is left to read. */
  next: string | null;
  /** Nothing more to read until it expires: every result, or all GitHub returns (`lasting` says why not every one). */
  finished: boolean;
  /** Why a finished search still is not every pull request: GitHub's 1,000-result ceiling, or the queue's cap. */
  lasting: { kind: string; message: string } | null;
  /** GitHub left out the pull requests of SAML-protected organizations this token is not authorized for. */
  sso: boolean;
  /**
   * When it last read a page (wall clock, epoch ms): it expires `SEARCH_TTL_MS` later. A search the budget cut short
   * is kept that long from each page it reads, so requests a while apart still finish it.
   */
  readMs: number;
  /** For an empty search of another account's workspace: whether that account exists, once asked. */
  owner?: boolean;
}

export function searchCache(max = SEARCH_CACHE_MAX) {
  const map = new Map<string, SearchEntry>();
  return {
    get(key: string): SearchEntry | undefined {
      return map.get(key);
    },
    set(key: string, value: SearchEntry): void {
      map.delete(key);
      map.set(key, value);
      while (map.size > max) {
        const oldest = map.keys().next().value;
        if (oldest === undefined) break;
        map.delete(oldest);
      }
    },
    delete(key: string): void {
      map.delete(key);
    },
    get size(): number {
      return map.size;
    },
  };
}
export type SearchCache = ReturnType<typeof searchCache>;

/** The cache key: the token's digest, the qualifier and the workspace (any case), never the token. */
export function searchKey(digest: string, kind: "user" | "org", workspace: string): string {
  return `${digest}|${kind}|${workspace.toLowerCase()}`;
}

export interface SearchRead {
  github: GithubClient;
  workspace: string;
  kind: "user" | "org";
  digest: string;
  cache: SearchCache;
  /** Wall-clock milliseconds, for the time to live. */
  nowMs: number;
  /** Read from the first page again, whatever the cache holds. */
  force: boolean;
  /** Milliseconds left of the search's share of the budget. */
  left: () => number;
  clean: (text: string) => string;
}

export interface SearchResult {
  /** The search as it stands (cached for later requests), or null when nothing could be read at all. */
  entry: SearchEntry | null;
  /** What this request's read said went wrong (the stage is `search`). */
  errors: QueueError[];
  /** This request read no page: a finished search was reused. */
  reused: boolean;
  /** This request's read failed before it found anything, and nothing was kept from before. */
  failed: boolean;
}

/**
 * The workspace's open pull requests: a finished search kept for this token and workspace is reused; one the budget
 * cut short goes on from its cursor within this request's share; otherwise the search starts over. A search that
 * found nothing and failed is not kept, so the next request asks again.
 */
export async function readSearch(s: SearchRead): Promise<SearchResult> {
  const key = searchKey(s.digest, s.kind, s.workspace);
  let entry = s.force ? undefined : s.cache.get(key);
  if (entry && s.nowMs - entry.readMs > SEARCH_TTL_MS) entry = undefined;
  if (entry?.finished) return { entry, errors: [], reused: true, failed: false };
  const base = entry?.next ? entry : undefined;
  const held = base?.records ?? [];
  const errors: QueueError[] = [];
  const res = await graphqlPages<Raw>(
    s.github,
    PR_SEARCH_QUERY,
    { q: workspacePrSearch(s.workspace, s.kind) },
    {
      connection: (d) => d.search,
      pageSize: 100,
      maxNodes: MAX_PRS,
      left: s.left,
      after: base?.next ?? null,
      offset: held.length,
    },
  );
  const records = [...held];
  const seen = new Set(held.map((r) => r.id));
  for (const node of res.nodes) {
    const r = recordOf(node);
    if (r?.id && !seen.has(r.id)) {
      seen.add(r.id);
      records.push(r);
    }
  }
  const kind = res.error?.kind ?? null;
  const lasting = kind === "truncated" || kind === "cap" ? res.error : null;
  if (res.error && res.error.kind !== "budget") {
    errors.push({ stage: "search", kind: res.error.kind, message: s.clean(res.error.message) });
  }
  if (kind === "budget") {
    errors.push({
      stage: "search",
      kind: "budget",
      message: `the search listed ${records.length} of ${res.total ?? "the"} open pull request(s) within its share of the time budget; ask again to list the rest`,
    });
  }
  for (const p of res.partial.slice(0, 2))
    errors.push({ stage: "search", kind: "graphql_partial", message: s.clean(p.message) });
  const sso = Boolean(base?.sso) || Boolean(res.sso);
  if (res.sso) {
    errors.push({
      stage: "search",
      kind: "sso_required",
      message:
        "GitHub left out the pull requests of organizations that use SAML single sign-on this token is not authorized for",
    });
  }
  if (!records.length && res.error && !lasting) return { entry: null, errors, reused: false, failed: true };
  const next: SearchEntry = {
    records,
    total: res.total ?? base?.total ?? null,
    next: res.complete || lasting?.kind === "truncated" ? null : res.next,
    finished: res.complete || lasting !== null || (res.next === null && kind === null),
    lasting: lasting ? { kind: lasting.kind, message: s.clean(lasting.message) } : null,
    sso,
    readMs: s.nowMs,
  };
  // A read that stopped with no cursor to go on from cannot be resumed: the next request starts over.
  if (next.finished || next.next !== null) s.cache.set(key, next);
  else s.cache.delete(key);
  return { entry: next, errors, reused: false, failed: false };
}
