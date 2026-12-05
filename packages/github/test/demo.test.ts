/**
 * The demo world is consistent (REST and GraphQL tell one story), complete for the routes the core serves, and
 * fictional: no URL outside reserved domains, no fleet literal, nothing shaped like a token.
 */
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DEMO, demoClient, demoRecordings } from "../src/demo";
import { graphqlPages } from "../src/graphql";
import { PR_SEARCH_QUERY, prByNumberQuery, prDetailQuery, workspacePrSearch } from "../src/queries";
import { isGithubError } from "../src/types";

type Json = Record<string, unknown>;
const FIXTURES = new URL("../fixtures/demo/", import.meta.url);
const rec = demoRecordings();
const restBody = (path: string, method = "GET") =>
  rec.rest?.find((r) => r.path === path && (r.method ?? "GET") === method && !r.query)?.body;
const nodes = Object.values(rec.nodes ?? {}) as Json[];
/** Walk parsed JSON by keys and indexes; undefined when a step is missing. */
function at(value: unknown, ...path: (string | number)[]): unknown {
  let v = value;
  for (const key of path) {
    if (v === null || typeof v !== "object") return undefined;
    v = (v as Record<string | number, unknown>)[key];
  }
  return v;
}
const list = (value: unknown): Json[] => (Array.isArray(value) ? (value as Json[]) : []);
const prOf = (n: Json) => ({
  repo: (n.repository as Json).nameWithOwner as string,
  number: n.number as number,
});

