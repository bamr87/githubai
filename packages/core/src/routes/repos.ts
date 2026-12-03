/**
 * The repository browser (FR4, FR5, FR8): a workspace's repositories with live permission badges, one repository's
 * summary, and its open issues, open pull requests, Actions runs (with jobs and steps) and workflows, read live with
 * the acting token.
 *
 * Ported from hub tools/console/github_link.py `list_repos` :450 (GitHub's `permissions` instead of the fleet
 * registry: githubai writes wherever GitHub lets the signed-in user write) and `repo_detail` :481 (one call per list
 * rather than one fan-out, so a page reads only the tab it shows).
 */
import {
  IssueListSchema,
  LOGIN_PATTERN,
  PullListSchema,
  RepoDetailSchema,
  RepoListSchema,
  RunJobListSchema,
  RunListSchema,
  sameLogin,
  WorkflowListSchema,
} from "@bamr87/githubai-engine";
import { type GithubClient, ghPath, isGithubError, type PageResult } from "@bamr87/githubai-github";
import { createRoute } from "@hono/zod-openapi";
import { z } from "zod";
import { CoreError } from "../errors";
import { API_ERRORS, type CoreContext, errors, json, router } from "../http";
import { isRaw, issueOf, jobOf, mapped, pullOf, repoDetailOf, repoOf, runOf, workflowOf } from "../map";
import { requireIdentity } from "../middleware/identity";

/** A GitHub repository name (not `.` or `..`, which would walk a path). */
const REPO_NAME = /^(?!\.\.?$)[A-Za-z0-9._-]{1,100}$/;

export const WorkspaceQuerySchema = z.object({
  workspace: z.string().regex(LOGIN_PATTERN).describe("The workspace: the user's login or an organization"),
});

export const RepoParamsSchema = z.object({
  owner: z.string().regex(LOGIN_PATTERN).describe("The repository's owner"),
  repo: z.string().regex(REPO_NAME).describe("The repository's name"),
});

const RunParamsSchema = RepoParamsSchema.extend({
  run_id: z
    .string()
    .regex(/^[1-9][0-9]{0,15}$/)
    .describe("The run id"),
});

const StateQuerySchema = z.object({
  state: z.enum(["open", "closed", "all"]).optional().describe("Default open"),
});

/** GitHub's run status filter values. */
const RUN_STATUSES = [
  "completed",
  "action_required",
  "cancelled",
  "failure",
  "neutral",
  "skipped",
  "stale",
  "success",
  "timed_out",
  "in_progress",
  "queued",
  "requested",
  "waiting",
  "pending",
] as const;

const RunsQuerySchema = z.object({
  branch: z
    .string()
    .regex(/^[A-Za-z0-9._/-]{1,255}$/)
    .optional()
    .describe("Only runs on this branch"),
  status: z.enum(RUN_STATUSES).optional().describe("Only runs with this status or conclusion"),
});

/**
 * The read limits of each list (pages of GitHub's maximum, 100, except where GitHub's own default is smaller). The
 * issues list counts issues only (GitHub's list also returns pull requests, which are dropped), reading on until it
 * has 100 or the list ends, within `maxPages`.
 */
export const LIST_LIMITS = {
  repos: { perPage: 100, maxItems: 1000 },
  issues: { perPage: 100, maxItems: 100, maxPages: 5 },
  pulls: { perPage: 50, maxItems: 100 },
  runs: { perPage: 50, maxItems: 50 },
  jobs: { perPage: 100, maxItems: 300 },
  workflows: { perPage: 100, maxItems: 300 },
} as const;

const tags = ["repos"];

const reposRoute = createRoute({
  method: "get",
  path: "/repos",
  summary: "A workspace's repositories with live permissions",
  tags,
  request: { query: WorkspaceQuerySchema },
  responses: { 200: json(RepoListSchema, "The repositories"), ...errors(...API_ERRORS) },
});

const repoRoute = createRoute({
  method: "get",
  path: "/repos/{owner}/{repo}",
  summary: "One repository's summary",
  tags,
  request: { params: RepoParamsSchema },
  responses: { 200: json(RepoDetailSchema, "The repository"), ...errors(...API_ERRORS) },
});

const issuesRoute = createRoute({
  method: "get",
  path: "/repos/{owner}/{repo}/issues",
  summary: "A repository's issues (pull requests left out)",
  tags,
  request: { params: RepoParamsSchema, query: StateQuerySchema },
  responses: { 200: json(IssueListSchema, "The issues"), ...errors(...API_ERRORS) },
});

const pullsRoute = createRoute({
  method: "get",
  path: "/repos/{owner}/{repo}/pulls",
  summary: "A repository's pull requests",
  tags,
  request: { params: RepoParamsSchema, query: StateQuerySchema },
  responses: { 200: json(PullListSchema, "The pull requests"), ...errors(...API_ERRORS) },
});

const runsRoute = createRoute({
  method: "get",
  path: "/repos/{owner}/{repo}/runs",
  summary: "A repository's Actions runs, newest first",
  tags,
  request: { params: RepoParamsSchema, query: RunsQuerySchema },
  responses: { 200: json(RunListSchema, "The runs"), ...errors(...API_ERRORS) },
});

const jobsRoute = createRoute({
  method: "get",
  path: "/repos/{owner}/{repo}/runs/{run_id}/jobs",
  summary: "One run's jobs with their steps",
  tags,
  request: { params: RunParamsSchema },
  responses: { 200: json(RunJobListSchema, "The jobs"), ...errors(...API_ERRORS) },
});

