/**
 * Parity with the hub (rebuild plan § 2, P0 acceptance 3): the engine, run under the hub-policy fixture over the
 * inputs of the hub's own tests, answers what the hub's Python answered, apart from the renames
 * packages/CONTRACTS.md documents, the departures and the prose normalisation listed below. The fixtures are
 * written by tools/gen_hub_parity.py at the hub commit SOURCE.json records; they are never edited by hand.
 */
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  applies,
  autoMergeOf,
  build,
  checksGreen,
  checksSummary,
  collapseChecks,
  correctedState,
  currentRows,
  gateOf,
  gateVerdict,
  isCiClaim,
  majorBump,
  mergeMethod,
  type Policy,
  PolicySchema,
  PR_WHO,
  type PrDetail,
  type PrRecord,
  parseTriage,
  rollupForGate,
  rollupVerdict,
  row,
  settleNext,
  standingOk,
  tasksOf,
  trustedAuthor,
  trustOf,
} from "../src";

const DIR = new URL("./fixtures/hub-parity/", import.meta.url);

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
interface Case {
  name: string;
  fn: string;
  args: Record<string, Json>;
  out: Json;
  policy?: string;
}
interface Doc {
  schema: string;
  source: string;
  now?: string;
  policy?: string;
  policies?: Record<string, Json>;
  cases: Case[];
}

function load<T>(name: string): T {
  return JSON.parse(readFileSync(new URL(name, DIR), "utf8")) as T;
}

// ---------------------------------------------------------------------------------------------------------
// The renames (packages/CONTRACTS.md "Renames from the hub") and the prose normalisation
// ---------------------------------------------------------------------------------------------------------

const ACTION_RENAMES: Record<string, string> = { "needs-amr": "gate-label" };
/** Keys githubai spells for the auto-merge lane where the hub spells its agent's merge. */
const KEY_RENAMES: Record<string, string> = {
  agent_merge: "auto_merge",
  agent_mergeable: "auto_mergeable",
  "agent-merge": "auto-merge",
};

/**
 * The hub's rules for its own agent's merge (its constitution § 12.2: a public repository, a merge commit, the
 * default branch, a trusted author, no lane label), stated as githubai's policy data. githubai holds no such rule of
 * its own: its `auto_merge` defaults are the auto-merge lane's (its label, any method, private repositories, any
 * branch), and the hub-policy fixture says the hub's.
 */
const HUB_AUTO_MERGE = { label: "", methods: ["merge"], private_repos: false, default_branch_only: true };
const withHubLane = (raw: Json): Json => (isObject(raw) ? { ...raw, auto_merge: HUB_AUTO_MERGE } : raw);
/** githubai's next step where the hub's agent merges: the maintainer may hand it to the auto-merge lane. */
const LANE_ACTION = "merge it, or let the repository's auto-merge lane take it";
const NOT_BUILT = new Set(["merge", "close"]);

type JsonObject = { [key: string]: Json };
const isObject = (v: Json | undefined): v is JsonObject => v !== null && typeof v === "object" && !Array.isArray(v);

/**
 * The hub's `loop` (a machine: its conflict loop, CI, GitHub) is githubai's `author` for a conflict (an ordinary
 * repository runs nothing that resolves one), `agent` for a cancelled run to re-run (as the row's next step and the
 * `rerun` group say), and `ci` for every other wait, the same way `amr` is `maintainer`. Read from the object that
 * holds the `who`: a group, a readiness item or a next step.
 */
function loopWho(holder: JsonObject): string {
  if (holder.id === "conflicts" || holder.key === "base") return "author";
  if (typeof holder.action === "string" && holder.action.startsWith("resolve the conflict")) return "author";
  if (holder.act === "rerun") return "agent";
  return "ci";
}

