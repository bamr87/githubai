// Constitution I2: on every surface githubai ships, a write is applied only after a person confirms it (the HTTP API
// itself applies for any caller holding a credential that could make the write anyway). In the web UI that surface
// is one component, components/ConfirmPlan.tsx, a modal AlertDialog. This holds the
// premise in the source (the hub's tools/console/test_console.py rule that every confirming yes is asked in a
// modal): exactly one file sends `confirm: true`, it is a modal, only it calls the apply route, nothing else opens
// the confirm dialog, and nothing uses the browser's own confirm, alert or prompt.
import { describe, expect, it } from "vitest";

const sources = import.meta.glob<string>(["./**/*.ts", "./**/*.tsx", "!./**/*.test.ts", "!./**/*.test.tsx"], {
  query: "?raw",
  import: "default",
  eager: true,
});
const files = Object.entries(sources).map(([path, text]) => ({ path: path.replace(/^\.\//, ""), text }));
const CONFIRM = "components/ConfirmPlan.tsx";

describe("the confirm before a write", () => {
  it("reads every source module", () => {
    expect(files.length).toBeGreaterThan(30);
    expect(files.some((f) => f.path === CONFIRM)).toBe(true);
  });

  it("is sent by exactly one file, ConfirmPlan.tsx", () => {
    const senders = files.filter((f) => /confirm:\s*(true|!0|1)\b/.test(f.text)).map((f) => f.path);
    expect(senders).toEqual([CONFIRM]);
  });

  it("is gathered in a modal AlertDialog, whose apply button is its own", () => {
    const text = files.find((f) => f.path === CONFIRM)?.text ?? "";
    expect(text).toMatch(/from "\.\/ui\/alert-dialog"/);
    expect(text).toMatch(/<AlertDialog\b/);
    expect(text).toMatch(/<AlertDialogContent\b/);
    expect(text).toMatch(/api\.applyPlan\(/);
  });

  it("is the only caller of the apply route", () => {
    const callers = files
      .filter((f) => /\bapplyPlan\(|\/apply\b/.test(f.text))
      .map((f) => f.path)
      .sort();
    expect(callers).toEqual(["api/client.ts", CONFIRM].sort());
  });

  it("is the only user of the confirm dialog", () => {
    const users = files
      .filter((f) => f.path !== "components/ui/alert-dialog.tsx" && /ui\/alert-dialog"/.test(f.text))
      .map((f) => f.path);
    expect(users).toEqual([CONFIRM]);
  });

  it("never falls back to the browser's confirm, alert or prompt", () => {
    // A call, not prose: `confirm(` with nothing between the name and the parenthesis.
    const offenders = files
      .filter((f) => /(^|[^.\w])(window\.)?(confirm|alert|prompt)\(/m.test(f.text))
      .map((f) => f.path);
    expect(offenders).toEqual([]);
  });

  it("leaves the platform a statement of who confirms, never a confirm of its own", () => {
    const platform = files.find((f) => f.path === "platform.ts")?.text ?? "";
    expect(platform).toMatch(/readonly confirm: "dialog" \| "host"/);
    expect(platform).not.toMatch(/confirm\s*\(/);
  });
});
