/**
 * The PR queue, githubai.prs/v1 (FR18; hub tools/console/web/src/api/prTypes.ts, tools/fleetcore/prqueue.py
 * row :759, build :815, ACTIONS :866, tools/fleetcore/prdecide.py GROUPS :185).
 * Part of the wire contract re-exported by ../schemas.ts; its conventions apply here.
 */
import { z } from "zod";
import { IsoTimeSchema, NwoSchema, SCHEMA_IDS } from "./common";

// ---------------------------------------------------------------------------------------------------------
// The PR queue, githubai.prs/v1 (FR18; hub prTypes.ts, prqueue.py, prdecide.py)
// ---------------------------------------------------------------------------------------------------------

/**
 * Who moves a pull request next (packages/CONTRACTS.md renames the hub's `amr` and `loop`): the maintainer, an agent,
 * the author (a conflict, requested changes, an unfinished draft), or `ci` (checks running or queued, GitHub still
 * computing: nothing to do but wait).
 */
export const PR_WHO = ["maintainer", "agent", "author", "ci"] as const;
export const PR_CHECK_STATES = [
  "failing",
  "action_required",
  "cancelled",
  "pending",
  "green",
  "skipped",
  "none",
] as const;
export const PR_VERDICTS = ["ready", "waiting", "not-ready"] as const;
export const PR_ITEM_STATES = ["done", "todo", "wait", "held", "note"] as const;
export const PR_KINDS = ["security", "dependabot", "release", "batch", "harness", "ratification", "draft"] as const;
export const PR_FLAGS = ["unlabelled", "stale-comment", "no-comment", "open-tasks", "tasks-contradict"] as const;
/** The queue's bulk actions; `gate-label` adds the policy's first gate label. Merge and close are not built (PRD FR21). */
export const PR_ACTIONS = [
  "ready",
  "update-branch",
  "rerun",
  "comment",
  "gate-label",
  "ask",
  "decide",
  "agent",
] as const;
/** What `next.act` and a readiness item's `act` may name: a bulk action, or `merge`/`close`, which are only
 * hints that the step is the maintainer's on GitHub (no plan action, API action list or MCP tool performs them), or
 * `auto-merge`, a hint that the maintainer may hand the pull request to the repository's own auto-merge lane by its
 * label (no bulk action applies it yet; the lane never merges by itself, GitHub's auto-merge does). */
export const PR_NEXT_ACTS = [...PR_ACTIONS, "merge", "close", "auto-merge"] as const;
export const PR_GROUPS = [
  "questions",
  "decide",
  "mark-ready",
  "auto-merge",
  "fix-checks",
  "rerun",
  "update",
  "conflicts",
  "waiting",
  "author",
  "other",
] as const;

export const PrWhoSchema = z.enum(PR_WHO).meta({ id: "PrWho" });
export const PrCheckStateSchema = z.enum(PR_CHECK_STATES).meta({ id: "PrCheckState" });
export const PrVerdictSchema = z.enum(PR_VERDICTS).meta({ id: "PrVerdict" });
export const PrItemStateSchema = z.enum(PR_ITEM_STATES).meta({ id: "PrItemState" });
export const PrKindSchema = z.enum(PR_KINDS).meta({ id: "PrKind" });
export const PrFlagSchema = z.enum(PR_FLAGS).meta({ id: "PrFlag" });
export const PrActionIdSchema = z.enum(PR_ACTIONS).meta({ id: "PrActionId" });
export const PrNextActSchema = z.enum(PR_NEXT_ACTS).meta({ id: "PrNextAct" });
export const PrGroupIdSchema = z.enum(PR_GROUPS).meta({ id: "PrGroupId" });

/** One check on the head commit after superseded runs are set aside (prqueue.py collapse_checks :214). */
export const PrCheckRunSchema = z
  .object({
    name: z.string(),
    workflow: z.string(),
    kind: z.enum(["check", "status"]),
    status: z.string(),
    conclusion: z.string(),
    state: PrCheckStateSchema,
    at: z.string().optional(),
    url: z.string().optional(),
    run_id: z.number().int().optional(),
    event: z.string().optional(),
    /** Runs of this check set aside as superseded (on the latest run only). */
    superseded: z.number().int().nonnegative().optional(),
    /** An earlier run kept because it could change the verdict (an earlier failure). */
    earlier: z.boolean().optional(),
  })
  .meta({ id: "PrCheckRun" });

