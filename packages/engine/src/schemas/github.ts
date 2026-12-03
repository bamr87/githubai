/**
 * Session, workspaces and the GitHub documents: repositories, issues, pull requests, runs, jobs and workflows
 * (FR1-FR5, FR8; hub tools/console/github_link.py status :372, list_repos :450, repo_detail :481).
 * Part of the wire contract re-exported by ../schemas.ts; its conventions apply here.
 */
import { z } from "zod";
import {
  IsoTimeSchema,
  listOf,
  ModeSchema,
  NwoSchema,
  PermissionLevelSchema,
  PermissionsSchema,
  RateLimitSchema,
  TokenKindSchema,
  TokenSourceSchema,
} from "./common";

// ---------------------------------------------------------------------------------------------------------
// Session and workspaces (FR1-FR3)
// ---------------------------------------------------------------------------------------------------------

/** `GET /api/v1/session`: who the core acts as, never the token itself (FR2; hub github_link.py status :372). */
export const SessionSchema = z
  .object({
    connected: z.boolean(),
    mode: ModeSchema,
    version: z.string(),
    login: z.string().nullable(),
    name: z.string().nullable(),
    avatar_url: z.string().nullable(),
    token: z.object({
      source: TokenSourceSchema.nullable(),
      kind: TokenKindSchema.nullable(),
      scopes: z.array(z.string()),
    }),
    rate: RateLimitSchema.nullable(),
    github: z.object({ api_url: z.string(), web_url: z.string() }),
    data_dir: z.string().nullable(),
    capabilities: z.object({
      /** Plans can be applied here (false in demo without fixtures for writes, or when not connected). */
      apply: z.boolean(),
      /** The Connect form takes a token (BYOT with none yet). */
      connect: z.boolean(),
      /** The host confirms applies natively (VS Code's modal), so the web dialog only previews. */
      native_confirm: z.boolean(),
    }),
    error: z.string().nullable(),
  })
  .meta({ id: "Session" });

/** The signed-in user's account or one of their organizations (FR3). `id` is the owner login. */
export const WorkspaceSchema = z
  .object({
    id: z.string(),
    login: z.string(),
    kind: z.enum(["user", "org"]),
    name: z.string().nullable(),
    avatar_url: z.string().nullable(),
    html_url: z.string(),
    /** The viewer's role in an organization; null for the user's own account. */
    role: z.enum(["admin", "member"]).nullable(),
  })
  .meta({ id: "Workspace" });
export const WorkspaceListSchema = listOf(WorkspaceSchema).meta({ id: "WorkspaceList" });

// ---------------------------------------------------------------------------------------------------------
// Repositories, issues, pull requests, runs and workflows (FR4, FR5, FR8)
// ---------------------------------------------------------------------------------------------------------

/** A repository in a workspace's list (hub github_link.py list_repos :450, de-fleeted: live permissions, no registry). */
export const RepoSchema = z
  .object({
    full_name: NwoSchema,
    owner: z.string(),
    name: z.string(),
    private: z.boolean(),
    archived: z.boolean(),
    fork: z.boolean(),
    description: z.string().nullable(),
    language: z.string().nullable(),
    default_branch: z.string(),
    html_url: z.string(),
    pushed_at: IsoTimeSchema.nullable(),
    /** GitHub's `open_issues_count`: open issues and open pull requests together. */
    open_issues: z.number().int().nonnegative(),
    stars: z.number().int().nonnegative(),
    permissions: PermissionsSchema,
    permission: PermissionLevelSchema,
  })
  .meta({ id: "Repo" });
export const RepoListSchema = listOf(RepoSchema).meta({ id: "RepoList" });

/** `GET /api/v1/repos/{owner}/{repo}`: the summary; issues, pulls, runs and workflows are their own lists. */
export const RepoDetailSchema = RepoSchema.extend({
  homepage: z.string().nullable(),
  visibility: z.string(),
  topics: z.array(z.string()),
  forks: z.number().int().nonnegative(),
  has_issues: z.boolean(),
  merge: z.object({
    merge_commit: z.boolean().nullable(),
    squash: z.boolean().nullable(),
    rebase: z.boolean().nullable(),
  }),
}).meta({ id: "RepoDetail" });

/** An open issue (hub github_link.py _slim_issue :470; pull requests are listed separately). */
export const IssueSchema = z
  .object({
    number: z.number().int().positive(),
    title: z.string(),
    state: z.string(),
    state_reason: z.string().nullable(),
    user: z.string().nullable(),
    labels: z.array(z.string()),
    assignees: z.array(z.string()),
    comments: z.number().int().nonnegative(),
    created_at: IsoTimeSchema,
    updated_at: IsoTimeSchema,
    html_url: z.string(),
  })
  .meta({ id: "Issue" });
