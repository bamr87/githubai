/**
 * The workspace policy: the rules the PR queue, the gate and the plan protocol read, as data the workspace
 * supplies (constitution I9). It replaces the hub's control-plane settings for its PR queue and decision index and
 * the inputs of `tools/weekly/closeout.py` (`config` :98, `trust` :123, `gate_patterns` :471) and the constants of
 * `tools/fleetcore/prqueue.py` (`HOLD_LABELS` :85, `REVIEWED_LOOPS` :89, `DEFAULTS` :92, `HARNESS_PATHS` :113,
 * `HARNESS_HEADS` :121), so the engine holds no repository, label or person of its own.
 *
 * P0 serves `DEFAULT_POLICY` for every workspace. From P2 the policy is read live from the org's `.github`
 * repository (`.github/githubai-org.yml`, `console:` section), the user's own `.github` repository or
 * `~/.config/githubai/policy.yml` (FR29) and passed through `policyOf`.
 *
 * Patterns (`gate.paths`, `gate.repo_paths`, `prs.harness_paths`, `prs.harness_heads`) are JavaScript regular
 * expression sources matched case-insensitively, the form the hub's close-out uses, so the hub's own rules are
 * expressible as data (the hub-policy parity fixture). A source that does not compile is refused.
 */
import { z } from "zod";
import { PrActionIdSchema, SCHEMA_IDS } from "./schemas";

/** The ceilings constitution I2 fixes: a policy may tighten them, never loosen them. */
export const CAPS = {
  /** Operations in one plan. */
  planOps: 50,
  /** Operations applied per hour in one workspace. */
  hourlyOps: 200,
  /** Seconds a plan stays appliable. */
  planTtlS: 900,
} as const;

function compiles(source: string): boolean {
  try {
    new RegExp(source, "i");
    return true;
  } catch {
    return false;
  }
}

const names = z.array(z.string().min(1));
const patterns = z.array(
  z.string().min(1).refine(compiles, { message: "not a JavaScript regular expression source that compiles" }),
);
const int = (min: number, max: number) => z.number().int().min(min).max(max);

export const PolicySchema = z
  .object({
    schema: z.literal(SCHEMA_IDS.policy),
    /** githubai's HTML-comment markers, and how a triage comment may name the maintainer. */
    markers: z.object({
      /** The namespace of the markers: `<!-- githubai:pr-triage -->`, `<!-- githubai:decision id=… -->`. */
      namespace: z.string().regex(/^[a-z][a-z0-9-]{0,31}$/),
      /** Names a triage comment's "Next action:" may start with to mean the maintainer, besides "the maintainer" and "you". */
      maintainer_names: names,
    }),
    /** The review gate: what holds a pull request for the maintainer, asked as if it were green and mergeable. */
    gate: z.object({
      /** Labels that put a pull request behind the gate; the `gate-label` action adds the first. `policyOf` only adds. */
      labels: names,
      /** Labels the gate reads as a hold (a person decides). `policyOf` only adds. */
      hold_labels: names,
      /** Changed paths that put a pull request behind the gate. `policyOf` only adds. */
      paths: patterns,
      /** Extra gated paths for one repository, keyed by owner/name (any case). */
      repo_paths: z.record(z.string(), patterns),
      /** Head-branch prefixes whose merge does more than land code (a release). An empty list keeps the base. */
      release_heads: names,
      /** Repositories whose every merge stays with the maintainer. */
      never_merge: names,
    }),
    /** Merge readiness: what readiness shows as held for a person besides the gate. */
    readiness: z.object({
      /** Labels that say "a person decides this one" though the gate does not read them. `policyOf` only adds. */
      hold_labels: names,
      /** Automations whose pull requests a person reviews by the automation's own promise (head prefix or label). */
      reviewed_loops: z.array(z.object({ head_prefix: z.string(), label: z.string(), why: z.string() })),
    }),
    /** Whose pull requests the gate trusts. A person spelled `x[bot]` or `app/x` is trusted only as a bot. */
    trust: z.object({
      people: names,
      bots: names,
      /** Bots whose titles are read for a major version bump; they are trusted as bots too. */
      dependabot: names,
    }),
    /**
     * The repository's own auto-merge lane (githubai's `claude-auto-merge.yml`, configured by `automation.auto_merge`):
     * which pull requests the queue calls eligible for it, and how one is handed to it. Nothing here merges: no agent
     * merges (constitution § 4), and the lane only approves what its review finds minor and turns on GitHub's
     * auto-merge, which waits for branch protection and the required checks. Every rule is the workspace's.
     */
    auto_merge: z.object({
      /**
       * The label that hands a pull request to the lane (`automation.auto_merge.trigger_label`); a labelled pull
       * request needs no trusted author, as in the lane. Empty: the lane is reached only through `trust`.
       */
      label: z.string().max(50),
      /** The merge methods the lane may use; a repository that allows none of them is held. Empty: any it allows. */
      methods: z.array(z.enum(["merge", "squash", "rebase"])),
      /** Whether a pull request in a private repository may go to the lane. */
      private_repos: z.boolean(),
      /** Whether only a pull request into the repository's default branch may go to the lane. */
      default_branch_only: z.boolean(),
    }),
    /** The PR queue's reader and model knobs. */
    prs: z.object({
      ttl_s: int(30, 86400),
      budget_s: int(1, 120),
      detail_batch: int(1, 20),
      concurrency: int(1, 16),
      batch_min_repos: int(2, 50),
      draft_stale_days: int(1, 3650),
      rerun_wait_s: int(0, 3600),
      /** Changed paths that make a pull request an AI-harness change. */
      harness_paths: patterns,
      /** Head-branch patterns that make a pull request an AI-harness change. */
      harness_heads: patterns,
    }),
    /**
     * Standing approval: the reversible actions an agent could apply without a person's confirm per plan. It stays
     * off: an agent never applies a plan (constitution I3), so `enabled` is pinned false and only an amendment
     * lifts it. The action list says which actions would qualify.
     */
    standing: z.object({
      enabled: z.literal(false),
      actions: z.array(PrActionIdSchema),
      per_hour: int(1, CAPS.hourlyOps),
    }),
    /** The write caps (constitution I2), tightened only. */
    caps: z.object({
      plan_ops: int(1, CAPS.planOps),
      hourly_ops: int(1, CAPS.hourlyOps),
      plan_ttl_s: int(30, CAPS.planTtlS),
    }),
  })
  .meta({ id: "Policy" });