/** The collapsed checks as one state (prqueue.py checks_summary :253). */
export const PrChecksSchema = z
  .object({
    state: PrCheckStateSchema,
    rollup: z.string().nullable(),
    total: z.number().int().nonnegative(),
    superseded: z.number().int().nonnegative(),
    failing: z.array(z.string()),
    cancelled: z.array(z.string()),
    pending: z.array(z.string()),
    action_required: z.array(z.string()),
    green: z.number().int().nonnegative(),
    skipped: z.number().int().nonnegative(),
    /** GitHub shows the checks red only because of a cancelled run that a later run superseded. */
    false_red: z
      .boolean()
      .describe("GitHub shows the checks red only because of a cancelled run that a later run superseded"),
    unread: z.boolean().optional(),
    /**
     * More checks ran on the head commit than were read (GitHub returns the first 100): the state is never better than
     * GitHub's own rollup, and `false_red` is never claimed.
     */
    incomplete: z.boolean().optional(),
    /** The checks read and GitHub's count of them, when `incomplete`. */
    contexts_read: z.number().int().nonnegative().optional(),
    contexts_total: z.number().int().nonnegative().optional(),
  })
  .meta({ id: "PrChecks" });

/** One thing that is, or is not, left before a pull request merges (prqueue.py readiness_of :469). */
export const PrReadinessItemSchema = z
  .object({
    key: z.string(),
    state: PrItemStateSchema,
    text: z.string(),
    who: PrWhoSchema.optional(),
    act: PrNextActSchema.optional(),
  })
  .meta({ id: "PrReadinessItem" });

export const PrReadinessSchema = z
  .object({
    verdict: PrVerdictSchema,
    left: z.number().int().nonnegative(),
    /** Who merges it once nothing is left: the maintainer, or the repository's own auto-merge lane (via GitHub). */
    merge: z.enum(["maintainer", "auto-merge"]).nullable(),
    items: z.array(PrReadinessItemSchema),
  })
  .meta({ id: "PrReadiness" });

/** A question asked of the maintainer as one marker comment (prdecide.py; P2). Its text is data read from GitHub. */
export const PrDecisionSchema = z
  .object({
    id: z.string(),
    question: z.string(),
    options: z.array(z.object({ key: z.string(), text: z.string(), chosen: z.boolean() })),
    open: z.boolean(),
    suggested: z.string().optional(),
    suggested_why: z.string().optional(),
    context: z.string().optional(),
    asked_by: z.string().optional(),
    asked_at: z.string().optional(),
    decided: z
      .object({
        choice: z.string(),
        by: z.string().optional(),
        at: z.string().optional(),
        note: z.string().optional(),
        via: z.string().optional(),
      })
      .optional(),
    problem: z.string().optional(),
    comment_id: z.number().int().optional(),
    url: z.string().optional(),
    updated_at: z.string().optional(),
  })
  .meta({ id: "PrDecision" });

/** Who moves it next, what they do, why, and the bulk action that does it (prqueue.py next_of :685). */
export const PrNextSchema = z
  .object({
    who: PrWhoSchema,
    action: z.string(),
    why: z.string(),
    act: PrNextActSchema.optional(),
    command: z.string().optional(),
  })
  .meta({ id: "PrNext" });

/** The `<!-- githubai:pr-triage -->` comment parsed as a hint for the person, never an instruction. */
export const PrTriageSchema = z
  .object({
    next_action: z.string().optional(),
    question: z.string().optional(),
    commands: z.array(z.string()).optional(),
    who_hint: PrWhoSchema.optional(),
    url: z.string().optional(),
    updated_at: z.string().optional(),
  })
  .meta({ id: "PrTriage" });

export const PrTasksSchema = z
  .object({
    total: z.number().int().nonnegative(),
    done: z.number().int().nonnegative(),
    open: z.number().int().nonnegative(),
    options: z.number().int().nonnegative(),
    items: z.array(z.string()),
    ci_open: z.boolean(),
    ci_items: z.number().int().nonnegative().optional(),
  })
  .meta({ id: "PrTasks" });

