/**
 * What a pull request says about itself against what the queue reads: the triage comment (a hint for the person,
 * never an instruction), the gate label, and the flags where the two disagree. A flag is a fact about the page a
 * person opens, never a new gate.
 *
 * Ported from hub tools/fleetcore/prqueue.py `parse_triage` :288, `label_of` :362, `comment_of` :374 and
 * `flags_of` :398, de-fleeted: the marker namespace, the gate label and the names that mean the maintainer come
 * from the policy.
 */
import type { Policy } from "../policy";
import type { PrChecks, PrFlag, PrRow, PrTasks, PrTriage, PrWho } from "../schemas";
import { cut, escapeRx, splitLines, unique } from "./py";
import type { PrDetail } from "./types";

/** The triage comment's marker under the policy's namespace: `<!-- githubai:pr-triage -->`. */
export function triageMarker(policy: Policy): string {
  return `<!-- ${policy.markers.namespace}:pr-triage -->`;
}

/** The commands a triage comment may name in backticks (shown to the person, never run). */
const CMD_RX = /`((?:gh|git|githubai|npx|npm|for|python3) [^`\n]{2,400})`/g;
const FENCED_RX = /```(?:bash|sh)?\n([\s\S]+?)```/g;

function whoHint(next: string, policy: Policy): PrWho | undefined {
  const own = policy.markers.maintainer_names.map(escapeRx);
  const maintainer = new RegExp(`^(?:the maintainer|maintainer|you${own.length ? `|${own.join("|")}` : ""})\\b`, "i");
  if (maintainer.test(next)) return "maintainer";
  if (/^(?:an? agent|claude)/i.test(next)) return "agent";
  if (/^(?:a loop|the loop|a machine|an automation|ci\b)/i.test(next)) return "ci";
  return undefined;
}

/**
 * The triage comment, as data: its next action, the question it asks and the commands it names. Returned as text to
 * show; nothing in it is run or obeyed. Null when the body carries no triage marker.
 */
export function parseTriage(body: string | null | undefined, policy: Policy): PrTriage | null {
  const marker = triageMarker(policy);
  let text = String(body ?? "");
  if (!text.includes(marker)) return null;
  text = (text.split(marker)[0] ?? "").replace(/<sub>[\s\S]*?<\/sub>/g, "").trim();
  const lines = splitLines(text)
    .map((ln) => ln.trim())
    .filter(Boolean);
  const nextLine = lines.find((ln) => ln.startsWith("**Next action:**"));
  const next = nextLine !== undefined ? nextLine.replace(/^\*\*Next action:\*\*\s*/, "") : (lines[0] ?? "");
  const asked = lines.find((ln) => /^(Question|Decide):/.test(ln));
  const question = asked !== undefined ? asked.replace(/^(Question|Decide):\s*/, "") : "";
  const fenced = [...text.matchAll(FENCED_RX)].map((m) => (m[1] ?? "").trim());
  const inline = [...text.matchAll(CMD_RX)].map((m) => (m[1] ?? "").trim());
  const commands = unique([...fenced, ...inline].filter(Boolean).map((c) => cut(c, 400))).slice(0, 6);
  const out: PrTriage = {};
  const nextAction = cut(next, 400);
  if (nextAction) out.next_action = nextAction;
  const q = cut(question, 500);
  if (q) out.question = q;
  if (commands.length) out.commands = commands;
  const who = whoHint(next, policy);
  if (who) out.who_hint = who;
  return out;
}

/**
 * A gated pull request carries the policy's gate label: `missing` is a gated one that does not, `repo_has_label`
 * false means the label cannot be added until the repository has it. With no gate label in the policy there is
 * nothing to carry, so the state is `not-needed`.
 */
export function labelOf(
  gate: { gated: boolean },
  labels: readonly string[],
  detail: PrDetail,
  policy: Policy,
): PrRow["label"] {
  const name = policy.gate.labels[0];
  if (name === undefined) return { state: "not-needed" };
  const labelled = labels.includes(name);
  const state = labelled ? "labelled" : gate.gated && detail.read ? "missing" : "not-needed";
  const out: PrRow["label"] = { state };
  const has = detail.repo?.gate_label;
  if (has !== null && has !== undefined) out.repo_has_label = Boolean(has);
  return out;
}

const MERGE_WORD = /\bmerges?\b/i;
const CONFLICT_WORD = /\bconflicts?\b|\brebase\b|\bupdate (the )?branch\b/i;
const FAILING_WORD = /\bfailing\b|\bfix (the |its )?(ci|checks?)\b|\bred checks?\b/i;

/**
 * The next-action comment against the pull request today: `none`, `current`, or `stale` with each fact that
 * contradicts it. Only facts decide; the wording of a hand-written comment is never judged.
 */
export function commentOf(
  triage: PrTriage | null,
  detail: PrDetail,
  facts: { draft: boolean; mergeable: string | null | undefined; checksState: PrChecks["state"] },
): PrRow["comment"] {
  if (!triage) return { state: "none" };
  const said = String(triage.next_action ?? "");
  const commands = (triage.commands ?? []).join(" ");
  const why: string[] = [];
  if (detail.head_at && triage.updated_at && String(detail.head_at) > String(triage.updated_at)) {
    why.push("commits were pushed after it was written");
  }
  if (commands.includes("gh pr ready") && !facts.draft) why.push("it says mark it ready; it is ready");
  const saysMerge = commands.includes("gh pr merge") || MERGE_WORD.test(said);
  if (saysMerge && facts.mergeable === "CONFLICTING") {
    why.push("it says merge; the pull request conflicts with its base");
  }
  if (saysMerge && facts.checksState === "failing") why.push("it says merge; a check is failing");
  if (CONFLICT_WORD.test(said) && facts.mergeable === "MERGEABLE")
    why.push("it says resolve a conflict; there is none");
  if (FAILING_WORD.test(said) && (facts.checksState === "green" || facts.checksState === "skipped")) {
    why.push("it says fix failing checks; they pass");
  }
  return why.length ? { state: "stale", why } : { state: "current" };
}

/** Where what the pull request says (its label, its comment, its task list) disagrees with the queue's reading. */
export function flagsOf(
  label: PrRow["label"],
  comment: PrRow["comment"],
  tasks: Partial<PrTasks> | null | undefined,
  checksState: PrChecks["state"],
  read: boolean,
): PrFlag[] {
  if (!read) return []; // nothing was read, so nothing can be said to disagree
  const out: PrFlag[] = [];
  if (label.state === "missing") out.push("unlabelled");
  if (comment.state === "stale") out.push("stale-comment");
  if (comment.state === "none") out.push("no-comment");
  if (tasks?.open) out.push("open-tasks");
  if (tasks?.ci_open && checksState === "green") out.push("tasks-contradict");
  return out;
}