export type Policy = z.infer<typeof PolicySchema>;

/** The AI-harness paths any repository has: what an agent reads as instructions or runs as (hub prqueue.py HARNESS_PATHS, de-fleeted). */
export const DEFAULT_HARNESS_PATHS: readonly string[] = [
  "(^|/)\\.claude/",
  "(^|/)(CLAUDE|AGENTS)\\.md$",
  "(^|/)\\.mcp\\.json$",
  "(^|/)\\.github/(agents|prompts|instructions|copilot-instructions\\.md)",
  "(^|/)\\.github/workflows/[^/]*(claude|copilot|agent|ai[-_])[^/]*\\.ya?ml$",
];

/** The hold labels of the default policy, for the gate and for readiness. */
export const DEFAULT_HOLD_LABELS: readonly string[] = ["do-not-merge", "blocked", "claude:needs-human"];

/** The auto-merge lane's label in githubai's own configuration (`profiles/_base.yml` `automation.auto_merge`). */
export const DEFAULT_AUTO_MERGE_LABEL = "claude:auto-merge";

/** The reversible queue actions (hub prqueue.py REVERSIBLE :899, with the hub's label action renamed `gate-label`). */
export const REVERSIBLE_PR_ACTIONS = ["ready", "update-branch", "rerun", "comment", "gate-label", "ask"] as const;

/** The policy every workspace gets until it supplies its own (rebuild plan § 3, `engine/src/policy.ts`). */
export const DEFAULT_POLICY: Policy = {
  schema: SCHEMA_IDS.policy,
  markers: { namespace: "githubai", maintainer_names: [] },
  gate: {
    labels: [],
    hold_labels: [...DEFAULT_HOLD_LABELS],
    paths: ["(^|/)\\.github/workflows/"],
    repo_paths: {},
    release_heads: ["release-please--"],
    never_merge: [],
  },
  readiness: {
    hold_labels: [...DEFAULT_HOLD_LABELS],
    reviewed_loops: [],
  },
  trust: {
    people: [],
    bots: ["dependabot[bot]", "renovate[bot]"],
    dependabot: ["dependabot[bot]"],
  },
  // The lane's own defaults: its label, any method the repository allows, private repositories and any base branch.
  auto_merge: { label: DEFAULT_AUTO_MERGE_LABEL, methods: [], private_repos: true, default_branch_only: false },
  prs: {
    ttl_s: 600,
    budget_s: 20,
    detail_batch: 5,
    concurrency: 6,
    batch_min_repos: 2,
    draft_stale_days: 14,
    rerun_wait_s: 900,
    harness_paths: [...DEFAULT_HARNESS_PATHS],
    harness_heads: [],
  },
  standing: { enabled: false, actions: [...REVERSIBLE_PR_ACTIONS], per_hour: CAPS.hourlyOps },
  caps: { plan_ops: CAPS.planOps, hourly_ops: CAPS.hourlyOps, plan_ttl_s: CAPS.planTtlS },
};

/** A partial policy, as a policy file states it: any section or key may be left out. */
export type PolicyInput = {
  [K in keyof Omit<Policy, "schema">]?: Partial<Policy[K]>;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The lists a policy file can only add to, so it cannot open the gate (hub closeout.py `config` :98, `_held` :184). */
const GROW_ONLY: readonly (readonly [section: string, key: string])[] = [
  ["gate", "paths"],
  ["gate", "labels"],
  ["gate", "hold_labels"],
  ["readiness", "hold_labels"],
];

/**
 * The effective policy: `input` over `base`, section by section, then validated. A list replaces its base, except
 * the gate's paths and labels and the hold labels, which only ever grow, and `gate.release_heads`, which keeps its
 * base when emptied. Throws a ZodError when the result is invalid; the caller reports it and keeps the base.
 */
export function policyOf(input?: PolicyInput | null, base: Policy = DEFAULT_POLICY): Policy {
  const out: Record<string, unknown> = jsonCopy(base);
  if (isRecord(input)) {
    for (const [section, value] of Object.entries(input)) {
      if (section === "schema" || !isRecord(value)) continue;
      const current = out[section];
      out[section] = isRecord(current) ? { ...current, ...value } : value;
    }
    for (const [section, key] of GROW_ONLY) {
      const given = (input as Record<string, unknown>)[section];
      const added = isRecord(given) ? given[key] : undefined;
      const from = (base as unknown as Record<string, Record<string, string[]>>)[section]?.[key] ?? [];
      (out[section] as Record<string, unknown>)[key] = [...new Set([...from, ...(Array.isArray(added) ? added : [])])];
    }
    const gate = out.gate as Record<string, unknown>;
    if (Array.isArray(gate.release_heads) && gate.release_heads.length === 0) {
      gate.release_heads = [...base.gate.release_heads];
    }
  }
  return PolicySchema.parse(out);
}

/** A deep copy of plain JSON data (the engine has no host globals, so no `structuredClone`). */
function jsonCopy<T>(value: T): Record<string, unknown> {
  return JSON.parse(JSON.stringify(value)) as Record<string, unknown>;
}
