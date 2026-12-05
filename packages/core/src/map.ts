/**
 * GitHub's REST answers as the API's documents: a repository with its live permissions and badge, an issue, a pull
 * request, a run, a job with its steps and a workflow. A missing field becomes null (or the documented default), an
 * item without its id is dropped, so a GitHub answer that changes shape never fails the page.
 *
 * Ported from hub tools/console/github_link.py `list_repos` :450 (with GitHub's own `permissions` in place of the
 * fleet registry's `writable`), `_slim_issue` :472 and `repo_detail` :481.
 */
import type {
  Issue,
  PermissionLevel,
  Permissions,
  Pull,
  Repo,
  RepoDetail,
  Run,
  RunJob,
  RunStep,
  Workflow,
} from "@bamr87/githubai-engine";
import { NWO_RX } from "@bamr87/githubai-engine";

type Raw = Record<string, unknown>;

export function isRaw(v: unknown): v is Raw {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function rec(v: unknown): Raw {
  return isRaw(v) ? v : {};
}

function text(v: unknown): string | null {
  return typeof v === "string" ? v : null;
}

function bool(v: unknown): boolean {
  return v === true;
}

function count(v: unknown): number {
  return typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : 0;
}

function positive(v: unknown): number | null {
  return typeof v === "number" && Number.isInteger(v) && v > 0 ? v : null;
}

function names(v: unknown, key: "name" | "login"): string[] {
  if (!Array.isArray(v)) return [];
  return v.map((x) => (typeof x === "string" ? x : text(rec(x)[key]))).filter((x): x is string => !!x);
}

/** GitHub's permission booleans, only the five the badge reads. */
export function permissionsOf(v: unknown): Permissions {
  const p = rec(v);
  const out: Permissions = {};
  for (const k of ["admin", "maintain", "push", "triage", "pull"] as const) {
    if (typeof p[k] === "boolean") out[k] = p[k] as boolean;
  }
  return out;
}

/**
 * The highest permission, for the badge (FR4). A listed repository with no `permissions` (an anonymous read) is
 * readable, so `read`; permissions that grant nothing are `none`.
 */
export function permissionLevel(perms: Permissions, present = true): PermissionLevel {
  if (perms.admin) return "admin";
  if (perms.maintain) return "maintain";
  if (perms.push) return "push";
  if (perms.triage) return "triage";
  if (perms.pull || !present) return "read";
  return "none";
}

/** A repository in a list; null when GitHub's item has no usable full name. */
export function repoOf(raw: unknown): Repo | null {
  const r = rec(raw);
  const full = text(r.full_name);
  if (!full || !NWO_RX.test(full)) return null;
  const [owner = "", name = ""] = full.split("/");
  const permissions = permissionsOf(r.permissions);
  return {
    full_name: full,
    owner: text(rec(r.owner).login) ?? owner,
    name: text(r.name) ?? name,
    private: bool(r.private),
    archived: bool(r.archived),
    fork: bool(r.fork),
    description: text(r.description),
    language: text(r.language),
    default_branch: text(r.default_branch) ?? "main",
    html_url: text(r.html_url) ?? "",
    pushed_at: text(r.pushed_at),
    open_issues: count(r.open_issues_count ?? r.open_issues),
    stars: count(r.stargazers_count),
    permissions,
    permission: permissionLevel(permissions, isRaw(r.permissions)),
  };
}

function nullableBool(v: unknown): boolean | null {
  return typeof v === "boolean" ? v : null;
}

/** `GET /repos/{owner}/{repo}` as the detail document; the merge settings are null where GitHub withholds them. */
export function repoDetailOf(raw: unknown): RepoDetail | null {
  const base = repoOf(raw);
  if (!base) return null;
  const r = rec(raw);
  return {
    ...base,
    homepage: text(r.homepage) || null,
    visibility: text(r.visibility) ?? (base.private ? "private" : "public"),
    topics: names(r.topics, "name"),
    forks: count(r.forks_count ?? r.forks),
    has_issues: r.has_issues !== false,
    merge: {
      merge_commit: nullableBool(r.allow_merge_commit),
      squash: nullableBool(r.allow_squash_merge),
      rebase: nullableBool(r.allow_rebase_merge),
    },
  };
}

/** An issue (hub `_slim_issue`); null for a pull request, which the issues list also returns. */
export function issueOf(raw: unknown): Issue | null {
  const i = rec(raw);
  const number = positive(i.number);
  if (number === null || "pull_request" in i) return null;
  return {
    number,
    title: text(i.title) ?? "",
    state: text(i.state) ?? "open",
    state_reason: text(i.state_reason),
    user: text(rec(i.user).login),
    labels: names(i.labels, "name"),
    assignees: names(i.assignees, "login"),
    comments: count(i.comments),
    created_at: text(i.created_at) ?? "",
    updated_at: text(i.updated_at) ?? text(i.created_at) ?? "",
    html_url: text(i.html_url) ?? "",
  };
}

/** A pull request in a repository's list. */
export function pullOf(raw: unknown): Pull | null {
  const p = rec(raw);
  const number = positive(p.number);
  if (number === null) return null;
  const head = rec(p.head);
  return {
    number,
    title: text(p.title) ?? "",
    state: text(p.state) ?? "open",
    user: text(rec(p.user).login),
    draft: bool(p.draft),
    head: text(head.ref) ?? "",
    head_sha: text(head.sha) ?? "",
    base: text(rec(p.base).ref) ?? "",
    labels: names(p.labels, "name"),
    created_at: text(p.created_at) ?? "",
    updated_at: text(p.updated_at) ?? text(p.created_at) ?? "",
    html_url: text(p.html_url) ?? "",
  };
}

/** A workflow run. */
export function runOf(raw: unknown): Run | null {
  const x = rec(raw);
  const id = positive(x.id);
  const workflowId = positive(x.workflow_id);
  if (id === null || workflowId === null) return null;
  return {
    id,
    name: text(x.name),
    display_title: text(x.display_title),
    path: text(x.path),
    workflow_id: workflowId,
    run_number: count(x.run_number),
    run_attempt: positive(x.run_attempt) ?? 1,
    event: text(x.event) ?? "",
    status: text(x.status),
    conclusion: text(x.conclusion),
    branch: text(x.head_branch),
    head_sha: text(x.head_sha) ?? "",
    actor: text(rec(x.actor).login) ?? text(rec(x.triggering_actor).login),
    created_at: text(x.created_at) ?? "",
    updated_at: text(x.updated_at) ?? text(x.created_at) ?? "",
    html_url: text(x.html_url) ?? "",
  };
}

function stepOf(raw: unknown): RunStep | null {
  const s = rec(raw);
  const name = text(s.name);
  if (name === null) return null;
  return {
    number: count(s.number),
    name,
    status: text(s.status) ?? "",
    conclusion: text(s.conclusion),
    started_at: text(s.started_at),
    completed_at: text(s.completed_at),
  };
}

/** One job of a run, with its steps. */
export function jobOf(raw: unknown): RunJob | null {
  const j = rec(raw);
  const id = positive(j.id);
  const runId = positive(j.run_id);
  if (id === null || runId === null) return null;
  return {
    id,
    run_id: runId,
    run_attempt: positive(j.run_attempt) ?? 1,
    name: text(j.name) ?? "",
    status: text(j.status) ?? "",
    conclusion: text(j.conclusion),
    started_at: text(j.started_at),
    completed_at: text(j.completed_at),
    html_url: text(j.html_url),
    steps: (Array.isArray(j.steps) ? j.steps : []).map(stepOf).filter((s): s is RunStep => s !== null),
  };
}

/** A workflow file. */
export function workflowOf(raw: unknown): Workflow | null {
  const w = rec(raw);
  const id = positive(w.id);
  if (id === null) return null;
  return {
    id,
    name: text(w.name) ?? "",
    path: text(w.path) ?? "",
    state: text(w.state) ?? "",
    html_url: text(w.html_url) ?? "",
  };
}

/** `items` mapped by `fn`, dropping what it refuses. */
export function mapped<T>(items: readonly unknown[], fn: (raw: unknown) => T | null): T[] {
  return items.map(fn).filter((x): x is T => x !== null);
}
