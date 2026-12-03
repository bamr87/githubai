/**
 * The validators every surface applies before a value reaches a GitHub path (hub tools/console/core.py,
 * tools/console/web/src/api/ghdirect.ts and github_link.py `_num`, `_text`, `_labels`).
 */
import { describe, expect, it } from "vitest";
import {
  boundedText,
  checkNwo,
  isField,
  isLabel,
  isLogin,
  isName,
  isNwo,
  isPrRef,
  labelList,
  NwoSchema,
  positiveId,
  splitNwo,
  ValidationError,
} from "../src";

describe("validators", () => {
  it("accepts owner/name as GitHub spells it and refuses what could walk a path", () => {
    for (const ok of ["acme/web", "a/b", "acme-co/web.site_2", "octocat/.github", "x/..x"]) {
      expect(isNwo(ok), ok).toBe(true);
      expect(NwoSchema.safeParse(ok).success, ok).toBe(true);
    }
    for (const bad of ["acme", "-acme/web", "acme/web/x", "acme/..", "acme/.", "acme/", "/web", "ac me/web", 7, null]) {
      expect(isNwo(bad), String(bad)).toBe(false);
    }
    expect(splitNwo("acme/web")).toEqual(["acme", "web"]);
    expect(splitNwo("acme/..")).toBeNull();
    expect(checkNwo("acme/web")).toBe("acme/web");
    expect(() => checkNwo("acme/../web")).toThrow(ValidationError);
  });

  it("validates logins, names, fields and pull request references", () => {
    expect([isLogin("octocat"), isLogin("dependabot[bot]"), isLogin("-x")]).toEqual([true, false, false]);
    expect(isPrRef("mona-cat_octo/app#3")).toBe(true);
    expect([isName("web.site_2"), isName("a/b"), isName("x".repeat(65))]).toEqual([true, false, false]);
    expect([isField("main"), isField("v1.2, x: y/z"), isField("$(rm -rf /)"), isField("x".repeat(121))]).toEqual([
      true,
      true,
      false,
      false,
    ]);
    expect([isPrRef("acme/web#12"), isPrRef("acme/web"), isPrRef("acme/..#1"), isPrRef("acme/web#12345678")]).toEqual([
      true,
      false,
      false,
      false,
    ]);
  });

  it("accepts GitHub's logins, Enterprise Managed Users included, and nothing a path or a search could misread", () => {
    // GitHub's rules: letters, digits and dashes, at most 39 characters; an Enterprise Managed User is
    // IDP-USERNAME_SHORTCODE (mona-cat_octo), its setup user SHORTCODE_admin, a GHE.com shortcode is appended alike.
    const good = ["octocat", "mona-cat_octo", "octo_admin", "2abvd19d_admin", "The-Octocat_ACME", "a", "x".repeat(39)];
    good.push(`${"m".repeat(34)}_octo`, "old--login", "trailing-");
    for (const login of good) {
      expect(isLogin(login), login).toBe(true);
      expect(isNwo(`${login}/web.site_2`), login).toBe(true);
    }
    const bad = ["", "-octo", "_octo", "octo_", "a_b_c", "octo_ad-min", "octo_a.b", "octo bot", "x".repeat(40)];
    bad.push(`${"m".repeat(35)}_octo`, "dependabot[bot]", "app/x", "o:x", "a/b");
    for (const login of bad) {
      expect(isLogin(login), login).toBe(false);
      expect(isNwo(`${login}/web`), login).toBe(false);
    }
    expect([isNwo("mona-cat_octo/.."), isNwo("mona-cat_octo/."), splitNwo("octo_admin/app")]).toEqual([
      false,
      false,
      ["octo_admin", "app"],
    ]);
  });

  it("accepts a label of 1-50 characters with no control character", () => {
    expect(isLabel("claude:needs-human")).toBe(true);
    expect(isLabel("x".repeat(50))).toBe(true);
    for (const bad of ["", "x".repeat(51), "a\nb", "tab\there", 3])
      expect(isLabel(bad), JSON.stringify(bad)).toBe(false);
    expect(labelList("bug, help wanted ,")).toEqual(["bug", "help wanted"]);
    expect(labelList(["a", " b "])).toEqual(["a", "b"]);
    expect(() => labelList(Array.from({ length: 21 }, (_, i) => `l${i}`))).toThrow(/at most 20/);
    expect(() => labelList(["ok", "bad\u0001"])).toThrow(ValidationError);
  });

  it("reads a positive id up to 10^12 from a number or digits, and bounded text", () => {
    expect([positiveId(42, "run_id"), positiveId("42", "run_id")]).toEqual([42, 42]);
    for (const bad of [0, -1, 1.5, "4x", "", null, 10 ** 12 + 1]) {
      expect(() => positiveId(bad, "run_id"), String(bad)).toThrow(ValidationError);
    }
    try {
      positiveId("nope", "run_id");
    } catch (e) {
      expect([(e as ValidationError).field, (e as Error).message]).toEqual(["run_id", "run_id must be a number"]);
    }
    expect(boundedText("  hi  ", "title", 1, 10)).toBe("hi");
    expect(() => boundedText("   ", "title", 1, 10)).toThrow("title must be 1-10 characters");
  });
});