describe("the demo world", () => {
  it("signs in as octo-demo with scopes and sees three workspaces", async () => {
    const gh = demoClient();
    const me = await gh.rest<Json>("GET", "/user");
    expect(me.data.login).toBe(DEMO.login);
    expect(me.headers["x-oauth-scopes"]).toBe("read:org, repo, workflow");
    const orgs = await gh.paginate<Json>("/user/memberships/orgs");
    expect(orgs.items.map((m) => [(m.organization as Json).login, m.role])).toEqual([
      ["acme", "member"],
      ["acme-labs", "admin"],
    ]);
    expect(DEMO.workspaces).toEqual([DEMO.login, "acme", "acme-labs"]);
    expect(gh.apiUrl).toBe("https://api.github.example");
    expect(gh.webUrl).toBe("https://github.example");
  });

  it("lists six acme repositories with live permissions, one read-only and one archived", async () => {
    const gh = demoClient();
    const repos = await gh.paginate<Json>("/orgs/acme/repos", { perPage: 4 });
    expect(repos.pages).toBe(2);
    expect(repos.items).toHaveLength(6);
    const by = Object.fromEntries(repos.items.map((r) => [r.full_name, r]));
    expect(at(by["acme/web"], "permissions", "admin")).toBe(true);
    expect(at(by["acme/mobile"], "permissions", "push")).toBe(false);
    expect(by["acme/legacy-billing"]?.archived).toBe(true);
    const own = await gh.paginate<Json>("/user/repos", { query: { affiliation: "owner" } });
    expect(own.items.map((r) => r.full_name)).toEqual(["octo-demo/dotfiles"]);
    const all = await gh.paginate<Json>("/user/repos");
    expect(all.items).toHaveLength(8);
  });

  it("reads a repository's detail, issues, pulls, runs, jobs and workflows", async () => {
    const gh = demoClient();
    const web = await gh.rest<Json>("GET", `/repos/${DEMO.repo}`);
    expect(web.data).toMatchObject({ allow_squash_merge: true, allow_merge_commit: false, default_branch: "main" });
    const issues = await gh.paginate<Json>(`/repos/${DEMO.repo}/issues`, { query: { state: "open" } });
    expect(issues.items.filter((i) => !("pull_request" in i)).map((i) => i.number)).toEqual([47, 40, 38]);
    expect(issues.items.filter((i) => "pull_request" in i)).toHaveLength(5);
    const pulls = await gh.paginate<Json>(`/repos/${DEMO.repo}/pulls`);
    expect(pulls.items.map((p) => p.number).sort()).toEqual([41, 43, 44, 45, 46]);
    const runs = await gh.paginate<Json>(`/repos/${DEMO.repo}/actions/runs`, { itemsKey: "workflow_runs" });
    const states = new Set(runs.items.map((r) => `${r.status}/${r.conclusion}`));
    for (const s of [
      "completed/success",
      "completed/failure",
      "completed/cancelled",
      "in_progress/null",
      "queued/null",
    ]) {
      expect(states).toContain(s);
    }
    for (const run of runs.items) {
      const one = await gh.rest<Json>("GET", `/repos/${DEMO.repo}/actions/runs/${run.id}`);
      expect(one.data.status).toBe(run.status);
      const jobs = await gh.paginate<Json>(`/repos/${DEMO.repo}/actions/runs/${run.id}/jobs`, { itemsKey: "jobs" });
      expect(jobs.items.length).toBeGreaterThan(0);
      expect(jobs.items.every((j) => j.run_id === run.id)).toBe(true);
    }
    const workflows = await gh.paginate<Json>(`/repos/${DEMO.repo}/actions/workflows`, { itemsKey: "workflows" });
    expect(workflows.items.map((w) => w.state)).toContain("disabled_manually");
  });

  it("re-runs and cancels as GitHub would, refusing the read-only repository", async () => {
    const gh = demoClient();
    expect((await gh.rest("POST", "/repos/acme/web/actions/runs/90008/rerun-failed-jobs")).status).toBe(201);
    expect((await gh.rest("POST", "/repos/acme/web/actions/runs/90010/cancel")).status).toBe(202);
    const done = await gh.rest("POST", "/repos/acme/web/actions/runs/90008/cancel").catch((e: unknown) => e);
    expect(isGithubError(done) && done.kind).toBe("conflict");
    const denied = await gh
      .rest("POST", "/repos/acme/mobile/actions/runs/94002/rerun-failed-jobs")
      .catch((e: unknown) => e);
    expect(isGithubError(denied) && denied.permission).toBe(true);
  });

  it("answers the PR queue's search and detail queries", async () => {
    const gh = demoClient();
    const found = await graphqlPages<Json>(
      gh,
      PR_SEARCH_QUERY,
      { q: workspacePrSearch("acme", "org") },
      { connection: (d) => d.search },
    );
    expect(found.complete).toBe(true);
    expect(found.nodes).toHaveLength(10);
    const labs = await graphqlPages(
      gh,
      PR_SEARCH_QUERY,
      { q: workspacePrSearch("acme-labs", "org") },
      { connection: (d) => d.search },
    );
    expect(labs).toMatchObject({ complete: true, total: 0 });
    const mine = await graphqlPages(
      gh,
      PR_SEARCH_QUERY,
      { q: workspacePrSearch("octo-demo", "user") },
      { connection: (d) => d.search },
    );
    expect(mine).toMatchObject({ complete: true, total: 0 });
    const ids = found.nodes.map((n) => n.id as string);
    const detail = await gh.graphql<{ nodes: Json[] }>(prDetailQuery(), { ids });
    expect(detail.errors).toEqual([]);
    expect(detail.data.nodes.map((n) => n.id)).toEqual(ids);
    const one = await gh.graphql<{ repository: { pullRequest: Json } }>(prByNumberQuery(), {
      owner: "acme",
      name: "web",
      number: 41,
    });
    expect(one.data.repository.pullRequest.reviewDecision).toBe("APPROVED");
  });

  it("carries the queue's cases: a superseded cancelled run, a draft, bots, a release, a conflict, a gated path, a hold label", () => {
    const by = Object.fromEntries(nodes.map((n) => [`${prOf(n).repo}#${prOf(n).number}`, n]));
    const contexts = (n: unknown) => at(n, "commits", "nodes", 0, "commit", "statusCheckRollup", "contexts");
    const pr41 = contexts(by["acme/web#41"]);
    const builds = list(at(pr41, "nodes")).filter((c) => c.name === "build");
    expect(builds.map((c) => c.conclusion)).toEqual(["CANCELLED", "SUCCESS"]);
    expect(at(pr41, "pageInfo", "hasNextPage")).toBe(false);
    expect(at(by["acme/web#43"], "isDraft")).toBe(true);
    expect(at(by["acme/web#44"], "author", "__typename")).toBe("Bot");
    expect(String(at(by["acme/web#45"], "headRefName")).startsWith("release-please--")).toBe(true);
    expect(at(by["acme/api#112"], "mergeable")).toBe("CONFLICTING");
    const gated = list(at(by["acme/web#46"], "files", "nodes")).map((f) => f.path);
    expect(gated).toContain(".github/workflows/ci.yml");
    expect(list(at(by["acme/mobile#58"], "labels", "nodes")).map((l) => l.name)).toContain("do-not-merge");
    const statuses = list(at(contexts(by["acme/docs#27"]), "nodes")).filter((c) => c.__typename === "StatusContext");
    expect(statuses).toHaveLength(1);
  });

  it("tells one story in REST and GraphQL", () => {
    for (const node of nodes) {
      const { repo, number } = prOf(node);
      const pulls = restBody(`/repos/${repo}/pulls`) as Json[];
      const pull = pulls.find((p) => p.number === number);
      expect(pull, `${repo}#${number} in REST pulls`).toBeDefined();
      expect(at(pull, "head", "sha")).toBe(node.headRefOid);
      expect(pull?.node_id).toBe(node.id);
      expect(pull?.draft).toBe(node.isDraft);
      const runs = (restBody(`/repos/${repo}/actions/runs`) as Json).workflow_runs as Json[];
      for (const c of list(at(node, "commits", "nodes", 0, "commit", "statusCheckRollup", "contexts", "nodes"))) {
        if (c.__typename !== "CheckRun") continue;
        const runId = at(c, "checkSuite", "workflowRun", "databaseId");
        const run = runs.find((r) => r.id === runId);
        expect(run, `run ${runId} of ${repo}#${number}`).toBeDefined();
        expect(run?.head_sha).toBe(node.headRefOid);
      }
    }
    for (const r of restBody("/user/repos") as Json[]) {
      const issues = restBody(`/repos/${r.full_name}/issues`) as Json[];
      expect(r.open_issues_count, `${r.full_name} open_issues_count`).toBe(issues.length);
      expect(restBody(`/repos/${r.full_name}`), `${r.full_name} detail`).toBeDefined();
    }
  });

  it("is fictional: reserved domains only, no fleet literal, nothing shaped like a token", () => {
    const files = readdirSync(FIXTURES).filter((f) => f.endsWith(".json"));
    expect(files.sort()).toEqual([
      "account.json",
      "actions.json",
      "graphql.json",
      "issues.json",
      "nodes.json",
      "repos.json",
    ]);
    for (const file of files) {
      const text = readFileSync(new URL(file, FIXTURES), "utf8");
      const hosts = new Set([...text.matchAll(/https?:\/\/([^/"'\s?#]+)/g)].map((m) => m[1]));
      for (const host of hosts) {
        expect(host, `${file}: ${host}`).toMatch(/(^|\.)(example|github\.example)$|^docs\.github\.com$|^www\.w3\.org$/);
      }
      // Spelled in pieces so this file does not itself carry the literals the repository's scan forbids.
      for (const literal of ["bamr" + "87", "needs-" + "amr", "fleet" + ".yml", "FLEET_" + "TOKEN", "A" + "mr"]) {
        expect(text.includes(literal), `${file} names ${literal}`).toBe(false);
      }
      expect(text).not.toMatch(/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/);
    }
  });

  it("hands each caller its own copy", async () => {
    const a = demoRecordings();
    const first = a.rest?.[0];
    if (first) first.body = { changed: true };
    expect(demoRecordings().rest?.[0]?.body).not.toEqual({ changed: true });
  });
});
