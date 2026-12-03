/**
 * The lane dispatch denylist (constitution I7): the implement and auto-merge lanes are never dispatched directly,
 * by file name, by a caller's `uses:` or by a `repository_dispatch` type, and the lanes' own files in this
 * repository and its templates are all on it.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  isLaneDispatch,
  isLaneUses,
  isLaneWorkflowFile,
  LANE_DISPATCH_TYPES,
  LANE_WORKFLOW_FILES,
  laneRefusal,
  laneRerunNote,
  laneRerunRefusal,
  laneUsesIn,
} from "../src";

const ROOT = new URL("../../../", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, ROOT), "utf8");

describe("the lane denylist", () => {
  it("refuses the lanes by file name, path or ref, in any case", () => {
    for (const path of [
      "claude-implement.yml",
      ".github/workflows/claude-auto-merge.yml",
      ".github/workflows/Claude-Implement.YAML",
      "claude-implement.yml@main",
    ]) {
      expect(isLaneWorkflowFile(path), path).toBe(true);
      expect(isLaneDispatch({ kind: "workflow_dispatch", path }), path).toBe(true);
    }
    for (const path of ["claude-review.yml", "claude-triage.yml", "ci.yml", "not-claude-implement.yml", null]) {
      expect(isLaneWorkflowFile(path), String(path)).toBe(false);
    }
    expect([...LANE_WORKFLOW_FILES]).toEqual(["claude-implement.yml", "claude-auto-merge.yml"]);
  });

  it("refuses a caller whose uses: calls a lane, from githubai, a fork or a local path", () => {
    for (const ref of [
      "bamr87/githubai/.github/workflows/claude-implement.yml@main",
      "BAMR87/GitHubAI/.github/workflows/claude-auto-merge.yml@v0.8.0",
      "someone/githubai-fork/.github/workflows/claude-implement.yaml@abc123",
      "./.github/workflows/claude-auto-merge.yml",
    ]) {
      expect(isLaneUses(ref), ref).toBe(true);
    }
    for (const ref of [
      "bamr87/githubai/.github/workflows/claude-review.yml@main",
      "actions/checkout@v4",
      "bamr87/githubai/.github/workflows/claude-implement.yml.bak@main",
    ]) {
      expect(isLaneUses(ref), ref).toBe(false);
    }
    const source = [
      "name: Build it",
      "on: { workflow_dispatch: {} }",
      "jobs:",
      "  go:",
      '    uses: "bamr87/githubai/.github/workflows/claude-implement.yml@main"',
      "    secrets: inherit",
    ].join("\n");
    expect(laneUsesIn(source)).toEqual(["bamr87/githubai/.github/workflows/claude-implement.yml@main"]);
    expect(isLaneDispatch({ kind: "workflow_dispatch", path: ".github/workflows/build-it.yml", source })).toBe(true);
    expect(laneRefusal({ kind: "workflow_dispatch", path: "build-it.yml", source })).toContain("kill switch");
  });

  it("still finds a lane call in a file YAML cannot read, and ignores steps that are not lanes", () => {
    const broken =
      "jobs:\n  go:\n    uses: bamr87/githubai/.github/workflows/claude-auto-merge.yml@main\n  : [unclosed";
    expect(laneUsesIn(broken)).toEqual(["bamr87/githubai/.github/workflows/claude-auto-merge.yml@main"]);
    const steps = "jobs:\n  t:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n";
    expect(laneUsesIn(steps)).toEqual([]);
    expect(isLaneDispatch({ kind: "workflow_dispatch", path: "ci.yml", source: steps })).toBe(false);
  });

  it("refuses the lane repository_dispatch types and nothing else", () => {
    for (const type of LANE_DISPATCH_TYPES)
      expect(isLaneDispatch({ kind: "repository_dispatch", event_type: type })).toBe(true);
    expect(isLaneDispatch({ kind: "repository_dispatch", event_type: "GitHubAI-Implement" })).toBe(true);
    for (const type of ["githubai-triage", "githubai-review", "deploy"]) {
      expect(isLaneDispatch({ kind: "repository_dispatch", event_type: type }), type).toBe(false);
    }
  });

  it("refuses re-running a lane run that was dispatched directly, and allows one its label started", () => {
    expect(laneRerunRefusal({ path: ".github/workflows/claude-implement.yml", event: "workflow_dispatch" })).toContain(
      "directly",
    );
    expect(
      laneRerunRefusal({ path: ".github/workflows/claude-dispatch.yml", event: "repository_dispatch" }),
    ).not.toBeNull();
    expect(laneRerunRefusal({ path: ".github/workflows/claude-implement.yml", event: "issues" })).toBeNull();
    expect(laneRerunRefusal({ path: ".github/workflows/ci.yml", event: "workflow_dispatch" })).toBeNull();
  });

  it("refuses re-running a renamed caller of a lane, read at the run's head commit", () => {
    const caller = { path: ".github/workflows/ai-implement.yml", event: "workflow_dispatch" };
    const source = read("template/workflows/claude-implement.yml");
    expect(laneRerunRefusal({ ...caller, source })).toMatch(/ai-implement\.yml, which calls a Claude lane/);
    expect(laneRerunRefusal({ ...caller, event: "repository_dispatch", source })).not.toBeNull();
    // A caller its label started re-runs under the kill switch, whatever it calls.
    expect(laneRerunRefusal({ ...caller, event: "issues", source })).toBeNull();
    expect(laneRerunRefusal({ ...caller, source: "jobs:\n  t:\n    runs-on: ubuntu-latest\n" })).toBeNull();
    expect(laneRerunNote({ ...caller, source })).toBeNull();
  });

  it("when the source cannot be read, refuses a claude-* file and allows any other with the reason", () => {
    const review = { path: ".github/workflows/claude-review.yml", event: "workflow_dispatch", source: null };
    expect(laneRerunRefusal(review)).toMatch(/could not be read .* its name is a lane's/);
    expect(laneRerunNote(review)).toBeNull();
    const other = { path: ".github/workflows/ai-implement.yml", event: "workflow_dispatch", source: null };
    expect(laneRerunRefusal(other)).toBeNull();
    expect(laneRerunNote(other)).toMatch(/ai-implement\.yml could not be read .* the re-run is allowed/);
    expect(laneRerunNote({ ...other, event: "push" })).toBeNull();
  });

  it("covers every lane caller githubai installs and its own reusable lanes", () => {
    for (const file of LANE_WORKFLOW_FILES) {
      expect(
        isLaneDispatch({
          kind: "workflow_dispatch",
          path: `template/workflows/${file}`,
          source: read(`template/workflows/${file}`),
        }),
      ).toBe(true);
      expect(
        isLaneDispatch({
          kind: "workflow_dispatch",
          path: `.github/workflows/${file}`,
          source: read(`.github/workflows/${file}`),
        }),
      ).toBe(true);
    }
    const dispatcher = read("template/workflows/claude-dispatch.yml");
    expect(laneUsesIn(dispatcher).sort()).toEqual([
      "bamr87/githubai/.github/workflows/claude-auto-merge.yml@main",
      "bamr87/githubai/.github/workflows/claude-implement.yml@main",
    ]);
    expect(
      isLaneDispatch({
        kind: "workflow_dispatch",
        path: "claude-review.yml",
        source: read("template/workflows/claude-review.yml"),
      }),
    ).toBe(false);
  });
});
