/**
 * A contract test per route (NFR13) against the demo world: each answer parses with its engine schema, says what the
 * fixtures say, and reads GitHub the way packages/github/fixtures/demo/README.md documents.
 */
import {
  ErrorBodySchema,
  HealthSchema,
  IssueListSchema,
  PrQueueSchema,
  PullListSchema,
  RepoDetailSchema,
  RepoListSchema,
  RunJobListSchema,
  RunListSchema,
  SessionSchema,
  WorkflowListSchema,
  WorkspaceListSchema,
} from "@bamr87/githubai-engine";
import { hc } from "hono/client";
import { describe, expect, it } from "vitest";
import type { AppType } from "../src/index";
import { HOST, LAUNCH, makeHost, override, recorded, TOKEN } from "./helpers";

describe("GET /health", () => {
  it("answers the version with no key, and nothing else", async () => {
    const host = makeHost();
    const res = await host.get("/health", { key: null });
    expect(res.status).toBe(200);
    expect(HealthSchema.parse(res.body)).toEqual({ status: "ok", name: "githubai", version: "0.8.0-test" });
    expect(Object.keys(res.body).sort()).toEqual(["name", "status", "version"]);
  });

  it("is reachable through hc<AppType> with no socket", async () => {
    const host = makeHost();
    const client = hc<AppType>(`http://${HOST}`, {
      fetch: (input: RequestInfo | URL, init?: RequestInit) => host.app.fetch(new Request(input, init)),
      headers: { "x-githubai-key": LAUNCH },
    });
    const res = await client.health.$get();
    expect((await res.json()).version).toBe("0.8.0-test");
    const session = await client.api.v1.session.$get();
    expect(session.status).toBe(200);
  });
});

describe("GET /api/v1/session", () => {
  it("demo: connected as the fixture user, source demo, no token kind", async () => {
    const host = makeHost({ mode: "demo", dataDir: "/data" });
    const { status, body } = await host.get("/api/v1/session");
    expect(status).toBe(200);
    const s = SessionSchema.parse(body);
    expect(s).toMatchObject({
      connected: true,
      mode: "demo",
      login: "octo-demo",
      name: "Octo Demo",
      token: { source: "demo", kind: null, scopes: ["read:org", "repo", "workflow"] },
      github: { api_url: "https://api.github.example", web_url: "https://github.example" },
      data_dir: "/data",
      capabilities: { apply: true, connect: false, native_confirm: false },
      error: null,
    });
    expect(s.rate).toMatchObject({ resource: "core", limit: 5000 });
  });

  it("local: the host token's source and kind, never the token", async () => {
    const host = makeHost({ mode: "local", tokenSource: "gh" });
    const { body } = await host.get("/api/v1/session");
    expect(body.token).toEqual({ source: "gh", kind: "classic", scopes: ["read:org", "repo", "workflow"] });
    expect(JSON.stringify(body)).not.toContain(TOKEN);
  });

  it("local with no token: not connected, and says how to connect", async () => {
    const host = makeHost({ mode: "local", token: null });
    const { status, body } = await host.get("/api/v1/session");
    expect(status).toBe(200);
    expect(body).toMatchObject({ connected: false, login: null, capabilities: { apply: false, connect: false } });
    expect(body.error).toMatch(/GH_TOKEN/);
  });

  it("a token provider that fails is no token, not a 500", async () => {
    const host = makeHost({ mode: "local" });
    host.deps.tokenProvider = async () => {
      throw new Error("gh: command not found");
    };
    const { status, body } = await host.get("/api/v1/session");
    expect(status).toBe(200);
    expect(body).toMatchObject({ connected: false, token: { source: null, kind: null } });
    expect((await host.get("/api/v1/workspaces")).status).toBe(401);
    expect(host.logs.some((l) => l.message === "the token provider failed")).toBe(true);
  });

  it("local: a request's own bearer is ignored; the host's token acts", async () => {
    const host = makeHost({ mode: "local" });
    const other = "github_pat_test_SomeoneElse0123456789";
    const { body } = await host.get("/api/v1/session", { headers: { authorization: `Bearer ${other}` } });
    expect(body.token.kind).toBe("classic");
    expect(host.clients.has(other)).toBe(false);
  });

  it("byot: a bearer that is not a token is refused", async () => {
    const host = makeHost({ mode: "byot" });
    const { status, body } = await host.get("/api/v1/session", { headers: { authorization: "Bearer short" } });
    expect(status).toBe(401);
    expect(body.error.code).toBe("unauthorized");
  });

  it("byot with no bearer: the Connect page, no error", async () => {
    const host = makeHost({ mode: "byot" });
    const { body } = await host.get("/api/v1/session");
    expect(body).toMatchObject({ connected: false, error: null, capabilities: { connect: true } });
  });

  it("byot with a bearer: that token acts", async () => {
    const host = makeHost({ mode: "byot" });
    const bearer = "github_pat_test_ByotPerson0123456789";
    const { body } = await host.get("/api/v1/session", { headers: { authorization: `Bearer ${bearer}` } });
    expect(body).toMatchObject({
      connected: true,
      login: "octo-demo",
      token: { source: "request", kind: "fine-grained" },
    });
    expect(host.clients.has(bearer)).toBe(true);
  });

  it("vscode: native confirm, and the surface is always vscode", async () => {
    const host = makeHost({ mode: "vscode", tokenSource: "vscode" });
    const { body } = await host.get("/api/v1/session");
    expect(body.capabilities.native_confirm).toBe(true);
    expect(body.token.source).toBe("vscode");
  });

  it("a token GitHub refuses: not connected, with the core's own message", async () => {
    const host = makeHost({
      overrides: { rest: [{ path: "/user", status: 401, body: { message: `Bad credentials ${TOKEN}` } }] },
    });
    const { status, body } = await host.get("/api/v1/session");
    expect(status).toBe(200);
    expect(body.connected).toBe(false);
    expect(body.error).toMatch(/refused the token/);
    expect(JSON.stringify(body)).not.toContain(TOKEN);
  });
});