/** The hub's `counts.who`, renamed: `amr` is `maintainer`, and each `loop` row is counted where `loopWho` puts it. */
function whoCounts(hub: JsonObject, rows: Json): JsonObject {
  const out: Record<string, number> = { maintainer: 0, agent: 0, author: 0, ci: 0 };
  for (const [w, n] of Object.entries(hub)) {
    if (w === "loop") continue;
    out[w === "amr" ? "maintainer" : w] = Number(n);
  }
  for (const r of Array.isArray(rows) ? rows : []) {
    if (isObject(r) && isObject(r.next) && r.next.who === "loop")
      out[loopWho(r.next)] = (out[loopWho(r.next)] ?? 0) + 1;
    // The hub's agent merge is githubai's hand-off to the auto-merge lane, which is the maintainer's.
    if (isObject(r) && isObject(r.next) && isAgentMerge(r.next)) {
      out.agent = (out.agent ?? 0) - 1;
      out.maintainer = (out.maintainer ?? 0) + 1;
    }
  }
  return out;
}

const isAgentMerge = (next: JsonObject): boolean => next.who === "agent" && next.act === "merge";

/**
 * A build's rows in githubai's order (who moves next, gated first, repo, newest number), and every list of keys
 * (groups, their parts, hygiene, batches) in that order, after a rename moved a row to another `who`.
 */
function reorder(doc: JsonObject): JsonObject {
  if (!Array.isArray(doc.rows) || !doc.rows.every(isObject)) return doc;
  const who = (r: JsonObject) => PR_WHO.indexOf(String((r.next as JsonObject).who) as (typeof PR_WHO)[number]);
  const rank = (r: JsonObject) =>
    [who(r), isObject(r.gate) && r.gate.gated ? 0 : 1, String(r.repo).toLowerCase(), -Number(r.number)] as const;
  const rows = [...(doc.rows as JsonObject[])].sort((a, b) => {
    const [x, y] = [rank(a), rank(b)];
    for (let i = 0; i < x.length; i += 1) if (x[i] !== y[i]) return (x[i] as never) < (y[i] as never) ? -1 : 1;
    return 0;
  });
  const at = new Map(rows.map((r, i) => [String(r.key), i]));
  const keyed = (list: Json | undefined): Json | undefined =>
    Array.isArray(list)
      ? list.map((item) =>
          isObject(item) && Array.isArray(item.keys)
            ? {
                ...item,
                keys: [...item.keys].sort((a, b) => (at.get(String(a)) ?? 1e9) - (at.get(String(b)) ?? 1e9)),
                ...(Array.isArray(item.parts) ? { parts: keyed(item.parts) as Json } : {}),
              }
            : item,
        )
      : list;
  return {
    ...doc,
    rows,
    groups: keyed(doc.groups) ?? null,
    hygiene: keyed(doc.hygiene) ?? null,
    batches: keyed(doc.batches) ?? null,
  };
}

/**
 * Where githubai departs from the hub on purpose (packages/CONTRACTS.md): requested changes with nothing failing are
 * the author's, not an agent's failing-check fix, so the row's next step loses the `agent` act and the row moves from
 * `fix-checks` to `author`.
 */
function depart(row: JsonObject): JsonObject {
  const next = row.next;
  if (!isObject(next) || next.who !== "agent" || next.action !== "address the review comments") return row;
  const { act: _act, ...rest } = next;
  return { ...row, next: { ...rest, who: "author" }, ...(row.group === "fix-checks" ? { group: "author" } : {}) };
}

/**
 * The hub's prose against githubai's: the hub cites its own constitution's sections, its own commands and its own
 * token, which mean nothing in another repository. Specific rewrites first, then every " (§ n)" reference goes.
 */
