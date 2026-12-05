/**
 * The VS Code bridge (constitution I2, I4; FR40; plan P0 acceptance 9), through the extension with a `vscode` mock:
 * no message carries the token; a disallowed path or method is refused before the core; an apply is asked in a
 * native modal first; a `confirm` the webview sends is ignored; the platform calls are checked.
 */
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { sha256Hex } from "@bamr87/githubai-github";
import { afterEach, describe, expect, it } from "vitest";
import { feedbackUrl, forwardedHeaders, pathRefusal, withoutConfirm } from "../src/bridge";
import { type Harness, json, request, SESSION_TOKEN, startExtension } from "./harness";
import { mock } from "./vscode.mock";

const harnesses: Harness[] = [];
afterEach(() => {
  for (const h of harnesses.splice(0)) h.cleanup();
});

async function start(opts?: Parameters<typeof startExtension>[0]): Promise<Harness> {
  const h = await startExtension(opts);
  harnesses.push(h);
  return h;
}

const RERUN = {
  action: "run.rerun_failed",
  workspace: "acme",
  targets: [{ repo: "acme/web", kind: "run", id: 90008 }],
};

async function makePlan(h: Harness, extra: Record<string, unknown> = {}): Promise<string> {
  const made = await h.ask(request("POST", "/api/v1/plans", { ...RERUN, ...extra }));
  expect(made.status).toBe(201);
  return String(json(made).plan_id);
}

describe("the token stays in the extension host", () => {
  it("reads through the core with the editor's session, and no message, page or log line carries the token", async () => {
    const h = await start();
    const session = json(await h.ask(request("GET", "/api/v1/session")));
    expect(session).toMatchObject({ connected: true, mode: "vscode", login: "octo-demo", token: { source: "vscode" } });
    expect((await h.ask(request("GET", "/api/v1/workspaces"))).status).toBe(200);
    expect((await h.ask(request("GET", "/api/v1/repos?workspace=acme"))).status).toBe(200);
    expect((await h.ask(request("GET", "/api/v1/repos/acme/web/runs"))).status).toBe(200);
    expect((await h.ask(request("GET", "/api/v1/prs?workspace=acme"))).status).toBe(200);
    const planId = await makePlan(h);
    mock.modalAnswer = "Apply";
    expect((await h.ask(request("POST", `/api/v1/plans/${planId}/apply`, {}))).status).toBe(200);
    expect((await h.ask(request("GET", "/api/v1/audit"))).status).toBe(200);

    // The core acted with the session's token, read silently on each request.
    const digest = await sha256Hex(SESSION_TOKEN);
    expect(h.writes()).toEqual([
      { method: "POST", path: "/repos/acme/web/actions/runs/90008/rerun-failed-jobs", bearerSha256: digest },
    ]);
    expect(mock.sessionCalls.every((c) => c.provider === "github" && c.options?.silent === true)).toBe(true);
    expect(mock.sessionCalls[0]?.scopes).toEqual(["repo", "read:org"]);

    // ...and it is nowhere the webview or the log can see.
    const everything = JSON.stringify(h.panel.posted) + h.panel.webview.html + mock.logLines.join("\n");
    expect(h.panel.posted).toHaveLength(8);
    expect(everything).not.toContain(SESSION_TOKEN);
    expect(everything).not.toContain(SESSION_TOKEN.slice(4));
  });

  it("forwards no credential, key, Origin or surface a webview names, and marks every request as VS Code's", async () => {
    const h = await start();
    await h.ask(
      request("GET", "/api/v1/session", undefined, {
        Authorization: "Bearer ghp_test_FromTheWebview0123456789abc",
        "x-githubai-key": "stolen-key-0123456789",
        "x-githubai-via": "web",
        Cookie: "a=b",
        Origin: "https://evil.example",
        Accept: "application/json",
      }),
    );
    const sent = h.seen.at(-1);
    expect(sent?.headers).toEqual({ accept: "application/json", "x-githubai-via": "vscode" });
    expect(h.clients.has("ghp_test_FromTheWebview0123456789abc")).toBe(false);
    expect(forwardedHeaders({ "Content-Type": "application/json", "If-None-Match": 'W/"x"', Host: "evil" })).toEqual({
      "content-type": "application/json",
      "if-none-match": 'W/"x"',
    });
  });

  it("answers only the response headers the page reads", async () => {
    const h = await start();
    const reply = await h.ask(request("GET", "/api/v1/session"));
    expect(Object.keys(reply.headers as object).sort()).toEqual(["cache-control", "content-type"]);
  });

  it("says when the editor has no GitHub session, and offers to sign in", async () => {
    const h = await start({ session: false });
    const session = json(await h.ask(request("GET", "/api/v1/session")));
    expect(session).toMatchObject({
      connected: false,
      mode: "vscode",
      error: expect.stringMatching(/sign in to GitHub/),
    });
    expect(mock.infos.join(" ")).toMatch(/VS Code GitHub session/);
  });
});