describe("GET /api/v1/workspaces", () => {
  it("the user's account and their organizations with roles", async () => {
    const host = makeHost();
    const { status, body } = await host.get("/api/v1/workspaces");
    expect(status).toBe(200);
    const list = WorkspaceListSchema.parse(body);
    expect(list.items.map((w) => [w.login, w.kind, w.role])).toEqual([
      ["octo-demo", "user", null],
      ["acme", "org", "member"],
      ["acme-labs", "org", "admin"],
    ]);
    expect(list.items[0]?.html_url).toBe("https://github.example/octo-demo");
    expect(list.truncated).toBe(false);
  });

  it("falls back to /user/orgs where memberships are refused", async () => {
    const host = makeHost({
      overrides: {
        rest: [{ path: "/user/memberships/orgs", status: 403, body: { message: "Resource not accessible" } }],
      },
    });
    const { body } = await host.get("/api/v1/workspaces");
    expect(body.items.map((w: { login: string; role: unknown }) => [w.login, w.role])).toEqual([
      ["octo-demo", null],
      ["acme", null],
      ["acme-labs", null],
    ]);
  });

  it("falls back to the user's own account, and says why, where GitHub refuses to list organizations at all", async () => {
    // A classic token with only `repo`: GitHub answers 403 to both organization lists (they need read:org or user).
    const refused = { status: 403, body: { message: "Resource not accessible by personal access token" } };
    const host = makeHost({
      overrides: {
        rest: [
          { path: "/user/memberships/orgs", ...refused },
          { path: "/user/orgs", ...refused },
        ],
      },
    });
    const { status, body } = await host.get("/api/v1/workspaces");
    expect(status).toBe(200);
    const list = WorkspaceListSchema.parse(body);
    expect(list.items.map((w) => [w.login, w.kind])).toEqual([["octo-demo", "user"]]);
    expect(list.truncated).toBe(false);
    expect(list.warnings).toEqual([expect.stringMatching(/Organizations are not listed.*read:org/)]);
    // Any other failure of the second list is still GitHub's refusal.
    const down = makeHost({
      overrides: {
        rest: [
          { path: "/user/memberships/orgs", ...refused },
          { path: "/user/orgs", status: 401, body: { message: "Bad credentials" } },
        ],
      },
    });
    expect((await down.get("/api/v1/workspaces")).status).toBe(401);
  });

  it("lists as partial what GitHub left out for SAML single sign-on", async () => {
    const host = makeHost();
    const memberships = recorded(host, "/user/memberships/orgs");
    override(host, {
      path: "/user/memberships/orgs",
      body: memberships,
      headers: { "x-github-sso": "partial-results; organizations=21955855" },
    });
    const { body } = await host.get("/api/v1/workspaces");
    const list = WorkspaceListSchema.parse(body);
    expect(list.items.length).toBe(3);
    expect(list.truncated).toBe(true);
    expect(list.warnings).toEqual([expect.stringMatching(/single sign-on/)]);
  });

  it("401 with no token", async () => {
    const host = makeHost({ token: null });
    const { status, body } = await host.get("/api/v1/workspaces");
    expect(status).toBe(401);
    expect(ErrorBodySchema.parse(body).error.code).toBe("unauthorized");
  });
});

