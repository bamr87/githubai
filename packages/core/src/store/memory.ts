/**
 * `memoryStore()`: the `Store` in plain JavaScript, for P0 hosts, the VS Code default and tests. It holds plans and
 * audit rows only, as the engine's schemas shape them, so it can hold no token and no GitHub text (constitution I4;
 * `packages/core/test/custody.test.ts` scans it). Bounded, so a long-running core does not grow without end; every
 * read and write is a copy, so a caller cannot change what is stored by holding a reference.
 *
 * Ported from the relay's app/relay/src/store.js `memoryStore` :248 (one interface with a SQL twin; the statements
 * live behind domain methods).
 */
import type { AuditRow, Plan } from "@bamr87/githubai-engine";
import type { AuditFilter, PlanFilter, Store } from "./types";

export interface MemoryStoreOptions {
  /** The most plans kept; the oldest that are no longer pending go first (default 2,000). */
  maxPlans?: number;
  /** The most audit rows kept; the oldest go first (default 50,000). A JSONL sink keeps the full record. */
  maxAudit?: number;
}

export const DEFAULT_LIST_LIMIT = 100;
export const MAX_LIST_LIMIT = 1000;

const lower = (s: string | null | undefined): string => String(s ?? "").toLowerCase();
const ms = (iso: string): number => {
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : 0;
};
const clamp = (limit: number | undefined): number =>
  Math.max(1, Math.min(MAX_LIST_LIMIT, Math.floor(limit ?? DEFAULT_LIST_LIMIT) || DEFAULT_LIST_LIMIT));
const copy = <T>(value: T): T => structuredClone(value);

export function memoryStore(opts: MemoryStoreOptions = {}): Store {
  const maxPlans = Math.max(1, opts.maxPlans ?? 2000);
  const maxAudit = Math.max(1, opts.maxAudit ?? 50_000);
  const plans = new Map<string, Plan>();
  let audit: AuditRow[] = [];
  const slots = new Map<string, { holder: string; until: number }>();

  const evictPlans = (): void => {
    if (plans.size <= maxPlans) return;
    const byAge = [...plans.values()].sort((a, b) => ms(a.created_at) - ms(b.created_at));
    const order = [...byAge.filter((p) => p.state !== "pending"), ...byAge.filter((p) => p.state === "pending")];
    for (const p of order) {
      if (plans.size <= maxPlans) break;
      plans.delete(p.plan_id);
    }
  };

  return {
    kind: "memory",

    async putPlan(plan) {
      plans.delete(plan.plan_id);
      plans.set(plan.plan_id, copy(plan));
      evictPlans();
    },

    async getPlan(planId) {
      const p = plans.get(planId);
      return p ? copy(p) : null;
    },

    async listPlans(filter: PlanFilter) {
      const login = lower(filter.login);
      if (!login) return [];
      const ws = filter.workspace ? lower(filter.workspace) : null;
      return [...plans.values()]
        .filter((p) => lower(p.created_by) === login)
        .filter((p) => ws === null || lower(p.workspace) === ws)
        .filter((p) => !filter.state || p.state === filter.state)
        .sort((a, b) => ms(b.created_at) - ms(a.created_at))
        .slice(0, clamp(filter.limit))
        .map(copy);
    },

    async acquireWriteSlot(workspace, holderId, nowMs, ttlMs) {
      const key = lower(workspace);
      const held = slots.get(key);
      if (held && held.holder !== holderId && held.until > nowMs) return false;
      slots.set(key, { holder: holderId, until: nowMs + Math.max(0, ttlMs) });
      return true;
    },

    async releaseWriteSlot(workspace, holderId) {
      const key = lower(workspace);
      if (slots.get(key)?.holder === holderId) slots.delete(key);
    },

    async countOps(workspace, sinceIso) {
      const ws = lower(workspace);
      const since = ms(sinceIso);
      // Refused attempts count too: the hourly cap bounds what a caller without push can make the audit hold.
      return audit.filter((r) => lower(r.workspace) === ws && ms(r.at) >= since).length;
    },

    async appendAudit(rows) {
      audit = audit.concat(rows.map(copy));
      if (audit.length > maxAudit) audit = audit.slice(audit.length - maxAudit);
    },

    async listAudit(filter: AuditFilter) {
      const login = filter.login ? lower(filter.login) : null;
      const ws = filter.workspace ? lower(filter.workspace) : null;
      const before = filter.before ? ms(filter.before) : null;
      const indexed = audit.map((r, i) => [r, i] as const);
      return indexed
        .filter(([r]) => login === null || lower(r.login) === login)
        .filter(([r]) => ws === null || lower(r.workspace) === ws)
        .filter(([r]) => before === null || ms(r.at) < before)
        .sort(([a, i], [b, j]) => ms(b.at) - ms(a.at) || j - i)
        .slice(0, clamp(filter.limit))
        .map(([r]) => copy(r));
    },

    async prune(cutoffIso) {
      const cutoff = ms(cutoffIso);
      for (const [id, p] of plans) if (ms(p.expires_at) < cutoff) plans.delete(id);
      audit = audit.filter((r) => ms(r.at) >= cutoff);
    },

    async health() {
      return { plans: plans.size, audit: audit.length };
    },
  };
}
