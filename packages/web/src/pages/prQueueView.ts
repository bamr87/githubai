// What the PR queue page shows and offers, as plain functions (no React): which rows a group holds, what its button
// says and why it is off, what a row still needs before it merges, and which questions wait for an answer. The model
// is the engine's (packages/engine/src/prs/, ported from the hub's prqueue.py and prdecide.py); nothing here decides
// who moves a pull request.
// Ported from the hub's tools/console/web/src/pages/prQueueView.ts, de-fleeted: "who" is the maintainer (you), the
// author, an agent or CI (checks still running or queued, GitHub still working something out); a conflict is the
// author's. The gate label is the workspace policy's.
import type { PrAction, PrDecision, PrGroup, PrHygiene, PrQueue, PrReadinessItem, PrRow, PrWho } from "../api/types";

/** Who moves a pull request next, in plain words: the person reading the queue is the maintainer. */
export const WHO_LABEL: Record<PrWho, string> = {
  maintainer: "You",
  author: "Author",
  agent: "An agent",
  ci: "CI",
};
/** The order the queue is read in: what waits on you first (the engine's WHO order). */
export const WHO_ORDER: readonly PrWho[] = ["maintainer", "agent", "ci", "author"];
/** A plan holds at most this many pull requests (constitution I2; policy caps.plan_ops). */
export const PLAN_CAP = 50;
export const VIEWS = ["decide", "all", "plans"] as const;
export type View = (typeof VIEWS)[number];

export const asView = (v: string | null): View => (VIEWS.includes(v as View) ? (v as View) : "decide");

/**
 * Whether an empty queue means there is nothing to review: only when it was read in full and without an error. An
 * empty answer from a failed or partial read says nothing about the workspace (NFR6).
 */
export const emptyMeansNone = (doc: Pick<PrQueue, "status" | "complete">): boolean =>
  doc.status === "ok" && doc.complete;

export function byKey(rows: PrRow[]): Map<string, PrRow> {
  return new Map(rows.map((r) => [r.key, r]));
}

/** The rows a list of keys names, in that order; a key the queue no longer holds is left out. */
export function rowsOf(keys: string[], rows: Map<string, PrRow>): PrRow[] {
  return keys.map((k) => rows.get(k)).filter((r): r is PrRow => Boolean(r));
}

/** `owner/repo#7` as `repo#7`: the owner is the workspace, already named in the header. */
export const shortKey = (key: string) => key.slice(key.indexOf("/") + 1);

export function ageText(days: number | undefined | null): string {
  if (days === undefined || days === null) return "";
  return days <= 0 ? "today" : days === 1 ? "1 day" : `${days} days`;
}

/** What is still to do before this pull request merges, the maintainer's own hold left out. */
export function leftItems(r: PrRow): PrReadinessItem[] {
  return (r.readiness?.items ?? []).filter((i) => i.state === "todo");
}

export function openQuestions(rows: PrRow[]): { row: PrRow; decision: PrDecision }[] {
  return rows.flatMap((row) => (row.decisions ?? []).filter((d) => d.open).map((decision) => ({ row, decision })));
}

const VERB: Record<string, (n: number) => string> = {
  ready: (n) => `mark ${n} ready`,
  "update-branch": (n) => `update ${n} from their base`,
  rerun: (n) => `re-run checks on ${n}`,
  comment: (n) => `refresh ${n} comment${n === 1 ? "" : "s"}`,
  "gate-label": (n) => `add the gate label to ${n}`,
  agent: (n) => `an agent fix for ${n}`,
};

export interface Offer {
  /** The bulk action's id. */
  action: string;
  label: string;
  /** The keys the plan would hold: the first PLAN_CAP of them. */
  keys: string[];
  /** How many more there are than one plan holds. */
  over: number;
  /** Why the button is off; absent when it can be planned. */
  blocked?: string;
  /** An agent may apply this plan without asking you (auto-apply is on for it). */
  standing: boolean;
  spend: boolean;
}

/** The button a group, a part of it or a hygiene line offers: what it plans, for which pull requests, and why it
 * is off when it is. Null when the group has no bulk action (a merge is the maintainer's, on GitHub; an answer is
 * given question by question). */