describe("GET /api/v1/repos", () => {
  it("an organization's repositories with live permission badges", async () => {
    const host = makeHost();
    const { status, body } = await host.get("/api/v1/repos?workspace=acme");
    expect(status).toBe(200);
    const list = RepoListSchema.parse(body);
    const badge = Object.fromEntries(list.items.map((r) => [r.full_name, r.permission]));
    expect(badge).toEqual({
      "acme/api": "maintain",
      "acme/docs": "push",
      "acme/infra": "admin",
      "acme/legacy-billing": "read",
      "acme/mobile": "read",
      "acme/web": "admin",
    });
    expect(list.items.find((r) => r.full_name === "acme/legacy-billing")?.archived).toBe(true);
    expect(host.client(TOKEN).calls.some((c) => c.path === "/orgs/acme/repos")).toBe(true);
  });

  it("the signed-in user's own repositories through /user/repos?affiliation=owner", async () => {
    const host = makeHost();
    const { body } = await host.get("/api/v1/repos?workspace=octo-demo");
    expect(body.items.map((r: { full_name: string }) => r.full_name)).toEqual(["octo-demo/dotfiles"]);
    const call = host.client(TOKEN).calls.find((c) => c.path === "/user/repos");
    expect(call?.query.affiliation).toBe("owner");
  });

  it("an owner that is not an organization is read as a user", async () => {
    const host = makeHost();
    override(host, { path: "/orgs/someone/repos", status: 404, body: { message: "Not Found" } });
    override(host, { path: "/users/someone/repos", body: [] });
    const { status, body } = await host.get("/api/v1/repos?workspace=someone");
    expect(status).toBe(200);
    expect(body).toEqual({ items: [], truncated: false });
  });

  it("an Enterprise Managed User's workspace (an underscore shortcode) is read, with its repositories", async () => {
    const host = makeHost();
    const emu = { full_name: "mona-cat_octo/app", name: "app", owner: { login: "mona-cat_octo" }, private: true };
    override(host, { path: "/orgs/mona-cat_octo/repos", status: 404, body: { message: "Not Found" } });
    override(host, { path: "/users/mona-cat_octo/repos", body: [emu] });
    override(host, { path: "/repos/mona-cat_octo/app", body: { ...emu, visibility: "private" } });
    const list = await host.get("/api/v1/repos?workspace=mona-cat_octo");
    expect(list.status).toBe(200);
    expect(RepoListSchema.parse(list.body).items.map((r) => r.full_name)).toEqual(["mona-cat_octo/app"]);
    const one = await host.get("/api/v1/repos/mona-cat_octo/app");
    expect([one.status, one.body.full_name]).toEqual([200, "mona-cat_octo/app"]);
    const prs = await host.get("/api/v1/prs?workspace=octo_admin");
    expect(prs.status).not.toBe(400);
    const search = host.client(TOKEN).calls.find((c) => c.operation === "PrSearch");
    expect(search?.variables?.q).toContain(":octo_admin ");
    for (const bad of ["octo_", "a_b_c", "octo_ad-min"]) {
      expect((await host.get(`/api/v1/repos?workspace=${bad}`)).status, bad).toBe(400);
    }
  });

  it("an organization that needs SAML single sign-on is refused as such, with GitHub's link, never read as a user", async () => {
    const link = "https://github.example/orgs/octo-sso/sso?authorization_request=AB12";
    for (const status of [403, 404]) {
      const host = makeHost();
      override(host, {
        path: "/orgs/octo-sso/repos",
        status,
        body: { message: "Resource protected by organization SAML enforcement." },
        headers: { "x-github-sso": `required; url=${link}` },
      });
      const res = await host.get("/api/v1/repos?workspace=octo-sso");
      expect(res.status, String(status)).toBe(403);
      const e = ErrorBodySchema.parse(res.body).error;
      expect([e.code, e.sso]).toEqual(["sso_required", { url: link, organization: "octo-sso" }]);
      expect(e.message).toMatch(/authorized for octo-sso's SAML single sign-on/);
      expect(e.message).not.toContain("SAML enforcement");
      expect(host.client(TOKEN).calls.some((c) => c.path === "/users/octo-sso/repos")).toBe(false);
    }
  });

  it("400 for a workspace that is not a login", async () => {
    const host = makeHost();
    for (const q of ["", "?workspace=", "?workspace=../etc", "?workspace=a%2Fb"]) {
      const { status, body } = await host.get(`/api/v1/repos${q}`);
      expect(status, q).toBe(400);
      expect(ErrorBodySchema.parse(body).error.code).toBe("bad_request");
    }
  });
});

describe("GET /api/v1/repos/{owner}/{repo}", () => {
  it("the summary with merge settings where GitHub sends them", async () => {
    const host = makeHost();
    const { status, body } = await host.get("/api/v1/repos/acme/web");
    expect(status).toBe(200);
    const r = RepoDetailSchema.parse(body);
    expect(r).toMatchObject({
      full_name: "acme/web",
      permission: "admin",
      visibility: "public",
      topics: ["react", "storefront", "vite"],
      homepage: "https://shop.acme.example",
      merge: { merge_commit: false, squash: true, rebase: false },
    });
  });

  it("merge settings are null where GitHub withholds them (no push)", async () => {
    const host = makeHost();
    const { body } = await host.get("/api/v1/repos/acme/mobile");
    expect(body.permission).toBe("read");
    expect(body.merge).toEqual({ merge_commit: null, squash: null, rebase: null });
  });

  it("404 for a repository GitHub does not show", async () => {
    const host = makeHost();
    const { status, body } = await host.get("/api/v1/repos/acme/nothing-here");
    expect(status).toBe(404);
    expect(body.error).toMatchObject({ code: "not_found", github: { status: 404, kind: "not_found" } });
  });

  it("400 for a name that would walk the path", async () => {
    const host = makeHost();
    for (const p of ["/api/v1/repos/acme/..", "/api/v1/repos/acme/%2E%2E", "/api/v1/repos/-acme/web"]) {
      const { status } = await host.get(p);
      expect([400, 404], p).toContain(status);
    }
    expect(host.client(TOKEN).calls.some((c) => c.path.includes(".."))).toBe(false);
  });
});

describe("repository lists", () => {
  it("issues leave pull requests out", async () => {
    const host = makeHost();
    const { status, body } = await host.get("/api/v1/repos/acme/web/issues");
    expect(status).toBe(200);
    const list = IssueListSchema.parse(body);
    expect(list.items).toHaveLength(3);
    const raw = recorded(host, "/repos/acme/web/issues") as unknown as unknown[];
    expect(raw.length).toBeGreaterThan(3);
    const call = host.client(TOKEN).calls.find((c) => c.path === "/repos/acme/web/issues");
    expect(call?.query).toMatchObject({ state: "open", sort: "updated" });
  });

  it("issues: pull requests do not count toward the page, so a burst of them leaves the issues listed", async () => {
    const host = makeHost();
    const pr = (n: number) => ({ number: n, title: `bump ${n}`, state: "open", pull_request: { url: "u" } });
    const issue = (n: number) => ({ number: n, title: `issue ${n}`, state: "open", user: { login: "octocat" } });
    // GitHub's 250 most recently updated open items: 150 pull requests first, then 100 issues.
    const items = [
      ...Array.from({ length: 150 }, (_, i) => pr(1000 + i)),
      ...Array.from({ length: 100 }, (_, i) => issue(i + 1)),
    ];
    override(host, { path: "/repos/acme/web/issues", body: items });
    const { status, body } = await host.get("/api/v1/repos/acme/web/issues");
    expect(status).toBe(200);
    const list = IssueListSchema.parse(body);
    expect(list.items).toHaveLength(100);
    expect(list.items[0]?.number).toBe(1);
    expect(list.truncated).toBe(false);
    const calls = host.client(TOKEN).calls.filter((c) => c.path === "/repos/acme/web/issues");
    expect(calls.map((c) => c.query.page ?? "1")).toEqual(["1", "2", "3"]);
    // Within its page cap: past it, what was read is shown and the list says more exist.
    const flood = makeHost();
    override(flood, {
      path: "/repos/acme/web/issues",
      body: [...Array.from({ length: 600 }, (_, i) => pr(i + 1)), issue(1)],
    });
    const cut = IssueListSchema.parse((await flood.get("/api/v1/repos/acme/web/issues")).body);
    expect([cut.items.length, cut.truncated]).toEqual([0, true]);
    expect(flood.client(TOKEN).calls.filter((c) => c.path === "/repos/acme/web/issues")).toHaveLength(5);
  });

  it("pulls", async () => {
    const host = makeHost();
    const { body } = await host.get("/api/v1/repos/acme/web/pulls");
    const list = PullListSchema.parse(body);
    expect(list.items.map((p) => p.number).sort()).toEqual([41, 43, 44, 45, 46]);
    expect(list.items.every((p) => p.head_sha.length === 40)).toBe(true);
  });

  it("runs with their total count, and the branch filter passed through", async () => {
    const host = makeHost();
    const { body } = await host.get("/api/v1/repos/acme/web/runs?branch=main&status=completed");
    const list = RunListSchema.parse(body);
    expect(list.items).toHaveLength(11);
    expect(list.total_count).toBe(11);
    expect(list.items.find((r) => r.id === 90008)).toMatchObject({ conclusion: "failure", event: "pull_request" });
    const call = host.client(TOKEN).calls.find((c) => c.path === "/repos/acme/web/actions/runs");
    expect(call?.query).toMatchObject({ branch: "main", status: "completed" });
  });

  it("runs say GitHub's own clock when GitHub sent it, for its 30-day re-run window, and nothing when it did not", async () => {
    const host = makeHost();
    expect((await host.get("/api/v1/repos/acme/web/runs")).body.as_of).toBeUndefined();
    const list = recorded(host, "/repos/acme/web/actions/runs");
    override(host, {
      path: "/repos/acme/web/actions/runs",
      body: list,
      headers: { date: "Wed, 02 Dec 2026 10:00:00 GMT" },
    });
    const { body } = await host.get("/api/v1/repos/acme/web/runs");
    expect(RunListSchema.parse(body).as_of).toBe("2026-12-02T10:00:00Z");
  });

  it("400 for a run status GitHub does not know", async () => {
    const host = makeHost();
    expect((await host.get("/api/v1/repos/acme/web/runs?status=nope")).status).toBe(400);
  });

  it("a run's jobs with their steps", async () => {
    const host = makeHost();
    const { status, body } = await host.get("/api/v1/repos/acme/web/runs/90008/jobs");
    expect(status).toBe(200);
    const list = RunJobListSchema.parse(body);
    expect(list.items.map((j) => j.id)).toEqual([900081, 900082, 900083]);
    expect(list.items.every((j) => j.run_id === 90008 && j.steps.length > 0)).toBe(true);
  });

  it("400 for a run id that is not a number", async () => {
    const host = makeHost();
    expect((await host.get("/api/v1/repos/acme/web/runs/abc/jobs")).status).toBe(400);
  });

  it("workflows", async () => {
    const host = makeHost();
    const { body } = await host.get("/api/v1/repos/acme/web/workflows");
    const list = WorkflowListSchema.parse(body);
    expect(list.items).toHaveLength(4);
    expect(list.items.some((w) => w.state === "disabled_manually")).toBe(true);
  });
});

describe("GET /api/v1/prs", () => {
  it("every open pull request of the workspace, read and modelled", async () => {
    const host = makeHost();
    const { status, body } = await host.get("/api/v1/prs?workspace=acme");
    expect(status).toBe(200);
    const q = PrQueueSchema.parse(body);
    expect(q.schema).toBe("githubai.prs/v1");
    expect(q.workspace).toBe("acme");
    expect(q.status).toBe("ok");
    expect(q.complete).toBe(true);
    expect(q.rows).toHaveLength(10);
    expect(q.detail).toMatchObject({ wanted: 10, read: 10, stale: 0 });
    const row = (key: string) => q.rows.find((r) => r.key === key);
    // A red rollup only because a later run superseded a cancelled one is green.
    expect(row("acme/web#41")?.checks).toMatchObject({ state: "green", false_red: true });
    // The default policy trusts no person and the listed bots: Dependabot passes, a hold label holds.
    expect(row("acme/web#44")?.gate.gated).toBe(false);
    expect(row("acme/web#41")?.gate).toMatchObject({ gated: true, reason: expect.stringMatching(/trusted list/) });
    expect(row("acme/mobile#58")?.gate).toMatchObject({ gated: true, reason: expect.stringMatching(/do-not-merge/) });
    expect(row("acme/web#45")?.gate.reason).toMatch(/release/);
    expect(row("acme/web#43")?.draft).toBe(true);
    expect(row("acme/web#44")?.kinds).toContain("dependabot");
    expect(row("acme/web#45")?.kinds).toContain("release");
    expect(row("acme/api#112")?.mergeable).toBe("CONFLICTING");
    expect(q.counts.total).toBe(10);
    expect(q.groups.length).toBeGreaterThan(0);
    // Nothing the description says is kept, only its task list.
    expect(JSON.stringify(q)).not.toContain("Adds saved payment methods");
  });

  it("the search names the workspace; the detail is batched by the policy", async () => {
    const host = makeHost();
    await host.get("/api/v1/prs?workspace=acme");
    const calls = host.client(TOKEN).calls.filter((c) => c.path === "/graphql");
    const search = calls.find((c) => c.operation === "PrSearch");
    expect(search?.variables?.q).toBe("is:pr is:open archived:false org:acme sort:updated-desc");
    const detail = calls.filter((c) => c.operation === "PrDetail");
    expect(detail).toHaveLength(2); // 10 pull requests in batches of 5
    expect(detail.every((c) => !("gateLabel" in (c.variables ?? {})))).toBe(true);
  });

  it("the user's own workspace searches user:", async () => {
    const host = makeHost();
    const { body } = await host.get("/api/v1/prs?workspace=octo-demo");
    expect(body.rows).toEqual([]);
    const search = host.client(TOKEN).calls.find((c) => c.operation === "PrSearch");
    expect(search?.variables?.q).toContain("user:octo-demo");
  });

  it("a policy with a gate label asks GitHub for it", async () => {
    const { DEFAULT_POLICY, policyOf } = await import("@bamr87/githubai-engine");
    const host = makeHost({ policy: policyOf({ gate: { labels: ["needs-review"] } }, DEFAULT_POLICY) });
    const { status } = await host.get("/api/v1/prs?workspace=acme");
    expect(status).toBe(200);
    const detail = host.client(TOKEN).calls.find((c) => c.operation === "PrDetail");
    expect(detail?.variables?.gateLabel).toBe("needs-review");
  });

  it("a warm read uses the detail cache; refresh=force reads again", async () => {
    const host = makeHost();
    await host.get("/api/v1/prs?workspace=acme");
    const count = () => host.client(TOKEN).calls.filter((c) => c.operation === "PrDetail").length;
    expect(count()).toBe(2);
    const warm = await host.get("/api/v1/prs?workspace=acme");
    expect(warm.body.detail).toMatchObject({ wanted: 0, read: 0, stale: 0 });
    expect(count()).toBe(2);
    await host.get("/api/v1/prs?workspace=acme&refresh=force");
    expect(count()).toBe(4);
  });

  it("group= narrows the rows, not the counts", async () => {
    const host = makeHost();
    const all = (await host.get("/api/v1/prs?workspace=acme")).body;
    const group = all.rows[0].group;
    const { body } = await host.get(`/api/v1/prs?workspace=acme&group=${group}`);
    expect(body.rows.length).toBeGreaterThan(0);
    expect(body.rows.every((r: { group: string }) => r.group === group)).toBe(true);
    expect(body.counts.total).toBe(10);
    expect((await host.get("/api/v1/prs?workspace=acme&group=nope")).status).toBe(400);
  });

  it("404 for a workspace GitHub does not know or hides, as /repos answers; an existing quiet one is empty", async () => {
    const empty = { search: { issueCount: 0, pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] } };
    const host = makeHost({
      overrides: {
        graphql: [{ operation: "PrSearch", variables: { q: { $match: "org:(acmee|quiet-org) " } }, data: empty }],
        rest: [{ path: "/users/quiet-org", body: { login: "quiet-org", type: "Organization" } }],
      },
    });
    const typo = await host.get("/api/v1/prs?workspace=acmee");
    expect(typo.status).toBe(404);
    expect(ErrorBodySchema.parse(typo.body).error).toMatchObject({ code: "not_found", github: { status: 404 } });
    expect((await host.get("/api/v1/repos?workspace=acmee")).status).toBe(404);
    const quiet = await host.get("/api/v1/prs?workspace=quiet-org");
    expect(quiet.status).toBe(200);
    expect(PrQueueSchema.parse(quiet.body)).toMatchObject({ status: "ok", complete: true, rows: [] });
    // The answer is kept with the search: the owner is asked once.
    await host.get("/api/v1/prs?workspace=quiet-org");
    expect(host.client(TOKEN).calls.filter((c) => c.path === "/users/quiet-org")).toHaveLength(1);
    // The signed-in user's own workspace is never asked about.
    await host.get("/api/v1/prs?workspace=octo-demo");
    expect(host.client(TOKEN).calls.some((c) => c.path === "/users/octo-demo")).toBe(false);
  });

  it("keeps the search for a minute per token and workspace; refresh=force and a minute later search again", async () => {
    const host = makeHost();
    const searches = () => host.client(TOKEN).calls.filter((c) => c.operation === "PrSearch").length;
    await host.get("/api/v1/prs?workspace=acme");
    expect(searches()).toBe(1);
    const warm = await host.get("/api/v1/prs?workspace=acme");
    expect([warm.body.status, warm.body.rows.length, searches()]).toEqual(["ok", 10, 1]);
    await host.get("/api/v1/prs?workspace=acme&refresh=force");
    expect(searches()).toBe(2);
    host.clock.now = new Date(host.clock.now.getTime() + 61_000);
    await host.get("/api/v1/prs?workspace=acme");
    expect(searches()).toBe(3);
    // Another token never sees this token's search.
    const byot = makeHost({ mode: "byot" });
    const bearer = (t: string) => ({ headers: { authorization: `Bearer ${t}` } });
    await byot.get("/api/v1/prs?workspace=acme", bearer("github_pat_test_PersonA_0123456789abcdef"));
    await byot.get("/api/v1/prs?workspace=acme", bearer("github_pat_test_PersonB_0123456789abcdef"));
    for (const t of ["github_pat_test_PersonA_0123456789abcdef", "github_pat_test_PersonB_0123456789abcdef"]) {
      expect(byot.client(t).calls.filter((c) => c.operation === "PrSearch")).toHaveLength(1);
    }
  });

  it("a failed detail read is partial, never green", async () => {
    const host = makeHost({
      overrides: { graphql: [{ operation: "PrDetail", status: 502, data: null, errors: [{ message: "timeout" }] }] },
    });
    const { status, body } = await host.get("/api/v1/prs?workspace=acme");
    expect(status).toBe(200);
    expect(body.status).toBe("partial");
    expect(body.complete).toBe(false);
    expect(body.detail.read).toBe(0);
    expect(body.detail.stale).toBe(10);
    expect(body.rows.every((r: { read: boolean }) => r.read === false)).toBe(true);
    expect(body.rows.every((r: { checks: { state: string } }) => r.checks.state !== "green")).toBe(true);
  });

  it("a failed search is an error document with a hint", async () => {
    const host = makeHost({
      overrides: {
        graphql: [
          {
            operation: "PrSearch",
            variables: { q: { $match: "." } },
            status: 403,
            data: null,
            errors: [],
            headers: { "x-ratelimit-remaining": "0" },
          },
        ],
      },
    });
    const { status, body } = await host.get("/api/v1/prs?workspace=acme");
    expect(status).toBe(200);
    expect(PrQueueSchema.parse(body)).toMatchObject({ status: "error", complete: false, rows: [] });
    expect(body.errors[0]).toMatchObject({ stage: "search", kind: "rate_limited" });
    expect(body.hint).toMatch(/rate limit/);
  });
});