const PROSE: readonly (readonly [RegExp, string])[] = [
  [
    /the repo allows only a (squash|rebase) merge, and § 12\.2 gives an agent a merge commit/g,
    "the repo allows only $1 merges, and the policy lets the auto-merge lane use only merge-commit merges",
  ],
  [/resolve the conflict \(JEV\)/g, "resolve the conflict"],
  [/push to it with FLEET_TOKEN/g, "push to it with a token that triggers workflows"],
  [/: the routine never acts on one/g, ": the policy keeps the auto-merge lane out of private repos"],
  [
    /this repo does not allow merge commits, and the routine merges no other way/g,
    "this repo allows none of the merge methods the policy gives the auto-merge lane (merge commit)",
  ],
  [/^An agent may merge these$/, "Eligible for the auto-merge lane"],
  [
    /^No gate holds them\. An agent merges each with a merge commit after a live recheck.*$/,
    "Green, and no gate or rule of the policy holds them. The repository's own auto-merge lane may take each " +
      "(its label, or a trusted bot's pull request): it reviews the change, and GitHub merges it once the required " +
      "checks pass. Nothing here merges.",
  ],
  [/a gated path in the config does not compile \(.*\), so/g, "a gated path in the policy does not compile, so"],
  [
    /^JEV resolves these, by script first and then with a capped model in a local session \(§ 12\.7\)\.$/,
    "The branch conflicts with its base: its author, or an automation the repository runs, resolves it.",
  ],
  [/which the review gate holds/g, "which a maintainer must review"],
  [/no review gate holds it/g, "nothing holds it for a maintainer's review"],
  [/The review gate keeps the merge with you, and you merge on GitHub/g, "Merging stays with you, on GitHub"],
  [
    /The review gate holds these by path, but the label does not say so/g,
    "A maintainer must review these for the paths they change, but the label does not say so",
  ],
  [
    /^A draft that says it is not finished, or work the author still owes\.$/,
    "A draft that says it is not finished, changes a reviewer requested, or other work the author still owes.",
  ],
  [/ \(§ [0-9][^)]*\)/g, ""],
];

function rename(value: Json, key?: string): Json {
  if (typeof value === "string") {
    if ((key === "who" || key === "who_hint") && value === "amr") return "maintainer";
    if (key === "who_hint" && value === "loop") return "ci";
    if ((key === "act" || key === "id" || key === "action") && Object.hasOwn(ACTION_RENAMES, value)) {
      return ACTION_RENAMES[value] as string;
    }
    if (key === "schema" && value === "pr-queue/v1") return "githubai.prs/v1";
    if (key === "merge" && value === "agent") return "auto-merge";
    if ((key === "id" || key === "group") && Object.hasOwn(KEY_RENAMES, value)) return KEY_RENAMES[value] as string;
    return value.replaceAll("<!-- fleet:", "<!-- githubai:");
  }
  if (Array.isArray(value)) {
    if (key === "applies" || (key === "actions" && value.every((v) => typeof v === "string"))) {
      return value
        .filter((v) => !NOT_BUILT.has(String(v)))
        .map((v) => (Object.hasOwn(ACTION_RENAMES, String(v)) ? (ACTION_RENAMES[String(v)] as string) : v));
    }
    if (key === "actions") {
      return value
        .filter((v) => !(typeof v === "object" && v !== null && !Array.isArray(v) && NOT_BUILT.has(String(v.id))))
        .map((v) => rename(v));
    }
    return value.map((v) => rename(v));
  }
  if (isObject(value)) {
    if (isAgentMerge(value) && typeof value.action === "string") {
      // The hub's agent merge (`merge it (§ 12.2 …)`) is githubai's hand-off to the auto-merge lane.
      return { who: "maintainer", action: LANE_ACTION, why: rename(value.why ?? null), act: "auto-merge" };
    }
    const out: Record<string, Json> = {};
    for (const [k0, v] of Object.entries(value)) {
      const k = Object.hasOwn(KEY_RENAMES, k0) ? (KEY_RENAMES[k0] as string) : k0;
      if (k === "command" && typeof v === "string" && v.startsWith("tools/dash ")) continue;
      if (k === "who" && value.id === "agent-merge") {
        out[k] = "maintainer";
        continue;
      }
      if (k === "who" && v === "loop") {
        out[k] = loopWho(value);
        continue;
      }
      if (k === "counts" && isObject(v) && isObject(v.who)) {
        out[k] = { ...(rename(v, k) as JsonObject), who: whoCounts(v.who, value.rows ?? null) };
        continue;
      }
      if (k === "who" && isObject(v)) {
        out[k] = Object.fromEntries(Object.entries(v).map(([w, n]) => [w === "amr" ? "maintainer" : w, n]));
        continue;
      }
      out[k] = rename(v, k);
    }
    return reorder(depart(out));
  }
  return value;
}