const workflowsRoute = createRoute({
  method: "get",
  path: "/repos/{owner}/{repo}/workflows",
  summary: "A repository's workflows",
  tags,
  request: { params: RepoParamsSchema },
  responses: { 200: json(WorkflowListSchema, "The workflows"), ...errors(...API_ERRORS) },
});

/**
 * A workspace's repositories: the user's own (private ones included) when the workspace is the signed-in login,
 * else the organization's; an owner that is not an organization is read as a user's public repositories. An
 * organization GitHub hides behind SAML single sign-on (a 404 or 403 with `X-GitHub-SSO: required`) is refused as
 * such (`sso_required`), never read as the public list of a user of that name.
 */
export async function workspaceRepos(gh: GithubClient, workspace: string, login: string): Promise<PageResult<unknown>> {
  const { perPage, maxItems } = LIST_LIMITS.repos;
  if (sameLogin(workspace, login)) {
    return gh.paginate("/user/repos", { query: { affiliation: "owner", sort: "pushed" }, perPage, maxItems });
  }
  try {
    return await gh.paginate(ghPath`/orgs/${workspace}/repos`, { query: { sort: "pushed" }, perPage, maxItems });
  } catch (error) {
    if (!isGithubError(error) || !error.notFound) throw error;
    return gh.paginate(ghPath`/users/${workspace}/repos`, { query: { sort: "pushed" }, perPage, maxItems });
  }
}

/** What a list says when GitHub left out organizations that enforce SAML single sign-on. */
export const SSO_PARTIAL =
  "Some of this list is left out: it belongs to organizations that use SAML single sign-on, and this token is not " +
  "authorized for them. Authorize the token for each on GitHub, then reload.";

function listOf<T>(page: PageResult<unknown>, fn: (raw: unknown) => T | null, withTotal = false) {
  const items = mapped(page.items, fn);
  return {
    items,
    truncated: page.truncated,
    ...(withTotal && page.totalCount !== null ? { total_count: page.totalCount } : {}),
    ...(page.ssoPartial ? { warnings: [SSO_PARTIAL] } : {}),
  };
}

/** An item of GitHub's issues list that is an issue, not a pull request (the list returns both). */
const isIssue = (raw: unknown): boolean => isRaw(raw) && !("pull_request" in raw);

export function repoRoutes(_ctx: CoreContext) {
  return router()
    .openapi(reposRoute, async (c) => {
      const me = await requireIdentity(c);
      const { workspace } = c.req.valid("query");
      const page = await workspaceRepos(c.var.acting.github, workspace, me.login);
      return c.json(listOf(page, repoOf), 200);
    })
    .openapi(repoRoute, async (c) => {
      await requireIdentity(c);
      const { owner, repo } = c.req.valid("param");
      const res = await c.var.acting.github.rest("GET", ghPath`/repos/${owner}/${repo}`);
      const doc = repoDetailOf(res.data);
      if (!doc) throw new CoreError("github_error", `GitHub's answer for ${owner}/${repo} was not a repository`);
      return c.json(doc, 200);
    })
    .openapi(issuesRoute, async (c) => {
      await requireIdentity(c);
      const { owner, repo } = c.req.valid("param");
      const { state } = c.req.valid("query");
      // Pull requests do not count toward the page: a burst of them must not leave the tab without its issues.
      const page = await c.var.acting.github.paginate(ghPath`/repos/${owner}/${repo}/issues`, {
        query: { state: state ?? "open", sort: "updated", direction: "desc" },
        ...LIST_LIMITS.issues,
        keep: isIssue,
      });
      return c.json(listOf(page, issueOf), 200);
    })
    .openapi(pullsRoute, async (c) => {
      await requireIdentity(c);
      const { owner, repo } = c.req.valid("param");
      const { state } = c.req.valid("query");
      const page = await c.var.acting.github.paginate(ghPath`/repos/${owner}/${repo}/pulls`, {
        query: { state: state ?? "open", sort: "updated", direction: "desc" },
        ...LIST_LIMITS.pulls,
      });
      return c.json(listOf(page, pullOf), 200);
    })
    .openapi(runsRoute, async (c) => {
      await requireIdentity(c);
      const { owner, repo } = c.req.valid("param");
      const { branch, status } = c.req.valid("query");
      const page = await c.var.acting.github.paginate(ghPath`/repos/${owner}/${repo}/actions/runs`, {
        query: { branch, status },
        itemsKey: "workflow_runs",
        ...LIST_LIMITS.runs,
      });
      // GitHub's own clock, for its 30-day re-run window (a page offers "Re-run failed" only within it).
      const at = page.date ? Date.parse(page.date) : Number.NaN;
      const asOf = Number.isNaN(at) ? {} : { as_of: new Date(at).toISOString().replace(/\.\d{3}Z$/, "Z") };
      return c.json({ ...listOf(page, runOf, true), ...asOf }, 200);
    })
    .openapi(jobsRoute, async (c) => {
      await requireIdentity(c);
      const { owner, repo, run_id } = c.req.valid("param");
      const page = await c.var.acting.github.paginate(ghPath`/repos/${owner}/${repo}/actions/runs/${run_id}/jobs`, {
        query: { filter: "latest" },
        itemsKey: "jobs",
        ...LIST_LIMITS.jobs,
      });
      return c.json(listOf(page, jobOf, true), 200);
    })
    .openapi(workflowsRoute, async (c) => {
      await requireIdentity(c);
      const { owner, repo } = c.req.valid("param");
      const page = await c.var.acting.github.paginate(ghPath`/repos/${owner}/${repo}/actions/workflows`, {
        itemsKey: "workflows",
        ...LIST_LIMITS.workflows,
      });
      return c.json(listOf(page, workflowOf, true), 200);
    });
}