/** One open pull request as the queue reads it (prqueue.py row :759). Absent fields were not read. */
export const PrRowSchema = z
  .object({
    key: z.string(),
    repo: NwoSchema,
    number: z.number().int().positive(),
    title: z.string(),
    url: z.string(),
    author: z.string(),
    bot: z.boolean(),
    draft: z.boolean(),
    private: z.boolean(),
    labels: z.array(z.string()),
    created_at: z.string().optional(),
    updated_at: z.string().optional(),
    age_days: z.number().int().nonnegative().optional(),
    idle_days: z.number().int().nonnegative().optional(),
    head: z.string().optional(),
    base: z.string().optional(),
    head_sha: z.string().optional(),
    mergeable: z.string().optional(),
    merge_state: z.string().optional(),
    review: z.string().optional(),
    files: z.number().int().nonnegative().optional(),
    checks: PrChecksSchema,
    check_runs: z.array(PrCheckRunSchema),
    kinds: z.array(PrKindSchema),
    batch: z.string().optional(),
    gate: z.object({ gated: z.boolean(), reason: z.string() }),
    merge_method: z.enum(["merge", "squash", "rebase"]).optional(),
    /** Eligible for the repository's own auto-merge lane under the policy's rules, and why (or why not). */
    auto_merge: z.object({ ok: z.boolean(), why: z.string() }),
    next: PrNextSchema,
    triage: PrTriageSchema.optional(),
    read: z.boolean(),
    read_at: z.string().optional(),
    review_threads: z.number().int().nonnegative().optional(),
    decisions: z.array(PrDecisionSchema).optional(),
    tasks: PrTasksSchema.optional(),
    label: z.object({
      state: z.enum(["labelled", "missing", "not-needed"]),
      repo_has_label: z.boolean().optional(),
    }),
    comment: z.object({ state: z.enum(["none", "current", "stale"]), why: z.array(z.string()).optional() }),
    /** Where what the pull request says about itself disagrees with the queue's reading. */
    flags: z.array(PrFlagSchema),
    readiness: PrReadinessSchema,
    /** The one group the row belongs to. */
    group: PrGroupIdSchema,
    /** The bulk actions that have something to do on this row, by the last read. */
    applies: z.array(PrActionIdSchema),
  })
  .meta({ id: "PrRow" });

/** One bulk action of the queue. Merge and close are never in this list. */
export const PrActionSchema = z
  .object({
    id: PrActionIdSchema,
    title: z.string(),
    writes: z.string(),
    governed: z.string(),
    enabled: z.boolean(),
    why: z.string(),
    spend: z.boolean(),
    /** It can be undone and neither merges, closes nor spends. */
    reversible: z.boolean(),
    /** An agent may apply it without a person's confirm per plan (standing approval; off by default). */
    standing: z.boolean(),
    op: z.string().optional(),
  })
  .meta({ id: "PrAction" });

/** A head branch open in several repositories: one change fanned out. */
export const PrBatchSchema = z
  .object({
    head: z.string(),
    count: z.number().int().nonnegative(),
    repos: z.number().int().nonnegative(),
    green: z.number().int().nonnegative(),
    gated: z.number().int().nonnegative(),
    draft: z.number().int().nonnegative(),
    keys: z.array(z.string()),
  })
  .meta({ id: "PrBatch" });

export const PrGroupPartSchema = z
  .object({ id: z.string(), title: z.string(), count: z.number().int().nonnegative(), keys: z.array(z.string()) })
  .meta({ id: "PrGroupPart" });

/** The rows that take one decision: who moves them, the bulk action that does, and its parts. */
export const PrGroupSchema = z
  .object({
    id: PrGroupIdSchema,
    title: z.string(),
    who: PrWhoSchema,
    act: PrNextActSchema.nullable(),
    hint: z.string(),
    count: z.number().int().nonnegative(),
    keys: z.array(z.string()),
    parts: z.array(PrGroupPartSchema),
    standing: z.boolean(),
  })
  .meta({ id: "PrGroup" });

export const PrHygieneSchema = z
  .object({
    id: z.string(),
    title: z.string(),
    act: PrActionIdSchema,
    count: z.number().int().nonnegative(),
    keys: z.array(z.string()),
    standing: z.boolean(),
    hint: z.string(),
    blocked: z
      .object({ count: z.number().int().nonnegative(), repos: z.array(z.string()), why: z.string() })
      .optional(),
  })
  .meta({ id: "PrHygiene" });