function prose(value: Json): Json {
  if (typeof value === "string") return PROSE.reduce((s, [rx, to]) => s.replace(rx, to), value);
  if (Array.isArray(value)) return value.map(prose);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, prose(v)]));
  }
  return value;
}

/** Fields compared by meaning only: the bulk actions' and standing approval's prose is githubai's own. */
function project(value: Json): Json {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return value;
  const out: Record<string, Json> = { ...value };
  if (Array.isArray(out.actions) && out.actions.every((a) => typeof a === "object" && a !== null)) {
    out.actions = (out.actions as Record<string, Json>[]).map((a) => ({
      id: a.id ?? null,
      spend: a.spend ?? null,
      reversible: a.reversible ?? null,
      standing: a.standing ?? null,
    }));
  }
  if (out.standing && typeof out.standing === "object" && !Array.isArray(out.standing)) {
    const { why: _why, ...rest } = out.standing as Record<string, Json>;
    out.standing = rest;
  }
  return out;
}

const hubSide = (value: Json): Json => project(prose(rename(value)));
const ours = (value: unknown): Json => project(JSON.parse(JSON.stringify(value ?? null)) as Json);
const input = <T>(value: Json | undefined): T => rename(value ?? null) as unknown as T;

// ---------------------------------------------------------------------------------------------------------
// The runner: one engine call per hub function
// ---------------------------------------------------------------------------------------------------------

const POLICY: Policy = PolicySchema.parse(withHubLane(load<Json>("hub-policy.json")));

function run(c: Case, policy: Policy, now: Date): unknown {
  const a = c.args;
  switch (c.fn) {
    case "current": {
      const rows = a.rows as unknown[];
      const [keep, aside] = currentRows(rows);
      return { keep: keep.map((r) => rows.indexOf(r)), aside: aside.map((r) => rows.indexOf(r)) };
    }
    case "verdict":
      return rollupVerdict(a.rows as unknown[]);
    case "corrected_state":
      return correctedState(a.rollup);
    case "checks_green":
      return checksGreen(a.rollup);
    case "checks": {
      const collapsed = collapseChecks(a.contexts as unknown[]);
      return {
        collapsed,
        summary: checksSummary(collapsed, a.rollup as string | null),
        rollup_for_gate: rollupForGate(collapsed),
      };
    }
    case "tasks_of":
      return tasksOf(a.body as string | null);
    case "is_ci_claim":
      return isCiClaim(a.text);
    case "parse_triage":
      return parseTriage(input<string | null>(a.body ?? null), policy);
    case "gate_of":
      return gateOf(input<PrRecord>(a.rec), input<PrDetail>(a.detail), policy, a.index_kinds as string[]);
    case "agent_merge_of": {
      const d = input<PrDetail>(a.detail);
      return autoMergeOf(input<PrRecord>(a.rec), d, policy, d.read ? collapseChecks(d.contexts) : []);
    }
    case "merge_method":
      return mergeMethod(a.repo as PrDetail["repo"]);
    case "row":
      return row(
        input<PrRecord>(a.rec),
        input<PrDetail>(a.detail),
        policy,
        now,
        new Set(a.batch_heads as string[]),
        a.index_kinds as string[],
      );
    case "settle_next":
      return settleNext(input(a.row));
    case "build":
      return build(
        input<PrRecord[]>(a.records),
        input<Record<string, PrDetail>>(a.details),
        policy,
        now,
        a.index_kinds as Record<string, string[]>,
      );
    case "applies": {
      const r = row(input<PrRecord>(a.rec), input<PrDetail>(a.detail), policy, now, new Set());
      return applies(String(a.action), r, policy)[0];
    }
    case "standing_ok":
      return standingOk(String(a.action), policy)[0];
    case "gate_verdict": {
      const verdict = gateVerdict(a.pr, policy, trustOf(policy), String(a.repo), a.facts as never);
      return verdict ? [...verdict] : null;
    }
    case "trusted_author":
      return trustedAuthor(a.login, Boolean(a.is_bot), trustOf(policy));
    case "major_bump":
      return majorBump(String(a.title));
    default:
      throw new Error(`no engine call for the hub's ${c.fn}`);
  }
}

