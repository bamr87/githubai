/**
 * A pull request description's task list, as GitHub counts it and as the queue reads it: the template's unticked
 * options are a choice, not work, and an unticked "CI is green" is a claim the checks prove or refute.
 *
 * Ported from hub tools/fleetcore/prqueue.py `is_ci_claim` :328, `tasks_of` :337 and `ci_claims` :352.
 */
import type { PrTasks } from "../schemas";
import { cut } from "./py";

const TASK_RX = /^[ \t]*[-*+][ \t]+\[([ xX])\][ \t]+(\S.*?)[ \t]*$/gm;
/**
 * The pull-request template's "Type Of Change" block is a choice, not work: GitHub counts each unticked option as an
 * open task, so a finished pull request reads "4 of 9 tasks" for good.
 */
export const OPTION_TASKS: ReadonlySet<string> = new Set([
  "bug fix",
  "new feature",
  "breaking change",
  "documentation update",
  "maintenance or refactor",
  "test improvement",
]);
const CI_TASK_RX = /\bci is green\b|\btests? pass(es)?\b|\bchecks? (pass|are green)\b/i;
/**
 * A task that is nothing but a claim the checks prove: it starts with the claim and names nothing CI cannot see.
 * "Manual tests pass on a phone" or "Tests pass locally" stay the author's work however green the checks are.
 */
const CI_PROOF_RX =
  /^(?:ci (?:is green|passes)|all checks (?:pass(?:es)?|are green)|checks? (?:pass(?:es)?|are green)|tests? pass(?:es)?)\b/i;
const NOT_CI_RX =
  /\b(?:manual(?:ly)?|locally|by hand|on (?:a|my|the) (?:phone|device|laptop|mac)|device|staging|production|smoke|e2e|in (?:a|the) browser)\b/i;
const TASK_TEXT_RX = /[*_`]/g;

/** Whether an open task only claims what every passing check on the head commit proves. */
export function isCiClaim(text: unknown): boolean {
  const t = String(text ?? "").trim();
  return CI_PROOF_RX.test(t) && !NOT_CI_RX.test(t);
}

function optionKey(text: string): string {
  return text.toLowerCase().replace(/\.+$/, "");
}

/**
 * The description's task list: `total` and `done` as GitHub counts them, `open` without the template's unticked
 * options, the first open items, and whether one of them says CI is not green yet. Null when there is no checkbox.
 */
export function tasksOf(body: string | null | undefined): PrTasks | null {
  const found = [...String(body ?? "").matchAll(TASK_RX)].map((m) => [m[1] as string, m[2] as string] as const);
  if (!found.length) return null;
  const opened = found.filter(([mark]) => mark === " ").map(([, text]) => text.replace(TASK_TEXT_RX, "").trim());
  const options = opened.filter((t) => OPTION_TASKS.has(optionKey(t)));
  const work = opened.filter((t) => !OPTION_TASKS.has(optionKey(t)));
  return {
    total: found.length,
    done: found.length - opened.length,
    open: work.length,
    options: options.length,
    items: work.slice(0, 5).map((t) => cut(t, 100)),
    ci_open: work.some((t) => CI_TASK_RX.test(t)),
    ci_items: work.filter((t) => isCiClaim(t)).length,
  };
}

/**
 * How many of the open tasks only claim that CI is green or the tests pass. A detail cached before `ci_items`
 * existed counts them in its first items, which hold every open task when there are five or fewer.
 */
export function ciClaims(tasks: Partial<PrTasks>): number {
  const n = tasks.ci_items;
  if (typeof n === "number" && Number.isInteger(n)) return n;
  return (tasks.items ?? []).filter((t) => isCiClaim(String(t))).length;
}