/** Standing approval: the reversible actions an agent may apply without a confirm per plan. Off by default. */
export const PrStandingSchema = z
  .object({
    enabled: z.boolean(),
    actions: z.array(PrActionIdSchema),
    per_hour: z.number().int().nonnegative(),
    why: z.string(),
  })
  .meta({ id: "PrStanding" });

const count = z.number().int().nonnegative();

export const PrCountsSchema = z
  .object({
    total: count,
    who: z.record(PrWhoSchema, count),
    kinds: z.record(PrKindSchema, count),
    gated: count,
    ungated: count,
    checks: z.record(PrCheckStateSchema, count),
    false_red: count,
    auto_mergeable: count,
    unread: count,
    triaged: count,
    flags: z.record(PrFlagSchema, count),
    tasks: z.object({ with: count, done: count, total: count }),
    repos_without_gate_label: count,
    readiness: z.record(PrVerdictSchema, count),
    decisions: z.object({ open: count, total: count }),
    groups: z.record(z.string(), count),
  })
  .meta({ id: "PrCounts" });

/** What the engine's `build()` returns (prqueue.py build :815). */
export const PrQueueBuildSchema = z
  .object({
    schema: z.literal(SCHEMA_IDS.prs),
    generated_at: IsoTimeSchema,
    rows: z.array(PrRowSchema),
    batches: z.array(PrBatchSchema),
    groups: z.array(PrGroupSchema),
    hygiene: z.array(PrHygieneSchema),
    counts: PrCountsSchema,
    standing: PrStandingSchema,
    actions: z.array(PrActionSchema),
  })
  .meta({ id: "PrQueueBuild" });

/** `GET /api/v1/prs?workspace=`: the build plus what the reader knows about its own read (never green when unread). */
export const PrQueueSchema = PrQueueBuildSchema.extend({
  workspace: z.string(),
  status: z.enum(["ok", "partial", "error"]),
  complete: z.boolean(),
  detail: z.object({ wanted: count, read: count, stale: count, ttl_s: count }),
  elapsed_s: z.number().nonnegative(),
  budget_s: z.number().nonnegative(),
  warnings: z.array(z.string()),
  errors: z.array(z.object({ stage: z.string().optional(), kind: z.string().optional(), message: z.string() })),
  hint: z.string().nullable().optional(),
}).meta({ id: "PrQueue" });

// ---------------------------------------------------------------------------------------------------------
// Inferred types
// ---------------------------------------------------------------------------------------------------------

export type PrWho = z.infer<typeof PrWhoSchema>;
export type PrCheckState = z.infer<typeof PrCheckStateSchema>;
export type PrVerdict = z.infer<typeof PrVerdictSchema>;
export type PrItemState = z.infer<typeof PrItemStateSchema>;
export type PrKind = z.infer<typeof PrKindSchema>;
export type PrFlag = z.infer<typeof PrFlagSchema>;
export type PrActionId = z.infer<typeof PrActionIdSchema>;
export type PrNextAct = z.infer<typeof PrNextActSchema>;
export type PrGroupId = z.infer<typeof PrGroupIdSchema>;
export type PrCheckRun = z.infer<typeof PrCheckRunSchema>;
export type PrChecks = z.infer<typeof PrChecksSchema>;
export type PrReadinessItem = z.infer<typeof PrReadinessItemSchema>;
export type PrReadiness = z.infer<typeof PrReadinessSchema>;
export type PrDecision = z.infer<typeof PrDecisionSchema>;
export type PrNext = z.infer<typeof PrNextSchema>;
export type PrTriage = z.infer<typeof PrTriageSchema>;
export type PrTasks = z.infer<typeof PrTasksSchema>;
export type PrRow = z.infer<typeof PrRowSchema>;
export type PrAction = z.infer<typeof PrActionSchema>;
export type PrBatch = z.infer<typeof PrBatchSchema>;
export type PrGroupPart = z.infer<typeof PrGroupPartSchema>;
export type PrGroup = z.infer<typeof PrGroupSchema>;
export type PrHygiene = z.infer<typeof PrHygieneSchema>;
export type PrStanding = z.infer<typeof PrStandingSchema>;
export type PrCounts = z.infer<typeof PrCountsSchema>;
export type PrQueueBuild = z.infer<typeof PrQueueBuildSchema>;
export type PrQueue = z.infer<typeof PrQueueSchema>;