/** A gate verdict's `where` is renamed like `who`. */
function expected(c: Case): Json {
  if (c.fn === "gate_verdict" && Array.isArray(c.out)) {
    const [where, why] = c.out;
    return hubSide([where === "amr" ? "maintainer" : where, why ?? null] as Json);
  }
  return hubSide(c.out);
}

// ---------------------------------------------------------------------------------------------------------
// The fixtures
// ---------------------------------------------------------------------------------------------------------

const SOURCE = load<{ hub: { commit: string; dirty: string[] }; files: Record<string, number> }>("SOURCE.json");
const FILES = ["check_rollup", "prqueue"].flatMap((dir) =>
  readdirSync(new URL(`${dir}/`, DIR))
    .filter((f) => f.endsWith(".json"))
    .sort()
    .map((f) => `${dir}/${f}`),
);

describe("hub parity fixtures", () => {
  it("come from a clean hub commit and are all listed", () => {
    expect(SOURCE.hub.commit).toMatch(/^[0-9a-f]{40}$/);
    expect(SOURCE.hub.dirty).toEqual([]);
    expect(Object.keys(SOURCE.files).sort()).toEqual(FILES);
  });

  it("state the hub's configuration as a valid githubai policy", () => {
    expect(POLICY.gate.labels).toEqual(["needs-amr"]);
    expect(POLICY.auto_merge).toEqual(HUB_AUTO_MERGE);
    expect(POLICY.standing.enabled).toBe(false);
    expect(POLICY.markers.namespace).toBe("githubai");
  });
});

for (const file of FILES) {
  const doc = load<Doc>(file);
  const now = new Date(doc.now ?? "2026-11-15T12:00:00Z");
  const policies = new Map<string, Policy>();
  for (const [name, raw] of Object.entries(doc.policies ?? {})) {
    const parsed = PolicySchema.safeParse(withHubLane(raw));
    // A pattern that does not compile is refused by the schema; the gate still holds everything if one slips past.
    policies.set(name, parsed.success ? parsed.data : (withHubLane(raw) as unknown as Policy));
  }
  describe(`hub parity: ${file} (${doc.source})`, () => {
    it(`has the ${SOURCE.files[file]} cases SOURCE.json counts`, () => {
      expect(doc.cases.length).toBe(SOURCE.files[file]);
      expect(doc.cases.length).toBeGreaterThan(0);
    });
    it.each(doc.cases.map((c) => [c.name, c] as const))("%s", (_name, c) => {
      const policy = c.policy ? (policies.get(c.policy) as Policy) : POLICY;
      expect(policy).toBeDefined();
      expect(ours(run(c, policy, now))).toEqual(expected(c));
    });
  });
}

describe("hub parity: the policies the gate cases run under", () => {
  const doc = load<Doc>("prqueue/gate_verdict.json");
  it("are valid githubai policies, except the one whose pattern does not compile", () => {
    for (const [name, raw] of Object.entries(doc.policies ?? {})) {
      expect(PolicySchema.safeParse(withHubLane(raw)).success, name).toBe(name !== "bad-pattern");
    }
  });
});