describe("paths and methods", () => {
  it.each([
    ["GET", "/health"],
    ["GET", "/api/v2/session"],
    ["GET", "/api/v1/../health"],
    ["GET", "/api/v1/%2e%2e/health"],
    ["GET", "/api/v1/repos/acme%2Fweb"],
    ["GET", "/api/v1//session"],
    ["GET", "//evil.example/api/v1/session"],
    ["GET", "/api/v1/session#x"],
    ["GET", "/api/v1/ses sion"],
    ["POST", "/api/v1/repos"],
    ["POST", "/api/v1/session"],
    ["POST", "/api/v1/plans/abc/apply/extra"],
  ])("refuses %s %s before the core", async (method, path) => {
    const h = await start();
    const before = h.seen.length;
    const reply = await h.ask(request(method, path, method === "POST" ? {} : undefined));
    expect(reply.status).toBe(403);
    expect(json(reply)).toMatchObject({ error: { code: "forbidden", status: 403 } });
    expect(h.seen.length).toBe(before);
  });

  it("refuses a method the bridge does not carry, a body on a GET, and a body that is not an object", async () => {
    const h = await start();
    const del = await h.ask({ type: "githubai.request", id: "d1", method: "DELETE", path: "/api/v1/plans/x" });
    expect(del.status).toBe(400);
    const getBody = await h.ask(request("GET", "/api/v1/session", { a: 1 }));
    expect(getBody.status).toBe(400);
    const arr = await h.ask(request("POST", "/api/v1/plans", "[1,2]"));
    expect(arr.status).toBe(400);
    const big = await h.ask(request("POST", "/api/v1/plans", JSON.stringify({ pad: "x".repeat(300_000) })));
    expect(big.status).toBe(413);
    expect(h.seen).toHaveLength(0);
  });

  it("drops what is not a githubai message", async () => {
    const h = await start();
    h.panel.send("hello");
    h.panel.send({ type: "something.else", id: "x" });
    h.panel.send({ type: "githubai.request", method: "GET", path: "/api/v1/session" });
    await new Promise((r) => setTimeout(r, 20));
    expect(h.panel.posted).toHaveLength(0);
  });

  it("states each rule as a pure function", () => {
    expect(pathRefusal("GET", "/api/v1/repos?workspace=a%2Fb")).toBeNull();
    expect(pathRefusal("POST", "/api/v1/plans")).toBeNull();
    expect(pathRefusal("POST", "/api/v1/plans/0123abcd/apply")).toBeNull();
    expect(pathRefusal("POST", "/api/v1/plans/0123abcd")).toMatch(/plans/);
    expect(withoutConfirm('{"confirm":true,"texts":{"a":"b"}}')).toEqual({ texts: { a: "b" } });
    expect(withoutConfirm(undefined)).toEqual({});
    expect(withoutConfirm("not json")).toBeNull();
  });
});

