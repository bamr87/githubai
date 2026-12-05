import { describe, expect, it } from "vitest";
import { CAPS, DEFAULT_POLICY, PolicySchema, policyOf } from "../src/policy";

describe("policy", () => {
  it("has valid defaults matching the rebuild plan", () => {
    expect(PolicySchema.parse(DEFAULT_POLICY)).toEqual(DEFAULT_POLICY);
    expect(DEFAULT_POLICY.gate.labels).toEqual([]);
    expect(DEFAULT_POLICY.gate.hold_labels).toEqual(["do-not-merge", "blocked", "claude:needs-human"]);
    expect(DEFAULT_POLICY.trust.bots).toEqual(["dependabot[bot]", "renovate[bot]"]);
    expect(DEFAULT_POLICY.markers.namespace).toBe("githubai");
    expect(DEFAULT_POLICY.standing.enabled).toBe(false);
    expect(DEFAULT_POLICY.caps).toEqual({ plan_ops: 50, hourly_ops: 200, plan_ttl_s: 900 });
    expect(Object.keys(DEFAULT_POLICY)).not.toContain("merge");
    expect(Object.keys(DEFAULT_POLICY)).not.toContain("close");
  });

  it("only ever adds gated paths, so a policy file cannot open the gate", () => {
    const p = policyOf({ gate: { paths: ["(^|/)infra/"] } });
    expect(p.gate.paths).toEqual([...DEFAULT_POLICY.gate.paths, "(^|/)infra/"]);
    expect(policyOf({ gate: { paths: [] } }).gate.paths).toEqual(DEFAULT_POLICY.gate.paths);
  });

  it("replaces other lists and merges sections key by key", () => {
    const p = policyOf({ gate: { labels: ["needs-review"] }, prs: { batch_min_repos: 3 } });
    expect(p.gate.labels).toEqual(["needs-review"]);
    expect(p.gate.hold_labels).toEqual(DEFAULT_POLICY.gate.hold_labels);
    expect(p.prs.batch_min_repos).toBe(3);
    expect(p.prs.ttl_s).toBe(DEFAULT_POLICY.prs.ttl_s);
  });

  it("refuses caps above the constitution's ceilings", () => {
    expect(() => policyOf({ caps: { plan_ops: CAPS.planOps + 1 } })).toThrow();
    expect(() => policyOf({ caps: { hourly_ops: CAPS.hourlyOps + 1 } })).toThrow();
    expect(() => policyOf({ caps: { plan_ttl_s: CAPS.planTtlS + 1 } })).toThrow();
    expect(policyOf({ caps: { plan_ops: 10 } }).caps.plan_ops).toBe(10);
  });

  it("does not mutate its base", () => {
    const before = JSON.stringify(DEFAULT_POLICY);
    policyOf({ gate: { paths: ["x"], labels: ["y"] } });
    expect(JSON.stringify(DEFAULT_POLICY)).toBe(before);
  });
});
