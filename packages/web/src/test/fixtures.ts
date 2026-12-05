// The documents a fake core answers in page tests: a fictional `acme` organization, shaped by the engine's schemas.
import type { AuditList, PrQueue, PrRow, Repo, RepoDetail, RunList, WorkspaceList } from "../api/types";

export const WORKSPACES: WorkspaceList = {
  items: [
    {
      id: "octo",
      login: "octo",
      kind: "user",
      name: "Octo Cat",
      avatar_url: null,
      html_url: "https://github.com/octo",
      role: null,
    },
    {
      id: "acme",
      login: "acme",
      kind: "org",
      name: "Acme",
      avatar_url: null,
      html_url: "https://github.com/acme",
      role: "member",
    },
  ],
  truncated: false,
};

export function repo(name: string, more: Partial<Repo> = {}): Repo {
  return {
    full_name: `acme/${name}`,
    owner: "acme",
    name,
    private: false,
    archived: false,
    fork: false,
    description: `The ${name} repository`,
    language: "TypeScript",
    default_branch: "main",
    html_url: `https://github.com/acme/${name}`,
    pushed_at: "2026-12-01T12:00:00Z",
    open_issues: 3,
    stars: 7,
    permissions: { admin: false, maintain: false, push: true, triage: true, pull: true },
    permission: "push",
    ...more,
  };
}

export function repoDetail(name: string, more: Partial<RepoDetail> = {}): RepoDetail {
  return {
    ...repo(name),
    homepage: null,
    visibility: "public",
    topics: [],
    forks: 1,
    has_issues: true,
    merge: { merge_commit: true, squash: true, rebase: false },
    ...more,
  };
}

export const RUNS: RunList = {
  items: [
    {
      id: 42,
      name: "CI",
      display_title: "fix: the thing",
      path: ".github/workflows/ci.yml",
      workflow_id: 7,
      run_number: 12,
      run_attempt: 1,
      event: "push",
      status: "completed",
      conclusion: "failure",
      branch: "main",
      head_sha: "abc123",
      actor: "octo",
      created_at: "2026-12-02T09:00:00Z",
      updated_at: "2026-12-02T09:05:00Z",
      html_url: "https://github.com/acme/web/actions/runs/42",
    },
    {
      id: 43,
      name: "Deploy",
      display_title: "deploy main",
      path: ".github/workflows/deploy.yml",
      workflow_id: 8,
      run_number: 5,
      run_attempt: 1,
      event: "workflow_dispatch",
      status: "in_progress",
      conclusion: null,
      branch: "main",
      head_sha: "abc123",
      actor: "octo",
      created_at: "2026-12-02T09:10:00Z",
      updated_at: "2026-12-02T09:11:00Z",
      html_url: "https://github.com/acme/web/actions/runs/43",
    },
  ],
  truncated: false,
};

const ROW: PrRow = {
  key: "acme/web#12",
  repo: "acme/web",
  number: 12,
  title: "feat: a better thing",
  url: "https://github.com/acme/web/pull/12",
  author: "octo",
  bot: false,
  draft: false,
  private: false,
  labels: [],
  age_days: 2,
  idle_days: 1,
  checks: {
    state: "green",
    rollup: "SUCCESS",
    total: 2,
    superseded: 0,
    failing: [],
    cancelled: [],
    pending: [],
    action_required: [],
    green: 2,
    skipped: 0,
    false_red: false,
  },
  check_runs: [],
  kinds: [],
  gate: { gated: true, reason: "it changes .github/workflows/ci.yml" },
  auto_merge: { ok: false, why: "gated" },
  next: { who: "maintainer", action: "review and merge it", why: "gated: it changes a workflow", act: "merge" },
  read: true,
  label: { state: "not-needed" },
  comment: { state: "none" },
  flags: [],
  readiness: {
    verdict: "ready",
    left: 0,
    merge: "maintainer",
    items: [
      { key: "ci", state: "done", text: "2 checks pass" },
      { key: "gate", state: "held", text: "held for the maintainer", who: "maintainer" },
    ],
  },
  group: "decide",
  applies: ["comment"],
};

const zero = <K extends string>(keys: readonly K[]) => Object.fromEntries(keys.map((k) => [k, 0])) as Record<K, number>;

export const PRQ: PrQueue = {
  schema: "githubai.prs/v1",
  generated_at: "2026-12-02T10:00:00Z",
  rows: [ROW],
  batches: [],
  groups: [
    {
      id: "decide",
      title: "Ready for the maintainer's merge",
      who: "maintainer",
      act: "merge",
      hint: "Nothing is left but the maintainer's review and merge, on GitHub.",
      count: 1,
      keys: [ROW.key],
      parts: [],
      standing: false,
    },
  ],
  hygiene: [],
  counts: {
    total: 1,
    who: { ...zero(["maintainer", "agent", "ci", "author"] as const), maintainer: 1 },
    kinds: zero(["security", "dependabot", "release", "batch", "harness", "ratification", "draft"] as const),
    gated: 1,
    ungated: 0,
    checks: {
      ...zero(["failing", "action_required", "cancelled", "pending", "green", "skipped", "none"] as const),
      green: 1,
    },
    false_red: 0,
    auto_mergeable: 0,
    unread: 0,
    triaged: 0,
    flags: zero(["unlabelled", "stale-comment", "no-comment", "open-tasks", "tasks-contradict"] as const),
    tasks: { with: 0, done: 0, total: 0 },
    repos_without_gate_label: 0,
    readiness: { ...zero(["ready", "waiting", "not-ready"] as const), ready: 1 },
    decisions: { open: 0, total: 0 },
    groups: { decide: 1 },
  },
  standing: { enabled: false, actions: [], per_hour: 200, why: "off by default" },
  actions: [
    {
      id: "comment",
      title: "Refresh the next-action comment",
      writes: "one comment per pull request",
      governed: "the workspace policy",
      enabled: true,
      why: "on",
      spend: false,
      reversible: true,
      standing: false,
    },
  ],
  workspace: "acme",
  status: "ok",
  complete: true,
  detail: { wanted: 1, read: 1, stale: 0, ttl_s: 300 },
  elapsed_s: 0.4,
  budget_s: 60,
  warnings: [],
  errors: [],
  hint: null,
};

export const AUDIT: AuditList = { items: [], truncated: false };