export const IssueListSchema = listOf(IssueSchema).meta({ id: "IssueList" });

/** An open pull request in a repository's list (the queue's richer row is `PrRowSchema`). */
export const PullSchema = z
  .object({
    number: z.number().int().positive(),
    title: z.string(),
    state: z.string(),
    user: z.string().nullable(),
    draft: z.boolean(),
    head: z.string(),
    head_sha: z.string(),
    base: z.string(),
    labels: z.array(z.string()),
    created_at: IsoTimeSchema,
    updated_at: IsoTimeSchema,
    html_url: z.string(),
  })
  .meta({ id: "Pull" });
export const PullListSchema = listOf(PullSchema).meta({ id: "PullList" });

/** An Actions workflow run. `status` and `conclusion` are GitHub's values (queued, in_progress, completed, ...). */
export const RunSchema = z
  .object({
    id: z.number().int().positive(),
    name: z.string().nullable(),
    display_title: z.string().nullable(),
    /** The workflow file, `.github/workflows/x.yml`: the lane denylist reads it. */
    path: z.string().nullable(),
    workflow_id: z.number().int().positive(),
    run_number: z.number().int().nonnegative(),
    run_attempt: z.number().int().positive(),
    event: z.string(),
    status: z.string().nullable(),
    conclusion: z.string().nullable(),
    branch: z.string().nullable(),
    head_sha: z.string(),
    actor: z.string().nullable(),
    created_at: IsoTimeSchema,
    updated_at: IsoTimeSchema,
    html_url: z.string(),
  })
  .meta({ id: "Run" });
export const RunListSchema = listOf(RunSchema)
  .extend({
    /**
     * GitHub's own clock when it answered (its `Date` header), or absent when it sent none (a recorded world): what
     * the 30-day re-run window is judged by (`rerunRefusal`), never the reader's clock.
     */
    as_of: IsoTimeSchema.optional(),
  })
  .meta({ id: "RunList" });

export const RunStepSchema = z
  .object({
    number: z.number().int().nonnegative(),
    name: z.string(),
    status: z.string(),
    conclusion: z.string().nullable(),
    started_at: IsoTimeSchema.nullable(),
    completed_at: IsoTimeSchema.nullable(),
  })
  .meta({ id: "RunStep" });

/** One job of a run, with its steps. */
export const RunJobSchema = z
  .object({
    id: z.number().int().positive(),
    run_id: z.number().int().positive(),
    run_attempt: z.number().int().positive(),
    name: z.string(),
    status: z.string(),
    conclusion: z.string().nullable(),
    started_at: IsoTimeSchema.nullable(),
    completed_at: IsoTimeSchema.nullable(),
    html_url: z.string().nullable(),
    steps: z.array(RunStepSchema),
  })
  .meta({ id: "RunJob" });
export const RunJobListSchema = listOf(RunJobSchema).meta({ id: "RunJobList" });

/** A workflow file. `state` is GitHub's (active, disabled_manually, disabled_inactivity, ...). */
export const WorkflowSchema = z
  .object({
    id: z.number().int().positive(),
    name: z.string(),
    path: z.string(),
    state: z.string(),
    html_url: z.string(),
  })
  .meta({ id: "Workflow" });
export const WorkflowListSchema = listOf(WorkflowSchema).meta({ id: "WorkflowList" });

// ---------------------------------------------------------------------------------------------------------
// Inferred types
// ---------------------------------------------------------------------------------------------------------

export type Session = z.infer<typeof SessionSchema>;
export type Workspace = z.infer<typeof WorkspaceSchema>;
export type WorkspaceList = z.infer<typeof WorkspaceListSchema>;
export type Repo = z.infer<typeof RepoSchema>;
export type RepoList = z.infer<typeof RepoListSchema>;
export type RepoDetail = z.infer<typeof RepoDetailSchema>;
export type Issue = z.infer<typeof IssueSchema>;
export type IssueList = z.infer<typeof IssueListSchema>;
export type Pull = z.infer<typeof PullSchema>;
export type PullList = z.infer<typeof PullListSchema>;
export type Run = z.infer<typeof RunSchema>;
export type RunList = z.infer<typeof RunListSchema>;
export type RunStep = z.infer<typeof RunStepSchema>;
export type RunJob = z.infer<typeof RunJobSchema>;
export type RunJobList = z.infer<typeof RunJobListSchema>;
export type Workflow = z.infer<typeof WorkflowSchema>;
export type WorkflowList = z.infer<typeof WorkflowListSchema>;
