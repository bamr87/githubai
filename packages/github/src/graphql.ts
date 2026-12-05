/**
 * GraphQL reads that survive GitHub's own time limit (NFR6): a connection read page by page with the page halved
 * on a 502/504 or a "timed out" answer, and a batch of node ids split in two when a batch times out. Both keep
 * what they read when a later request fails and say why the answer is incomplete, so a caller never shows a
 * partial read as complete.
 *
 * Ported from hub tools/console/decision_index.py `search_all` :305 (pages, halving, the 1,000-result
 * search ceiling, the cap) and tools/console/pr_queue.py `read_details` :199-247 (the batch split in two).
 */

import { MIN_PAGE } from "./client";
import { isGlobalFailure, isUpstreamTimeout, type SsoNotice } from "./errors";
import type { GithubClient, GithubErrorKind, GraphqlErrorItem } from "./types";
import { isGithubError } from "./types";

/** The operation name of a GraphQL document (`query PrSearch(...)` → `PrSearch`), or null for an anonymous one. */
export function operationName(query: string): string | null {
  const body = query.replace(/#[^\n]*/g, " ");
  const m = /^\s*(?:query|mutation|subscription)\s+([_A-Za-z][_0-9A-Za-z]*)/.exec(body);
  return m?.[1] ?? null;
}

export type PagesErrorKind = GithubErrorKind | "bad_response" | "truncated" | "cap";

export interface GraphqlPagesOptions {
  /** Where the connection is in the answer, e.g. `(data) => data.search`. */
  connection: (data: Record<string, unknown>) => unknown;
  /** The connection's count field; default the first of `issueCount`, `repositoryCount`, `totalCount` present. */
  countField?: string;
  /** First page size (default 100, GitHub's maximum). */
  pageSize?: number;
  /** The variable that carries the page size (default `n`) and the cursor (default `after`). */
  sizeVar?: string;
  cursorVar?: string;
  /** Stop once this many nodes are read; the answer says `cap` (hub decisions.max_prs). */
  maxNodes?: number;
  signal?: AbortSignal;
  /**
   * Milliseconds left for this read (a caller's share of its time budget), asked before each page: no page starts
   * with none left, or with less left than the last page took, and each request's own time limit is what is left
   * (hub decision_index.py bounds each call by `min(HTTP_TIMEOUT_S, budget.left())`). A read it stops says `budget`
   * and carries `next`, so a later call can go on from there.
   */
  left?: () => number;
  /** Go on from this cursor (the `next` of a read that stopped early) rather than from the first page. */
  after?: string | null;
  /** How many nodes the earlier read already holds (with `after`): they count toward `maxNodes` and completeness. */
  offset?: number;
}

export interface GraphqlPages<N> {
  nodes: N[];
  /** The connection's own count, when it answered one. */
  total: number | null;
  /** Every node there was is in `nodes`. */
  complete: boolean;
  pages: number;
  /** Partial errors GitHub sent beside data. */
  partial: GraphqlErrorItem[];
  /** Why the read is incomplete; null when complete. */
  error: { kind: PagesErrorKind; message: string } | null;
  /** The cursor a later read goes on from when this one stopped early (`after`); null when there is nothing after. */
  next: string | null;
  /** GitHub's `X-GitHub-SSO` on any page: results of SAML-protected organizations were left out or refused. */
  sso: SsoNotice | null;
}

const COUNT_FIELDS = ["issueCount", "repositoryCount", "userCount", "discussionCount", "totalCount"];

/**
 * Every node of one connection, page by page. A 502, 504 or GraphQL time-out halves the page (never under 10)
 * and asks again; any other failure stops and keeps the pages already read (hub `search_all`).
 */
export async function graphqlPages<N = Record<string, unknown>>(
  client: GithubClient,
  query: string,
  variables: Record<string, unknown>,
  opts: GraphqlPagesOptions,
): Promise<GraphqlPages<N>> {
  const sizeVar = opts.sizeVar ?? "n";
  const cursorVar = opts.cursorVar ?? "after";
  const cap = opts.maxNodes ?? Number.POSITIVE_INFINITY;
  const offset = Math.max(0, opts.offset ?? 0);
  const held = () => offset + nodes.length;
  const nodes: N[] = [];
  const partial: GraphqlErrorItem[] = [];
  let size = Math.min(100, Math.max(1, Math.floor(opts.pageSize ?? 100)));
  let after: string | null = opts.after ?? null;
  let total: number | null = null;
  let pages = 0;
  let lastMs = 0;
  let sso: SsoNotice | null = null;
  const done = (
    complete: boolean,
    error: GraphqlPages<N>["error"],
    next: string | null = complete ? null : after,
  ): GraphqlPages<N> => ({ nodes, total, complete, pages, partial, error, next, sso });
  const outOfTime = () =>
    done(false, {
      kind: "budget",
      message: `the time budget stopped the read after ${pages} page(s): ${held()} node(s) of ${total ?? "an unknown number"}`,
    });
  for (;;) {
    const before = opts.left ? opts.left() : Number.POSITIVE_INFINITY;
    if (before <= 0 || (pages > 0 && before < lastMs)) return outOfTime();
    let data: Record<string, unknown>;
    try {
      const res = await client.graphql<Record<string, unknown>>(
        query,
        { ...variables, [sizeVar]: size, [cursorVar]: after },
        opts.left ? { signal: opts.signal, timeoutMs: before } : { signal: opts.signal },
      );
      data = res.data;
      partial.push(...res.errors);
      if (res.sso) sso = mergeSso(sso, res.sso);
    } catch (error) {
      if (!isGithubError(error)) throw error;
      // The caller's own time limit ended the request: the budget stopped the read, not GitHub.
      if (opts.left && opts.left() <= 0) return outOfTime();
      if (isUpstreamTimeout(error) && size > MIN_PAGE) {
        size = Math.max(MIN_PAGE, Math.floor(size / 2));
        continue;
      }
      return done(false, { kind: error.kind, message: error.message });
    }
    if (opts.left) lastMs = Math.max(0, before - opts.left());
    pages++;
    const found = opts.connection(data);
    const field = opts.countField ?? COUNT_FIELDS.find((f) => isRecordLike(found) && f in found);
    const count = isRecordLike(found) && field ? found[field] : undefined;
    if (!isRecordLike(found) || typeof count !== "number") {
      // An answer with no connection in it is not "nothing there": calling it complete would empty the view.
      return done(false, { kind: "bad_response", message: "GitHub's answer carried no connection to read" });
    }
    total = count;
    const list = Array.isArray(found.nodes) ? found.nodes : [];
    for (const node of list) {
      if (node && typeof node === "object" && Object.keys(node).length > 0) nodes.push(node as N);
    }
    const info = isRecordLike(found.pageInfo) ? found.pageInfo : {};
    const cursor = typeof info.endCursor === "string" ? info.endCursor : null;
    if (info.hasNextPage !== true || !cursor) {
      if (total > held()) {
        // GitHub's search stops at 1,000 results.
        return done(false, { kind: "truncated", message: `the read returned ${held()} of ${total}` }, null);
      }
      return done(true, null);
    }
    if (held() >= cap) {
      return done(false, { kind: "cap", message: `stopped at ${held()} of ${total}` }, cursor);
    }
    after = cursor;
  }
}

/** Two SSO notices as one: the first requirement, and every organization either left out. */
export function mergeSso(a: SsoNotice | null, b: SsoNotice): SsoNotice {
  const partial = a?.partial || b.partial ? [...new Set([...(a?.partial ?? []), ...(b.partial ?? [])])] : null;
  return { required: a?.required ?? b.required, partial };
}

function isRecordLike(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

export interface Halves<I, R> {
  results: R[];
  /** Chunks that were not read, with the error that stopped each. */
  failed: { items: I[]; error: unknown }[];
}

/**
 * Run `read` over `items` in chunks of `batch`; a chunk that times out on GitHub's side is split in two and each
 * half asked again (down to one item). A failure that stops everything (auth, refusal, rate limit, network,
 * budget) marks every chunk not yet read as failed with that error, without asking (hub `read_details`).
 */
export async function inHalves<I, R>(
  items: readonly I[],
  batch: number,
  read: (chunk: I[]) => Promise<R>,
): Promise<Halves<I, R>> {
  const out: Halves<I, R> = { results: [], failed: [] };
  const size = Math.max(1, Math.floor(batch));
  const queue: I[][] = [];
  for (let i = 0; i < items.length; i += size) queue.push(items.slice(i, i + size));
  let halted: unknown = null;
  while (queue.length > 0) {
    const chunk = queue.shift() as I[];
    if (halted !== null) {
      out.failed.push({ items: chunk, error: halted });
      continue;
    }
    try {
      out.results.push(await read(chunk));
    } catch (error) {
      if (isUpstreamTimeout(error) && chunk.length > 1) {
        const mid = Math.floor(chunk.length / 2);
        queue.unshift(chunk.slice(0, mid), chunk.slice(mid));
        continue;
      }
      if (!isGithubError(error)) throw error;
      if (isGlobalFailure(error)) halted = error;
      out.failed.push({ items: chunk, error });
    }
  }
  return out;
}