describe("errors and the OpenAPI document", () => {
  it("an unknown route is the ErrorBody 404", async () => {
    const host = makeHost();
    const { status, body } = await host.get("/api/v1/nope");
    expect(status).toBe(404);
    expect(ErrorBodySchema.parse(body).error.code).toBe("not_found");
  });

  it("GitHub's rate limit is a 429 with retry_after_s", async () => {
    const host = makeHost();
    override(host, {
      path: "/repos/acme/web/pulls",
      status: 403,
      body: { message: "API rate limit exceeded" },
      headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(Math.floor(Date.now() / 1000) + 120) },
    });
    const { status, body } = await host.get("/api/v1/repos/acme/web/pulls");
    expect(status).toBe(429);
    expect(body.error.code).toBe("rate_limited");
    expect(body.error.retry_after_s).toBeGreaterThan(0);
    expect(body.error.message).not.toContain("API rate limit exceeded");
  });

  it("serves the OpenAPI 3.1 document behind the key", async () => {
    const host = makeHost();
    const { status, body } = await host.get("/api/v1/openapi.json");
    expect(status).toBe(200);
    expect(body.openapi).toBe("3.1.0");
    expect(Object.keys(body.paths)).toEqual(
      expect.arrayContaining([
        "/health",
        "/api/v1/session",
        "/api/v1/workspaces",
        "/api/v1/repos",
        "/api/v1/repos/{owner}/{repo}",
        "/api/v1/repos/{owner}/{repo}/runs/{run_id}/jobs",
        "/api/v1/prs",
        "/api/v1/plans",
        "/api/v1/plans/{id}",
        "/api/v1/plans/{id}/apply",
        "/api/v1/audit",
      ]),
    );
    expect((await host.get("/api/v1/openapi.json", { key: null })).status).toBe(401);
  });
});