describe("an apply is the person's, in a native modal", () => {
  it("asks first, with the core's own description, and writes nothing when the modal is dismissed", async () => {
    const h = await start();
    const planId = await makePlan(h);
    mock.modalAnswer = undefined;
    const reply = await h.ask(request("POST", `/api/v1/plans/${planId}/apply`, { confirm: true }));
    expect(reply.status).toBe(400);
    expect(json(reply)).toMatchObject({ error: { code: "confirm_required" } });
    expect(mock.warnings).toHaveLength(1);
    const asked = mock.warnings[0];
    expect(asked?.options).toMatchObject({ modal: true });
    expect(asked?.items).toEqual(["Apply"]);
    expect(asked?.message).toMatch(/^Apply to GitHub: /);
    expect(String(asked?.options?.detail)).toContain(planId);
    expect(String(asked?.options?.detail)).toMatch(/1 operation on acme\/web in acme, as octo-demo/);
    // The core never saw an apply.
    expect(h.seen.filter((s) => s.url.endsWith("/apply"))).toHaveLength(0);
    expect(h.writes()).toHaveLength(0);
  });

  it("ignores the webview's confirm: true without the modal's yes", async () => {
    const h = await start();
    const planId = await makePlan(h, { confirm: true });
    // Even on plan creation the flag is removed before the core sees it.
    expect(JSON.parse(h.seen.at(-1)?.body ?? "{}")).not.toHaveProperty("confirm");
    mock.modalAnswer = "Cancel";
    const reply = await h.ask(request("POST", `/api/v1/plans/${planId}/apply`, { confirm: true, texts: {} }));
    expect(reply.status).toBe(400);
    expect(h.writes()).toHaveLength(0);
  });

  it("applies after the modal's yes, setting confirm itself, and audits it as VS Code's", async () => {
    const h = await start();
    const planId = await makePlan(h);
    mock.modalAnswer = "Apply";
    const reply = await h.ask(request("POST", `/api/v1/plans/${planId}/apply`, { confirm: false }));
    expect(reply.status).toBe(200);
    expect(json(reply)).toMatchObject({ plan_id: planId, counts: { ok: 1 } });
    const apply = h.seen.find((s) => s.url.endsWith(`/plans/${planId}/apply`));
    expect(JSON.parse(apply?.body ?? "{}")).toEqual({ confirm: true });
    expect(h.writes()).toHaveLength(1);

    const audit = json(await h.ask(request("GET", "/api/v1/audit")));
    expect(audit.items).toEqual([expect.objectContaining({ plan_id: planId, outcome: "ok", via: "vscode" })]);
    const file = join(h.dataDir, "audit.jsonl");
    expect(readFileSync(file, "utf8")).toContain(planId);
    expect(readFileSync(file, "utf8")).not.toContain(SESSION_TOKEN);
    if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it("answers the core's refusal without asking when the plan cannot be read", async () => {
    const h = await start();
    const reply = await h.ask(request("POST", "/api/v1/plans/0000000000000000/apply", {}));
    expect(reply.status).toBe(404);
    expect(mock.warnings).toHaveLength(0);
  });
});

describe("the platform calls and the feedback widget", () => {
  it("opens only web links, and copies text", async () => {
    const h = await start();
    const ok = await h.ask({ type: "githubai.platform", id: "p1", op: "openExternal", url: "https://github.com/acme" });
    expect(ok).toMatchObject({ type: "githubai.platform.result", ok: true });
    for (const url of [
      "javascript:alert(1)",
      "file:///etc/passwd",
      "command:workbench.action.quit",
      "https://u:p@x.io",
    ]) {
      const no = await h.ask({ type: "githubai.platform", id: `p-${url}`, op: "openExternal", url });
      expect(no).toMatchObject({ ok: false, error: expect.any(String) });
    }
    expect(mock.opened).toEqual(["https://github.com/acme"]);
    const copied = await h.ask({ type: "githubai.platform", id: "p9", op: "copy", text: "acme/web#41" });
    expect(copied).toMatchObject({ ok: true });
    expect(mock.clipboard).toEqual(["acme/web#41"]);
  });

  it("files feedback as a prefilled issue on bamr87/githubai, and nowhere else", async () => {
    const h = await start();
    h.panel.send({
      type: "fleet-feedback:file",
      issue: { title: "Repos page: sort", body: "x".repeat(20_000), labels: ["page-feedback", "bad label;"] },
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(mock.opened).toHaveLength(1);
    const url = new URL(mock.opened[0] ?? "");
    expect(`${url.origin}${url.pathname}`).toBe("https://github.com/bamr87/githubai/issues/new");
    expect(url.searchParams.get("labels")).toBe("page-feedback");
    expect(url.toString().length).toBeLessThanOrEqual(8000);
    expect(feedbackUrl({ body: "no title" })).toBeNull();
  });
});

describe("the commands", () => {
  it("signs in with createIfNone, and tells the panel when the session changes", async () => {
    const h = await start({ session: false });
    mock.session = {
      id: "s2",
      accessToken: SESSION_TOKEN,
      account: { id: "1", label: "octo-demo" },
      scopes: ["repo", "read:org"],
    };
    expect(await mock.commands.get("githubai.signIn")?.()).toBe(true);
    expect(mock.sessionCalls.at(-1)?.options).toEqual({ createIfNone: true });
    expect(h.panel.posted).toContainEqual({ type: "githubai.event", event: "session-changed" });
    for (const l of mock.sessionListeners) l({ provider: { id: "github" } });
    expect(h.panel.posted.filter((m) => JSON.stringify(m).includes("session-changed"))).toHaveLength(2);
  });

  it("refreshes the panel, and reveals it rather than opening a second", async () => {
    const h = await start();
    await mock.commands.get("githubai.refresh")?.();
    expect(h.panel.posted).toContainEqual({ type: "githubai.event", event: "refresh" });
    await mock.commands.get("githubai.open")?.();
    expect(mock.panels).toHaveLength(1);
    expect(h.panel.revealed).toBe(1);
    h.panel.dispose();
    await mock.commands.get("githubai.open")?.("/prs");
    expect(mock.panels).toHaveLength(2);
    expect(mock.panels[1]?.webview.html).toContain('data-route="/prs"');
  });
});