export function offerFor(
  act: string | null | undefined,
  keys: string[],
  doc: Pick<PrQueue, "actions">,
  rows: Map<string, PrRow>,
): Offer | null {
  if (!act || !VERB[act]) return null;
  const action: PrAction | undefined = doc.actions.find((a) => a.id === act);
  if (!action) return null;
  const applicable = keys.filter((k) => (rows.get(k)?.applies as string[] | undefined)?.includes(act));
  const picked = applicable.slice(0, PLAN_CAP);
  const offer: Offer = {
    action: act,
    label: `Plan: ${VERB[act]?.(picked.length)}`,
    keys: picked,
    over: applicable.length - picked.length,
    standing: Boolean(action.standing),
    spend: action.spend,
  };
  if (!picked.length) offer.blocked = "nothing here it applies to";
  else if (!action.enabled) offer.blocked = action.why;
  return offer;
}

export function groupOffer(g: PrGroup, doc: Pick<PrQueue, "actions">, rows: Map<string, PrRow>): Offer | null {
  return offerFor(g.act, g.keys, doc, rows);
}

export function hygieneOffer(h: PrHygiene, doc: Pick<PrQueue, "actions">, rows: Map<string, PrRow>): Offer | null {
  return offerFor(h.act, h.keys, doc, rows);
}

/** One line on whether an agent may apply plans without asking (the policy's `standing` section), for the header. */
export function standingText(doc: Pick<PrQueue, "standing">): string {
  const s = doc.standing;
  if (!s) return "";
  return s.enabled
    ? `Auto-apply is on: an agent may apply ${s.actions.join(", ")} without asking you, at most ${s.per_hour} changes an hour, each one in the audit log.`
    : "Auto-apply is off: nothing is written to GitHub until you confirm it.";
}

/** The filters the table reads from the address bar, applied to the rows. */
export interface Filters {
  who: string;
  kind: string;
  gate: string;
  batch: string;
  repo: string;
  group: string;
  flag: string;
  verdict: string;
  q: string;
}

export const NO_FILTERS: Filters = {
  who: "all",
  kind: "",
  gate: "all",
  batch: "",
  repo: "",
  group: "",
  flag: "",
  verdict: "",
  q: "",
};

export function filterRows(rows: PrRow[], f: Filters): PrRow[] {
  const needle = f.q.trim().toLowerCase();
  return rows.filter(
    (r) =>
      (f.who === "all" || !f.who || r.next.who === f.who) &&
      (!f.kind || (r.kinds as string[]).includes(f.kind)) &&
      (f.gate === "all" || !f.gate || r.gate.gated === (f.gate === "gated")) &&
      (!f.batch || r.head === f.batch) &&
      (!f.repo || r.repo === f.repo) &&
      (!f.group || r.group === f.group) &&
      (!f.flag || ((r.flags ?? []) as string[]).includes(f.flag)) &&
      (!f.verdict || r.readiness?.verdict === f.verdict) &&
      (!needle ||
        [r.key, r.title, r.author, r.head, r.next.action, r.gate.reason, ...(r.labels ?? [])].some((v) =>
          String(v ?? "")
            .toLowerCase()
            .includes(needle),
        )),
  );
}

/** The answer a question shows once it has one. */
export function answerText(d: PrDecision): string {
  if (!d.decided) return "";
  const option = d.options.find((o) => o.key === d.decided?.choice);
  const how =
    d.decided.via === "checkbox" ? "ticked on GitHub" : [d.decided.by, d.decided.at].filter(Boolean).join(", ");
  return `${d.decided.choice}${option ? `. ${option.text}` : ""}${how ? ` (${how})` : ""}`;
}

/** Drafts whose checks pass: the draft flag, and what the author still owes, is all that holds them. */
export function greenDrafts(rows: PrRow[]): PrRow[] {
  return rows.filter((r) => r.draft && r.checks.state === "green");
}

/**
 * What the author still owes on a pull request besides the draft flag: an unticked task, a title that says it is
 * unfinished. The readiness items name the first; the row's next step names the second. A green draft held by one
 * unticked task is otherwise easy to miss from the Decide view.
 */
export function owedByAuthor(r: PrRow): string[] {
  const items = r.readiness.items
    .filter((i) => i.state === "todo" && i.key !== "state" && i.who === "author")
    .map((i) => i.text);
  return items.length ? items : r.next.who === "author" && r.next.why ? [r.next.why] : [];
}

/**
 * The green drafts a "mark ready" plan may offer: those held by checklist items the author can tick, not those whose
 * title says the work is unfinished ("[WIP]", "(draft, step 1 of 2)"), which the queue reads from the title and
 * reports as the row's next step instead of a readiness item. The plan is still only a plan: the maintainer
 * confirms it, and reads what each one owes beside it.
 */
export function readyCandidates(rows: PrRow[]): PrRow[] {
  return greenDrafts(rows).filter(
    (r) => r.readiness.items.some((i) => i.state === "todo" && i.key !== "state") || r.next.who !== "author",
  );
}
