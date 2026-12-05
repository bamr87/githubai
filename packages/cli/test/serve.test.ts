/**
 * `githubai serve` in-process (FR38, FR44; plan P0 acceptance 1, 2, 4, 5): the demo with the web UI and the
 * `--check` smoke; local mode behind the per-launch token; bring-your-own-token; the access key; the guards on
 * every file; the audit file and server.json at 0600; and no token or key in any answer or log line.
 */
import { existsSync, readFileSync, rmSync, statSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { AuditListSchema, PlanApplyResultSchema, PlanViewSchema, SessionSchema } from "@bamr87/githubai-engine";
import { afterEach, describe, expect, it } from "vitest";
import { main } from "../src/main";
import { describeHosts, type RunningServer, runCheck, serveCommand, startServer } from "../src/serve";
import { ACCESS, capture, fakeWebRoot, OTHER, raw, TOKEN, tempDir } from "./helpers";

const running: RunningServer[] = [];
const dirs: string[] = [];
afterEach(async () => {
  for (const s of running.splice(0)) await s.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

async function start(...args: Parameters<typeof startServer>): Promise<RunningServer> {
  const s = await startServer(...args);
  running.push(s);
  return s;
}

function web(): string {
  const root = fakeWebRoot();
  dirs.push(root);
  return root;
}

const isPosix = process.platform !== "win32";

describe("the Host names a network core answers", () => {
  it("answers a name added with --allowed-host or GITHUBAI_ALLOWED_HOSTS, and names both in the 421", async () => {
    const seen: Record<string, number> = {};
    let message = "";
    const c = capture(
      { GITHUBAI_ALLOWED_HOSTS: "proxy.example.com, other.example:8443" },
      {
        webRoot: web(),
        stopSignal: async () => {
          const port = Number(/serving on http:\/\/127\.0\.0\.1:(\d+)\//.exec(c.out.join(""))?.[1]);
          for (const host of ["githubai.example.com", "proxy.example.com", "other.example:8443", "evil.example"]) {
            const res = await raw(port, "/health", { host });
            seen[host] = res.status;
            if (res.status === 421) message = (res.json() as { error: { message: string } }).error.message;
          }
        },
      },
    );
    const code = await main(
      ["serve", "--demo", "--port", "0", "--allowed-host", "githubai.example.com", "--allow-host", "x.example"],
      c.io,
    );
    expect(code, c.text()).toBe(0);
    expect(seen).toEqual({
      "githubai.example.com": 200,
      "proxy.example.com": 200,
      "other.example:8443": 200,
      "evil.example": 421,
    });
    expect(message).toMatch(/--allowed-host evil\.example .*GITHUBAI_ALLOWED_HOSTS=evil\.example/);
  });

  it("prints the names it answers on a network bind, and how to add one", () => {
    expect(describeHosts(["127.0.0.1:*", "localhost:*", "[::1]:*", "172.17.0.2:*"])).toEqual([
      "  Hosts 127.0.0.1, localhost, [::1], 172.17.0.2 (any other name is refused with 421)",
      "        to answer a name, add --allowed-host <name> or set GITHUBAI_ALLOWED_HOSTS=<name>",
    ]);
    expect(describeHosts(["127.0.0.1:*", "githubai.example.com", "githubai.example.com:*"])).toEqual([
      "  Hosts 127.0.0.1, githubai.example.com (any other name is refused with 421)",
    ]);
  });
});

describe("demo mode", () => {
  it("serves /health, the API and the web UI with no token and no key", async () => {
    const c = capture({ GH_TOKEN: TOKEN });
    const s = await start({ demo: true, port: 0 }, { ...c.io, github: undefined, webRoot: web() });
    expect(s.plan.mode).toBe("demo");
    expect(s.key).toBeNull();
    expect(s.openUrl).toBe(s.url);

    const health = await raw(s.port, "/health");
    expect(health.status).toBe(200);
    expect(health.json()).toMatchObject({ status: "ok", name: "githubai" });

    const repos = await raw(s.port, "/api/v1/repos?workspace=acme");
    expect(repos.status).toBe(200);
    expect((repos.json() as { items: unknown[] }).items.length).toBeGreaterThan(0);

    const session = SessionSchema.parse((await raw(s.port, "/api/v1/session")).json());
    expect(session).toMatchObject({ connected: true, mode: "demo", login: "octo-demo", token: { source: "demo" } });
  });

  it("serves the page, its files and the app's routes under the page CSP", async () => {
    const c = capture();
    const s = await start({ demo: true, port: 0 }, { ...c.io, webRoot: web() });
    const page = await raw(s.port, "/");
    expect(page.status).toBe(200);
    expect(page.headers["content-type"]).toMatch(/text\/html/);
    expect(page.headers["content-security-policy"]).toMatch(/script-src 'self'/);
    expect(page.headers["x-frame-options"]).toBe("DENY");
    expect(page.body).toContain('<div id="root">');

    const route = await raw(s.port, "/repos/acme/web");
    expect(route.status).toBe(200);
    expect(route.body).toBe(page.body);

    const asset = await raw(s.port, "/assets/app-abc123.js");
    expect(asset.status).toBe(200);
    expect(asset.headers["content-type"]).toMatch(/javascript/);
    expect(asset.headers["cache-control"]).toMatch(/immutable/);
    expect(asset.headers["content-security-policy"]).toBeTruthy();

    expect((await raw(s.port, "/assets/missing.js")).status).toBe(404);
    const api404 = await raw(s.port, "/api/v1/nope");
    expect(api404.status).toBe(404);
    expect(api404.json()).toMatchObject({ error: { code: "not_found" } });
  });

  it("never serves a file outside the UI folder", async () => {
    const c = capture();
    const root = web();
    const s = await start({ demo: true, port: 0 }, { ...c.io, webRoot: root });
    for (const path of ["/../package.json", "/%2e%2e/%2e%2e/etc/passwd", "/assets/..%2f..%2fpackage.json", "/.env"]) {
      const res = await raw(s.port, path);
      expect(res.body).not.toContain('"name"');
      expect(res.body).not.toContain("root:");
    }
  });

  it("refuses a foreign Host with 421, the DNS-rebinding defence, on pages and the API alike", async () => {
    const c = capture();
    const s = await start({ demo: true, port: 0 }, { ...c.io, webRoot: web() });
    for (const path of ["/", "/health", "/api/v1/session"]) {
      const res = await raw(s.port, path, { host: `evil.example:${s.port}` });
      expect(res.status).toBe(421);
    }
    expect((await raw(s.port, "/health", { host: `localhost:${s.port}` })).status).toBe(200);
  });

  it("says the UI is not built when there is none, and the check fails on it", async () => {
    const c = capture();
    const s = await start({ demo: true, port: 0 }, { ...c.io, webRoot: null });
    const page = await raw(s.port, "/");
    expect(page.status).toBe(200);
    expect(page.body).toMatch(/not built/);
    expect(await runCheck(s, c.io)).toBe(false);
    expect(c.out.join("")).toMatch(/FAIL GET \/ 200 .*not bundled/);
  });

  it("--check passes in demo mode and stops the server", async () => {
    const c = capture({}, { webRoot: web() });
    const code = await main(["serve", "--demo", "--port", "0", "--check"], c.io);
    expect(code).toBe(0);
    const out = c.out.join("");
    expect(out).toMatch(/^ok {3}GET \/health 200 \d+ ms$/m);
    expect(out).toMatch(/^ok {3}GET \/api\/v1\/repos\?workspace=acme 200 \d+ ms$/m);
    expect(out).toMatch(/^ok {3}GET \/ 200 \d+ ms$/m);
    expect(out).toMatch(/check passed/);
  });
});

describe("local mode", () => {
  it("requires the per-launch token from the printed URL on every /api request", async () => {
    const c = capture({ GH_TOKEN: TOKEN });
    const s = await start({ port: 0 }, { ...c.io, webRoot: web() });
    expect(s.plan).toMatchObject({ mode: "local", auth: "launch" });
    expect(s.key).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(s.openUrl).toBe(`${s.url}#key=${s.key}`);

    expect((await raw(s.port, "/health")).status).toBe(200);
    expect((await raw(s.port, "/")).status).toBe(200);
    const refused = await raw(s.port, "/api/v1/session");
    expect(refused.status).toBe(401);
    expect(refused.json()).toMatchObject({ error: { code: "unauthorized" } });
    expect((await raw(s.port, "/api/v1/session", { headers: { "x-githubai-key": "wrong" } })).status).toBe(401);

    const ok = await raw(s.port, "/api/v1/session", { headers: { "x-githubai-key": s.key ?? "" } });
    expect(ok.status).toBe(200);
    const session = SessionSchema.parse(ok.json());
    expect(session).toMatchObject({
      connected: true,
      mode: "local",
      login: "octo-demo",
      token: { source: "GH_TOKEN", kind: "classic" },
    });
    expect(ok.body).not.toContain(TOKEN);
    expect(ok.body).not.toContain(s.key);
  });

  it("acts with the operator's token, ignores a request's own bearer, and refuses a cross-origin write", async () => {
    const c = capture({ GH_TOKEN: TOKEN });
    const s = await start({ port: 0 }, { ...c.io, webRoot: web() });
    const key = s.key ?? "";
    const res = await raw(s.port, "/api/v1/session", {
      headers: { "x-githubai-key": key, authorization: `Bearer ${OTHER}` },
    });
    expect(res.status).toBe(200);
    expect(c.clients.has(OTHER)).toBe(false);
    expect(c.clients.has(TOKEN)).toBe(true);

    const body = JSON.stringify({
      action: "run.rerun_failed",
      workspace: "acme",
      targets: [{ repo: "acme/web", kind: "run", id: 90008 }],
    });
    const cross = await raw(s.port, "/api/v1/plans", {
      method: "POST",
      body,
      headers: { "x-githubai-key": key, "content-type": "application/json", origin: "https://evil.example" },
    });
    expect(cross.status).toBe(403);
  });

  it("keeps the audit log and server.json at 0600 with no credential, reloads the log, and removes server.json at exit", async () => {
    const data = tempDir("githubai-data-");
    dirs.push(data);
    const c = capture({ GH_TOKEN: TOKEN });
    const s = await start({ port: 0, data }, { ...c.io, webRoot: web() });
    const key = s.key ?? "";
    const origin = `http://127.0.0.1:${s.port}`;
    const headers = { "x-githubai-key": key, "content-type": "application/json", origin, "x-githubai-via": "web" };

    const serverFile = join(data, "server.json");
    const doc = JSON.parse(readFileSync(serverFile, "utf8"));
    expect(doc).toMatchObject({ schema: "githubai.server/v1", mode: "local", port: s.port, pid: process.pid });
    expect(doc.url).toBe(s.url);
    // No credential on disk: neither the launch token (in no field, nor in the URL) nor the GitHub token.
    expect(key).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(Object.keys(doc).sort()).toEqual(
      ["mode", "name", "pid", "port", "schema", "started_at", "url", "version", "host"].sort(),
    );
    expect(JSON.stringify(doc)).not.toContain(key);
    expect(JSON.stringify(doc)).not.toContain(TOKEN);
    if (isPosix) expect(statSync(serverFile).mode & 0o777).toBe(0o600);

    const made = await raw(s.port, "/api/v1/plans", {
      method: "POST",
      headers,
      body: JSON.stringify({
        action: "run.rerun_failed",
        workspace: "acme",
        targets: [{ repo: "acme/web", kind: "run", id: 90008 }],
      }),
    });
    expect(made.status, c.err.join("")).toBe(201);
    const plan = PlanViewSchema.parse(made.json());
    const applied = await raw(s.port, `/api/v1/plans/${plan.plan_id}/apply`, {
      method: "POST",
      headers,
      body: JSON.stringify({ confirm: true }),
    });
    expect(applied.status).toBe(200);
    expect(PlanApplyResultSchema.parse(applied.json()).counts.ok).toBe(1);

    const auditFile = join(data, "audit.jsonl");
    const lines = readFileSync(auditFile, "utf8").trim().split("\n");
    expect(lines).toHaveLength(1);
    // The request claimed `x-githubai-via: web`; the audit records how it authenticated: the launch key.
    expect(JSON.parse(lines[0] ?? "{}")).toMatchObject({
      plan_id: plan.plan_id,
      outcome: "ok",
      via: "key",
      number: 411,
    });
    if (isPosix) expect(statSync(auditFile).mode & 0o777).toBe(0o600);
    const onDisk = readFileSync(auditFile, "utf8");
    expect(onDisk).not.toContain(TOKEN);
    expect(onDisk).not.toContain(key);

    await s.close();
    expect(existsSync(serverFile)).toBe(false);

    // A restart on the same --data lists the earlier run's row.
    const again = await start({ port: 0, data }, { ...c.io, webRoot: web() });
    const audit = await raw(again.port, "/api/v1/audit", { headers: { "x-githubai-key": again.key ?? "" } });
    expect(audit.status).toBe(200);
    expect(AuditListSchema.parse(audit.json()).items.map((r) => r.plan_id)).toContain(plan.plan_id);

    // Nothing logged the token or either launch key.
    const logs = c.err.join("");
    for (const secret of [TOKEN, key, again.key ?? ""]) expect(logs).not.toContain(secret);
  });

  it("prints the open URL with the key, opens it on --open, and says where the token came from", async () => {
    const opened: string[] = [];
    const c = capture(
      { GITHUB_TOKEN: TOKEN },
      {
        webRoot: web(),
        openUrl: async (url) => {
          opened.push(url);
          return true;
        },
        stopSignal: async () => undefined,
      },
    );
    const code = await serveCommand({ port: 0, open: true }, c.io);
    expect(code).toBe(0);
    const out = c.out.join("");
    expect(out).toMatch(/Open {2}http:\/\/127\.0\.0\.1:\d+\/#key=[A-Za-z0-9_-]{43}/);
    expect(out).toMatch(/acting as the token from GITHUB_TOKEN \(classic\)/);
    expect(out).toMatch(/memory only/);
    expect(opened).toHaveLength(1);
    expect(out).toContain(opened[0]);
    expect(out).not.toContain(TOKEN);
  });

  it("says when there is no token, and still starts", async () => {
    const c = capture({}, { webRoot: web(), stopSignal: async () => undefined });
    expect(await serveCommand({ port: 0 }, c.io)).toBe(0);
    expect(c.out.join("")).toMatch(/no GitHub token: set GH_TOKEN, or run `gh auth login`/);
  });

  it("exits 1 with the reason when the port is taken", async () => {
    const blocker = createServer();
    const port = await new Promise<number>((resolve) =>
      blocker.listen(0, "127.0.0.1", () => resolve((blocker.address() as { port: number }).port)),
    );
    try {
      const c = capture({ GH_TOKEN: TOKEN }, { webRoot: web() });
      expect(await serveCommand({ port }, c.io)).toBe(1);
      expect(c.err.join("")).toMatch(/is in use.*--port 0/);
    } finally {
      await new Promise<void>((resolve) => blocker.close(() => resolve()));
    }
  });
});

describe("bring-your-own-token and the access key", () => {
  it("acts only with each request's own bearer, and shows the Connect form without one", async () => {
    const c = capture({ GH_TOKEN: TOKEN });
    const s = await start({ port: 0, mode: "byot" }, { ...c.io, webRoot: web() });
    expect(s.key).toBeNull();
    const none = SessionSchema.parse((await raw(s.port, "/api/v1/session")).json());
    expect(none).toMatchObject({ connected: false, mode: "byot", capabilities: { connect: true }, error: null });
    const mine = await raw(s.port, "/api/v1/session", { headers: { authorization: `Bearer ${OTHER}` } });
    expect(SessionSchema.parse(mine.json())).toMatchObject({ connected: true, token: { source: "request" } });
    expect(mine.body).not.toContain(OTHER);
    // The operator's token in the environment never acts in this mode.
    expect(c.clients.has(TOKEN)).toBe(false);
  });

  it("requires GITHUBAI_ACCESS_KEY when it is set, and never prints or logs it", async () => {
    const c = capture({ GITHUBAI_ACCESS_KEY: ACCESS }, { webRoot: web() });
    const s = await start({ port: 0, mode: "byot", verbose: true }, c.io);
    expect(s.plan.auth).toBe("access");
    expect((await raw(s.port, "/api/v1/session")).status).toBe(401);
    expect((await raw(s.port, "/api/v1/session", { headers: { "x-githubai-key": ACCESS } })).status).toBe(200);
    expect(c.text()).not.toContain(ACCESS);

    const d = capture({ GITHUBAI_ACCESS_KEY: ACCESS, GH_TOKEN: TOKEN }, { webRoot: web() });
    const code = await main(["serve", "--host", "127.0.0.1", "--mode", "byot", "--port", "0", "--check"], d.io);
    expect(code).toBe(0);
    expect(d.text()).not.toContain(ACCESS);
    expect(d.text()).not.toContain(TOKEN);
  });

  it("serves local mode on a network bind behind the access key, never printing it", async () => {
    const c = capture(
      { GITHUBAI_ACCESS_KEY: ACCESS, GH_TOKEN: TOKEN },
      { webRoot: web(), stopSignal: async () => undefined },
    );
    expect(await serveCommand({ host: "0.0.0.0", port: 0 }, c.io)).toBe(0);
    const out = c.out.join("");
    expect(out).toMatch(/Mode {2}local/);
    expect(out).toMatch(/needs GITHUBAI_ACCESS_KEY/);
    expect(out).toMatch(/^ {2}Open {2}http:\/\/127\.0\.0\.1:\d+\/$/m);
    expect(c.text()).not.toContain(ACCESS);
    expect(c.text()).not.toContain(TOKEN);
  });
});
