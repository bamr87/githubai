// One registry makes the routes, the sidebar, the palette, keys v1's order and the e2e route list. This holds them
// together: every route is reachable, every sidebar item is a route, every drill-down names a parent that is in the
// sidebar, the active item is the longest match, and the e2e suite visits exactly the registry's samples.
import { describe, expect, it } from "vitest";
import { activeIndex, E2E_PATHS, FLAT, isActive, NAV, ROUTES, routeOf, SECTIONS } from "./routes";

// The e2e list as the suite reads it (e2e/routes.ts, a Node-side file), parsed from its source.
const e2eSource = Object.values(
  import.meta.glob<string>("../../e2e/routes.ts", { query: "?raw", import: "default", eager: true }),
)[0];

describe("the registry", () => {
  it("has a unique id and path per route", () => {
    expect(new Set(ROUTES.map((r) => r.id)).size).toBe(ROUTES.length);
    expect(new Set(ROUTES.map((r) => r.path)).size).toBe(ROUTES.length);
    for (const r of ROUTES) expect(r.path.startsWith("/"), r.id).toBe(true);
  });

  it("puts every route in a section or under a parent that is in one", () => {
    for (const r of ROUTES) {
      if (r.section) continue;
      const parent = ROUTES.find((p) => p.id === r.parent);
      expect(parent?.section, `${r.id} has a parent in the sidebar`).toBeTruthy();
    }
  });

  it("has a sample address each route answers, and a source file each page is rendered from", () => {
    for (const r of ROUTES) {
      expect(routeOf(r.sample)?.id, r.sample).toBe(r.id);
      expect(r.source).toMatch(/^packages\/web\/src\/pages\/\w+\.tsx$/);
    }
  });

  it("keeps the console's page names in the console's order", () => {
    expect(FLAT.map((r) => r.label)).toEqual(["Home", "Repositories", "PR queue", "Audit"]);
    expect(NAV.map((s) => s.label)).toEqual(["Home", "GitHub", "Operate"]);
  });

  it("builds the sidebar from the sections, in order, with at most nine (one per number key)", () => {
    expect(NAV.length).toBeLessThanOrEqual(9);
    expect(NAV.map((s) => s.id)).toEqual(
      SECTIONS.filter((s) => ROUTES.some((r) => r.section === s.id)).map((s) => s.id),
    );
    expect(FLAT).toEqual(NAV.flatMap((s) => s.items));
  });
});

describe("which item a path lights up", () => {
  const label = (path: string) => FLAT[activeIndex(path)]?.label ?? null;

  it("is Home only on the front door", () => {
    expect(label("/")).toBe("Home");
    expect(label("/nowhere")).toBeNull();
  });

  it("is the page itself, or the parent of a drill-down", () => {
    expect(label("/repos")).toBe("Repositories");
    expect(label("/repos/acme/web")).toBe("Repositories");
    expect(label("/prs")).toBe("PR queue");
    expect(label("/audit")).toBe("Audit");
  });

  it("does not light up a page whose path is only a prefix of the address", () => {
    const repos = ROUTES.find((r) => r.id === "repos");
    expect(repos && isActive(repos, "/reposx")).toBe(false);
  });
});

describe("the e2e suite", () => {
  it("visits every route once, at the registry's sample", () => {
    expect(e2eSource).toBeTypeOf("string");
    const listed = [...(e2eSource ?? "").matchAll(/E2E_ROUTES\s*=\s*\[([^\]]*)\]/g)].flatMap((m) =>
      [...(m[1] ?? "").matchAll(/"([^"]+)"/g)].map((x) => x[1]),
    );
    expect(listed).toEqual([...E2E_PATHS]);
  });

  it("includes the five acceptance routes", () => {
    expect(E2E_PATHS).toEqual(expect.arrayContaining(["/", "/repos", "/repos/acme/web", "/prs", "/audit"]));
  });
});
