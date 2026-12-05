#!/usr/bin/env python3
"""
gen_hub_parity.py — write the hub-parity fixtures for packages/engine.

githubai's PR queue (packages/engine/src/prs/) is a TypeScript port of the bamr87 hub's
Python: tools/fleetcore/prqueue.py, tools/fleetcore/prdecide.py, tools/check_rollup.py and
the live gate of tools/weekly/closeout.py. This script imports those modules from a hub
checkout, runs them over the inputs of the hub's own tests (tools/test_fleetcore_prqueue.py,
tools/test_fleetcore_prdecide.py, tools/test_check_rollup.py, tools/test_weekly_dispositions.py,
imported for their helpers so the inputs are the hub's, byte for byte) under the hub's test
configuration, and writes what the hub answered to:

  packages/engine/test/fixtures/hub-parity/
    check_rollup/*.json   current, verdict, corrected_state, checks_green
    prqueue/*.json        checks, tasks, triage, gate, rows, readiness, settle, build, applies
    hub-policy.json       the hub's test configuration as a githubai Policy document
    SOURCE.json           the hub commit, the source files read, the cases left out and why

packages/engine/test/prs.parity.test.ts runs the engine over the same inputs under that policy
and compares, after the renames packages/CONTRACTS.md documents (`amr` -> `maintainer`, `loop`
-> `author` for a conflict, `agent` for a cancelled run to re-run and `ci` for every other wait,
`needs-amr` -> `gate-label`, `fleet:` markers -> `githubai:`), its one departure (requested
changes with nothing failing are the author's) and the prose normalisation the test lists (the
hub's constitution section references, commands and names). The fixtures stay the hub's own
answers: every rename is applied by the test, never written here.

The hub is read, never written: no file under it changes and no bytecode is written
(`sys.dont_write_bytecode`). Its only git calls are `rev-parse` and `status`.

Usage:
  python3 tools/gen_hub_parity.py --hub PATH           write the fixtures
  python3 tools/gen_hub_parity.py --hub PATH --check   exit 1 when the fixtures on disk differ

The hub is found by --hub, then $GITHUBAI_HUB, then the superproject when this repository is
the hub's projects/githubai submodule.
"""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
from pathlib import Path
from typing import Any, Callable

sys.dont_write_bytecode = True

REPO = Path(__file__).resolve().parents[1]
OUT = REPO / "packages" / "engine" / "test" / "fixtures" / "hub-parity"
SCHEMA = "githubai.hub-parity/v1"
GENERATOR_VERSION = 1
SOURCES = (
    "tools/fleetcore/prqueue.py",
    "tools/fleetcore/prdecide.py",
    "tools/check_rollup.py",
    "tools/weekly/closeout.py",
    "tools/test_fleetcore_prqueue.py",
    "tools/test_fleetcore_prdecide.py",
    "tools/test_check_rollup.py",
    "tools/test_weekly_dispositions.py",
)
#: Hub action ids githubai spells differently (packages/CONTRACTS.md "Renames from the hub").
ACTION_RENAMES = {"needs-amr": "gate-label"}
#: Hub actions githubai does not build (merge and close are never queue actions there).
NOT_BUILT = ("merge", "close")


#: What SOURCE.json says about the inputs, what was changed in them and what was left out.
INPUTS = (
    "the cases of the hub's tools/test_fleetcore_prqueue.py, tools/test_fleetcore_prdecide.py (QueueTests, "
    "StandingTests), tools/test_check_rollup.py and tools/test_weekly_dispositions.py (Trust, Gate), built with "
    "their own helpers, plus a few cases on branches those tests leave implicit"
)
INPUT_CHANGES = (
    "detail.trace is removed from every detail: githubai's readiness has no governance-trace item "
    "(rebuild plan § 3)",
    "hub-policy.json states the hub's test configuration (FLEET in tools/test_fleetcore_prqueue.py) as a githubai "
    "Policy; gate_verdict.json states the close-out tests' configurations the same way under `policies`",
)
NOT_PORTED = (
    "the merge and close actions and their switches (ActionTests.test_switches_default_off; PRD FR21: not built "
    "in 1.0)",
    "standing approval switched on (StandingTests: on, narrowing, the document's standing groups): pinned off by "
    "constitution I3",
    "plan_id (githubai's plan id covers more: engine/test/plan.test.ts)",
    "comment_body, prdecide ask/parse/answer and compact (P2 and P1)",
    "the hub's own fleet.yml block (HubConfigTests)",
    "dispose_pr, dispose_issue and the close-out report (the weekly routine is the hub's)",
)


def find_hub(arg: str | None) -> Path:
    for candidate in (arg, os.environ.get("GITHUBAI_HUB")):
        if candidate:
            return Path(candidate).expanduser().resolve()
    parent = REPO.parents[1]
    if (parent / "tools" / "fleetcore" / "prqueue.py").is_file():
        return parent
    sys.exit("gen_hub_parity: name the hub checkout with --hub PATH or $GITHUBAI_HUB")


def git(hub: Path, *args: str) -> str:
    return subprocess.run(["git", "-C", str(hub), *args], check=True, capture_output=True, text=True).stdout.strip()


class Hub:
    """The hub's modules and test helpers, imported from its checkout."""

    def __init__(self, root: Path):
        for path in (root, root / "tools"):
            if str(path) not in sys.path:
                sys.path.insert(0, str(path))
        import check_rollup as cr  # noqa: E402  (tools/ on the path, as the hub's tests import it)
        import test_check_rollup as tcr  # noqa: E402
        import test_fleetcore_prdecide as tpd  # noqa: E402
        import test_fleetcore_prqueue as tpq  # noqa: E402
        import test_weekly_dispositions as twd  # noqa: E402
        from tools.weekly import closeout  # noqa: E402

        self.cr, self.closeout = cr, closeout
        self.tpq, self.tpd, self.tcr, self.twd = tpq, tpd, tcr, twd
        self.pq, self.pd = tpq.pq, tpd.pd


# --------------------------------------------------------------------------------------------- #
# The hub's configuration as a githubai Policy
# --------------------------------------------------------------------------------------------- #
def policy_for(h: Hub, fleet: dict, extra_gate_labels: tuple[str, ...] = ()) -> dict:
    """The githubai Policy that states the rules `prqueue.config(fleet)` and the close-out apply."""
    cfg = h.pq.config(fleet)
    co, tr = cfg["closeout"], cfg["trust"]
    return {
        "schema": "githubai.policy/v1",
        "markers": {"namespace": "githubai", "maintainer_names": ["Amr"]},
        "gate": {
            "labels": [*h.closeout.GATE_LABELS["gate"], *extra_gate_labels],
            "hold_labels": list(h.closeout.GATE_LABELS["hold"]),
            "paths": list(co["gate_paths"]),
            "repo_paths": {str(k): list(v) for k, v in co["repo_gate_paths"].items()},
            "release_heads": list(co["release_heads"]),
            "never_merge": list(co["never_merge"]),
        },
        "readiness": {
            "hold_labels": list(h.pq.HOLD_LABELS),
            "reviewed_loops": [{"head_prefix": p, "label": label, "why": why} for p, label, why in h.pq.REVIEWED_LOOPS],
        },
        "trust": {
            "people": sorted(tr["people"]),
            "bots": sorted(tr["bots"] - tr["dependabot"]),
            "dependabot": sorted(tr["dependabot"]),
        },
        "prs": {
            "ttl_s": cfg["ttl_s"],
            "budget_s": cfg["budget_s"],
            "detail_batch": cfg["detail_batch"],
            "concurrency": cfg["concurrency"],
            "batch_min_repos": cfg["batch_min_repos"],
            "draft_stale_days": int(co["draft_stale_days"]),
            "rerun_wait_s": cfg["rerun_wait_s"],
            "harness_paths": list(cfg["harness_paths"]),
            "harness_heads": [h.pq.HARNESS_HEADS.pattern],
        },
        "standing": {
            "enabled": False,
            "actions": [ACTION_RENAMES.get(a, a) for a in cfg["standing"]["actions"]],
            "per_hour": cfg["standing"]["per_hour"],
        },
        "caps": {"plan_ops": cfg["max_targets"], "hourly_ops": 200, "plan_ttl_s": 900},
    }


# --------------------------------------------------------------------------------------------- #
# Cases
# --------------------------------------------------------------------------------------------- #
def jsonable(value: Any) -> Any:
    if isinstance(value, dict):
        return {str(k): jsonable(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [jsonable(v) for v in value]
    if isinstance(value, (set, frozenset)):
        return sorted(jsonable(v) for v in value)
    return value


class Cases:
    def __init__(self) -> None:
        self.items: list[dict] = []

    def add(self, name: str, fn: str, args: dict, out: Any, **extra: Any) -> None:
        self.items.append({"name": name, "fn": fn, "args": jsonable(args), "out": jsonable(out), **extra})


def no_trace(d: dict) -> dict:
    """A detail without the governance trace: githubai's readiness has no trace item (rebuild plan § 3)."""
    d = dict(d)
    d.pop("trace", None)
    return d


def check_rollup_cases(h: Hub) -> dict[str, list[dict]]:
    t, cr = h.tcr, h.cr
    T0, T1, T2 = t.T0, t.T1, t.T2
    flat, nested = t.flat, t.nested
    cur = Cases()

    def current(name: str, rows: list) -> None:
        keep, aside = cr.current(rows)
        idx = lambda found: [i for i, r in enumerate(rows) if any(r is x for x in found)]  # noqa: E731
        cur.add(name, "current", {"rows": rows}, {"keep": idx(keep), "aside": idx(aside)})

    for make in (flat, nested):
        current(
            f"a cancelled run a later run superseded is set aside ({make.__name__})",
            [make("CANCELLED", T0), make("SUCCESS", T1)],
        )
    current(
        "the latest run of a check is never set aside",
        [flat("CANCELLED", T0), flat("CANCELLED", T1), flat("CANCELLED", T2)],
    )
    current("a lone cancelled run stays", [flat("CANCELLED", T0)])
    for conclusion in ("FAILURE", "TIMED_OUT", "STARTUP_FAILURE", "ACTION_REQUIRED", "SKIPPED", "SUCCESS"):
        current(f"only a cancellation is set aside ({conclusion})", [flat(conclusion, T0), flat("SUCCESS", T1)])
    for label, other in (
        ("another name", flat("SUCCESS", T1, name="build")),
        ("another workflow", flat("SUCCESS", T1, workflow="CI")),
    ):
        current(f"a check is its workflow and its name ({label})", [flat("CANCELLED", T0), other])
    current(
        "a check run no workflow made is judged as it stands",
        [flat("CANCELLED", T0, workflow=""), flat("SUCCESS", T1, workflow="")],
    )
    current(
        "a third-party app's check run is judged as it stands",
        [
            {
                "__typename": "CheckRun",
                "name": "x",
                "status": "COMPLETED",
                "conclusion": c,
                "startedAt": s,
                "completedAt": s,
                "checkSuite": {"workflowRun": None},
            }
            for c, s in (("CANCELLED", T0), ("SUCCESS", T1))
        ],
    )
    cancelled = flat("CANCELLED", T0, "2026-11-14T05:31:39Z")
    current(
        "runs that started in the same second are ordered by their end",
        [flat("SUCCESS", T0, "2026-11-14T05:32:07Z"), cancelled],
    )
    current("a tie on both stamps proves nothing", [cancelled, flat("SUCCESS", T0, "2026-11-14T05:31:39Z")])
    running = flat(None, T0, None, status="IN_PROGRESS")
    running["completedAt"] = None
    current("a run still going ends after it", [cancelled, running])
    current(
        "a run that has not started is later",
        [flat("CANCELLED", T0), {**flat(None, T0, status="QUEUED"), "startedAt": None, "completedAt": None}],
    )
    for bad in (None, "", "yesterday", 17):
        current(
            f"an unreadable later start is not later ({bad!r})",
            [flat("CANCELLED", T0), {**flat("SUCCESS", T1), "startedAt": bad}],
        )
        current(
            f"an unreadable cancelled start keeps it ({bad!r})",
            [{**flat("CANCELLED", T0), "startedAt": bad}, flat("SUCCESS", T1)],
        )
    status = {"__typename": "StatusContext", "context": "ci/x", "state": "FAILURE"}
    flattened = {"context": "ci/y", "state": "SUCCESS"}
    current(
        "status contexts and junk pass through",
        [status, flattened, flat("CANCELLED", T0), flat("SUCCESS", T1), "junk", None, 3],
    )
    current("no rows", [])

    ver = Cases()
    ok = flat("SUCCESS", T1)
    ver.add(
        "success, skipped and neutral",
        "verdict",
        {"rows": [ok, flat("SKIPPED", T1, name="b"), flat("NEUTRAL", T1, name="c")]},
        cr.verdict([ok, flat("SKIPPED", T1, name="b"), flat("NEUTRAL", T1, name="c")]),
    )
    for name, rows in (
        ("a run in progress", [ok, flat(None, T1, status="IN_PROGRESS", name="b")]),
        ("an expected status", [ok, {"__typename": "StatusContext", "context": "s", "state": "EXPECTED"}]),
    ):
        ver.add(name, "verdict", {"rows": rows}, cr.verdict(rows))
    for bad in ("FAILURE", "CANCELLED", "TIMED_OUT", "STALE", "", None):
        rows = [ok, flat(bad, T1, name="b")]
        ver.add(f"a check run concluded {bad!r}", "verdict", {"rows": rows}, cr.verdict(rows))
    for state in ("FAILURE", "ERROR", "", None):
        rows = [ok, {"__typename": "StatusContext", "context": "s", "state": state}]
        ver.add(f"a status in state {state!r}", "verdict", {"rows": rows}, cr.verdict(rows))
    ver.add("no rows", "verdict", {"rows": []}, cr.verdict([]))

    cor = Cases()

    def rollup(*nodes: dict, state: Any = "FAILURE", more: bool = False) -> dict:
        return {"state": state, "contexts": {"pageInfo": {"hasNextPage": more}, "nodes": list(nodes)}}

    c_n, p_n = nested("CANCELLED", T0), nested("SUCCESS", T1)
    run_n = {**nested(None, T1, status="IN_PROGRESS"), "completedAt": None}
    failed_elsewhere = nested("FAILURE", T1, name="build")
    for name, value in (
        ("a superseded cancellation is taken back", rollup(c_n, p_n)),
        ("an ERROR that was a superseded cancellation", rollup(c_n, p_n, state="ERROR")),
        ("a superseded cancellation with a run still going", rollup(c_n, run_n)),
        ("a failure elsewhere stays", rollup(c_n, p_n, failed_elsewhere)),
        ("an ERROR with a failure elsewhere stays", rollup(c_n, p_n, failed_elsewhere, state="ERROR")),
        ("a lone cancellation stays", rollup(c_n)),
        ("a second page", rollup(c_n, p_n, more=True)),
        ("no pageInfo", {"state": "FAILURE", "contexts": {"nodes": [c_n, p_n]}}),
        ("no contexts", {"state": "FAILURE"}),
        ("nodes not a list", {"state": "FAILURE", "contexts": {"pageInfo": {"hasNextPage": False}, "nodes": None}}),
        ("not a dict", None),
        ("an empty dict", {}),
    ):
        cor.add(name, "corrected_state", {"rollup": value}, cr.corrected_state(value))
    for state in ("SUCCESS", "PENDING", "EXPECTED", None):
        value = rollup(c_n, state=state)
        cor.add(f"it never turns {state!r} red", "corrected_state", {"rollup": value}, cr.corrected_state(value))

    green = Cases()
    cg = h.closeout.checks_green
    good = {"name": "ci", "status": "COMPLETED", "conclusion": "SUCCESS"}
    for name, value in (
        ("an empty rollup", []),
        ("no rollup", None),
        (
            "success, skipped and neutral",
            [
                {"name": "a", "status": "COMPLETED", "conclusion": "SUCCESS"},
                {"name": "b", "status": "COMPLETED", "conclusion": "SKIPPED"},
                {"name": "c", "status": "COMPLETED", "conclusion": "NEUTRAL"},
            ],
        ),
        ("only skipped", [{"name": "a", "status": "COMPLETED", "conclusion": "SKIPPED"}]),
        ("a pending status", [good, {"__typename": "StatusContext", "context": "ci/legacy", "state": "PENDING"}]),
    ):
        green.add(name, "checks_green", {"rollup": value}, cg(value))
    for bad in (
        {"status": "IN_PROGRESS", "conclusion": None},
        {"status": "COMPLETED", "conclusion": "FAILURE"},
        {"status": "COMPLETED", "conclusion": "CANCELLED"},
        {"status": "QUEUED"},
    ):
        green.add(f"alone: {bad}", "checks_green", {"rollup": [{"name": "x", **bad}]}, cg([{"name": "x", **bad}]))
    for bad in (
        {"status": "COMPLETED", "conclusion": "CANCELLED"},
        {"status": "COMPLETED", "conclusion": "TIMED_OUT"},
        {"status": "COMPLETED", "conclusion": "ACTION_REQUIRED"},
        {"status": "IN_PROGRESS"},
    ):
        green.add(
            f"beside a green check: {bad}",
            "checks_green",
            {"rollup": [good, {"name": "x", **bad}]},
            cg([good, {"name": "x", **bad}]),
        )
    superseded = [t.flat("CANCELLED", T0), t.flat("SUCCESS", T1)]
    green.add("a superseded cancellation", "checks_green", {"rollup": superseded}, cg(superseded))
    pq, tpq = h.pq, h.tpq
    failed_then_passed = pq.rollup_for_gate(
        pq.collapse_checks(
            [
                tpq.run("verify", "FAILURE", "2026-11-14T01:00:00Z", run_id=1),
                tpq.run("verify", "SUCCESS", "2026-11-14T02:00:00Z", run_id=2),
            ]
        )
    )
    green.add(
        "the gate never reads a failed-then-passed check as green",
        "checks_green",
        {"rollup": failed_then_passed},
        cg(failed_then_passed),
    )
    return {"current": cur.items, "verdict": ver.items, "corrected_state": cor.items, "checks_green": green.items}


def prqueue_cases(h: Hub) -> dict[str, list[dict]]:
    pq, pd, t, tpd = h.pq, h.pd, h.tpq, h.tpd
    CFG, NOW, run, rec = t.CFG, t.NOW, t.run, t.rec

    def det(**kw: Any) -> dict:
        return no_trace(t.detail(**kw))

    def full_row(r: dict, d: dict, heads: tuple = (), kinds: tuple = ()) -> dict:
        out = pq.row(r, d, CFG, NOW, set(heads), kinds)
        out["applies"] = [a for a in pq.ACTIONS if pq.applies(a, out, CFG)[0]]
        return out

    checks = Cases()

    def check(name: str, contexts: list, rollup: str | None = None) -> None:
        collapsed = pq.collapse_checks(contexts)
        checks.add(
            name,
            "checks",
            {"contexts": contexts, "rollup": rollup},
            {
                "collapsed": collapsed,
                "summary": pq.checks_summary(collapsed, rollup),
                "rollup_for_gate": pq.rollup_for_gate(collapsed),
            },
        )

    check(
        "cancelled then success is green",
        [
            run("verify", "CANCELLED", "2026-11-14T01:00:00Z", run_id=1),
            run("verify", "CANCELLED", "2026-11-14T01:01:00Z", run_id=2),
            run("verify", "SUCCESS", "2026-11-14T01:05:00Z", run_id=3),
        ],
        "FAILURE",
    )
    check(
        "an earlier failure still counts",
        [
            run("verify", "FAILURE", "2026-11-14T01:00:00Z", run_id=1),
            run("verify", "SUCCESS", "2026-11-14T02:00:00Z", run_id=2),
        ],
        "FAILURE",
    )
    check(
        "success then cancelled stays cancelled",
        [run("verify", "SUCCESS", "2026-11-14T01:00:00Z"), run("verify", "CANCELLED", "2026-11-14T02:00:00Z")],
    )
    check(
        "the same job name in two workflows is two checks",
        [
            run("build", "FAILURE", "2026-11-14T01:00:00Z", workflow="CI"),
            run("build", "SUCCESS", "2026-11-14T02:00:00Z", workflow="Docs"),
        ],
    )
    check(
        "status contexts and the gh shape",
        [
            {
                "__typename": "StatusContext",
                "context": "ci/legacy",
                "state": "PENDING",
                "createdAt": "2026-11-14T01:00:00Z",
            },
            {
                "name": "lint",
                "workflowName": "CI",
                "status": "IN_PROGRESS",
                "conclusion": "",
                "startedAt": "2026-11-14T01:00:00Z",
                "completedAt": "0001-01-01T00:00:00Z",
                "detailsUrl": "https://github.com/o/app/actions/runs/42/job/9",
            },
        ],
    )
    check("no checks", [])
    check("all skipped", [run("x", "SKIPPED", "2026-11-14T01:00:00Z")])
    own = {
        "__typename": "StatusContext",
        "context": pq.READINESS_CONTEXT,
        "state": "PENDING",
        "createdAt": "2026-11-14T02:00:00Z",
    }
    check(
        "the readiness report's own status is never one of the checks",
        [run("verify", "SUCCESS", "2026-11-14T01:00:00Z"), own],
        "PENDING",
    )

    tasks = Cases()
    body = t.ConsistencyTests.BODY
    for name, text in (
        ("the template's options are set aside", body),
        ("no checkbox", "no checkbox here"),
        ("no body", None),
        ("every box ticked", "- [x] done\n- [X] also done"),
        (
            "a CI claim and manual work",
            "- [x] Docs updated\n- [ ] **CI is green**\n- [ ] Manual check on a phone\n- [ ] Bug fix\n",
        ),
        ("two CI claims", "- [ ] Tests pass: not run; no code changed\n- [ ] CI is green (checks running).\n"),
    ):
        tasks.add(name, "tasks_of", {"body": text}, pq.tasks_of(text))
    for text in (
        "Manual tests pass on a phone",
        "Smoke checks pass on staging",
        "Tests pass locally on my mac",
        "Run the app: checks pass in a browser",
        "CI is green",
        "All checks pass",
        "Checks are green",
        "Tests pass",
    ):
        tasks.add(f"is a CI claim: {text}", "is_ci_claim", {"text": text}, pq.is_ci_claim(text))

    triage = Cases()
    tbody = (
        "**Next action:** Amr decides the guard policy, then merges.\nGated: it changes `.github/x`.\n"
        "Question: should it drop out? If yes: `gh pr merge 830 --repo bamr87/bamr87 --merge`.\n\n"
        "<sub>Triage by a Claude Code session.</sub>\n" + pq.TRIAGE_MARKER
    )
    for name, text in (
        ("the triage comment is a hint", tbody),
        ("no marker", "no marker here"),
        ("an agent's next action", "**Next action:** An agent fixes the failing checks.\n" + pq.TRIAGE_MARKER),
        (
            "a fenced command",
            "**Next action:** A loop re-runs it.\n```bash\ngh run rerun 1 --repo o/app\n```\n" + pq.TRIAGE_MARKER,
        ),
        ("the consistency comment", t.ConsistencyTests.TRIAGE),
    ):
        triage.add(name, "parse_triage", {"body": text}, pq.parse_triage(text))

    gate = Cases()
    gated_files = [{"path": ".github/workflows/ci.yml", "change": "MODIFIED"}]
    for name, r, d, kinds in (
        ("a docs change by a trusted author is ungated", rec(), det(), ()),
        ("a gated path", rec(), det(files=gated_files), ()),
        ("the gate label", rec(labels=["needs-amr"]), det(), ()),
        ("a never-merge repo", rec(repo="o/noagents"), det(), ()),
        ("an unread pull request", rec(), {}, ()),
        ("an incomplete file list", rec(), det(files_total=140), ()),
        (
            "the gate ignores a draft and red checks",
            rec(draft=True),
            det(contexts=[run("verify", "FAILURE", "2026-11-14T01:00:00Z")]),
            (),
        ),
        ("an untrusted author", rec(author="stranger"), det(), ()),
        (
            "a major Dependabot bump",
            rec(author="dependabot[bot]", bot=True, title="Bump rails from 7.1.0 to 8.0.1"),
            det(),
            (),
        ),
        (
            "a minor Dependabot bump",
            rec(author="dependabot[bot]", bot=True, title="Bump rails from 7.1.0 to 7.1.1"),
            det(),
            (),
        ),
        ("a release head", rec(head="release-please--branches--main", title="chore: release 1.2.0"), det(), ()),
        ("a ratification the reader classified", rec(), det(), ("ratification",)),
    ):
        gate.add(name, "gate_of", {"rec": r, "detail": d, "index_kinds": list(kinds)}, pq.gate_of(r, d, CFG, kinds))
    squash = det(repo={"merge_commit": False, "squash": True, "private": False, "default_branch": "main"})
    for name, d in (
        ("merge commits allowed", det()),
        ("a squash-only repo", squash),
        ("a private repo", det(repo={"merge_commit": True, "private": True, "default_branch": "main"})),
        ("not the default branch", det(repo={"merge_commit": True, "private": False, "default_branch": "trunk"})),
        ("unread", {}),
    ):
        collapsed = pq.collapse_checks(d.get("contexts")) if d.get("read") else []
        gate.add(
            f"agent merge: {name}",
            "agent_merge_of",
            {"rec": rec(), "detail": d},
            pq.agent_merge_of(rec(), d, CFG, collapsed),
        )
    for name, facts in (
        ("squash only", squash["repo"]),
        ("merge commits", det()["repo"]),
        ("nothing read", {}),
        ("rebase only", {"merge_commit": False, "squash": False, "rebase": True}),
    ):
        gate.add(f"merge method: {name}", "merge_method", {"repo": facts}, pq.merge_method(facts))

    rows = Cases()

    def add_row(name: str, r: dict, d: dict, heads: tuple = (), kinds: tuple = ()) -> None:
        rows.add(
            name,
            "row",
            {"rec": r, "detail": d, "batch_heads": list(heads), "index_kinds": list(kinds)},
            full_row(r, d, heads, kinds),
        )

    # NextTests
    add_row("unread: a machine reads it", rec(), {})
    add_row("a green draft", rec(draft=True), det())
    add_row("a stale draft", rec(draft=True, updated_at="2026-10-01T00:00:00Z"), det())
    add_row("a conflict", rec(), det(mergeable="CONFLICTING"))
    add_row("a failing check", rec(), det(contexts=[run("v", "FAILURE", "2026-11-14T01:00:00Z")]))
    add_row("a cancelled check", rec(), det(contexts=[run("v", "CANCELLED", "2026-11-14T01:00:00Z")]))
    add_row("behind its base", rec(), det(merge_state="BEHIND"))
    add_row("changes requested", rec(), det(review="CHANGES_REQUESTED"))
    add_row("gated by its label", rec(labels=["needs-amr"]), det())
    add_row("ungated, green, merge commits allowed", rec(), det())
    add_row(
        "a GitHub Actions pull request CI never ran on", rec(author="app/github-actions", bot=True), det(contexts=[])
    )
    add_row("an action-required run", rec(), det(contexts=[run("v", "ACTION_REQUIRED", "2026-11-14T01:00:00Z")]))
    add_row("a running check", rec(), det(contexts=[run("v", None, "2026-11-14T01:00:00Z", status="IN_PROGRESS")]))
    add_row("blocked by branch protection", rec(), det(merge_state="BLOCKED"))
    add_row("an unknown merge state", rec(), det(merge_state="UNKNOWN"))
    add_row("no check, ungated", rec(), det(contexts=[]))
    add_row(
        "a draft with a failing check", rec(draft=True), det(contexts=[run("v", "FAILURE", "2026-11-14T01:00:00Z")])
    )
    add_row(
        "a draft in progress",
        rec(draft=True),
        det(contexts=[run("v", None, "2026-11-14T01:00:00Z", status="IN_PROGRESS")]),
    )
    add_row("a batch member", rec(head="chore/agent-context-kit"), det(), heads=("chore/agent-context-kit",))
    add_row("a ratification", rec(), det(), kinds=("ratification",))
    # BuildTests and ConsistencyTests
    add_row("the triage hint never changes the verdict", rec(), det(triage={"body": tbody, "url": "u"}))
    gated_unlabelled = det(files=gated_files, repo={"merge_commit": True, "gate_label": False})
    add_row("gated, the repo has no gate label", rec(), gated_unlabelled)
    add_row("gated and labelled", rec(labels=["needs-amr"]), gated_unlabelled)
    add_row("ungated: no label needed", rec(), det())
    written = {"body": t.ConsistencyTests.TRIAGE, "updated_at": "2026-11-14T02:00:00Z"}
    add_row("a current comment", rec(draft=True), det(triage=written, head_at="2026-11-13T00:00:00Z"))
    add_row("a stale comment", rec(), det(triage=written, head_at="2026-11-15T00:00:00Z", mergeable="CONFLICTING"))
    fixed = {
        "body": "**Next action:** An agent fixes the failing checks.\n" + pq.TRIAGE_MARKER,
        "updated_at": "2026-11-14T02:00:00Z",
    }
    add_row("a comment that says fix what passes", rec(), det(triage=fixed))
    add_row("open tasks while green", rec(), det(tasks=pq.tasks_of(body)))
    add_row(
        "open tasks while red",
        rec(),
        det(tasks=pq.tasks_of(body), contexts=[run("verify", "FAILURE", "2026-11-14T01:00:00Z")]),
    )
    # prdecide QueueTests
    decision = tpd.decision
    add_row(
        "an open question waits before anything else",
        rec(),
        det(decisions=[decision()], contexts=[run("verify", "FAILURE", "2026-11-14T01:00:00Z")]),
    )
    answered = pd.parse(pd.answer_body(tpd.asked(), "A", None, "the maintainer", "2026-11-16"))
    add_row("an answered question stops nothing", rec(), det(decisions=[answered]))
    add_row("two open questions", rec(), det(decisions=[decision(), decision(id="second", question="Another?")]))
    for title in ("[WIP] fix the fixture tests", "feat: sandbox check (draft, step 1)"):
        add_row(f"an unfinished draft: {title}", rec(draft=True, title=title), det())
    add_row(
        "a draft with unticked tasks",
        rec(draft=True),
        det(tasks={"total": 3, "done": 1, "open": 2, "options": 0, "items": ["a", "b"]}),
    )

    ready = Cases()
    G = [{"path": ".github/workflows/ci.yml", "change": "MODIFIED"}]

    def add_ready(name: str, r: dict | None = None, d: dict | None = None) -> None:
        r, d = r or rec(), d if d is not None else det()
        ready.add(name, "row", {"rec": r, "detail": d, "batch_heads": [], "index_kinds": []}, full_row(r, d))

    add_ready("an ungated green pull request is ready for an agent")
    add_ready("the gate is held and never work", rec(labels=["needs-amr"]), det(files=G))
    add_ready("gated without its label", rec(), det(files=G, repo={"merge_commit": True, "gate_label": False}))
    add_ready("a failing check is an agent's work", d=det(contexts=[run("verify", "FAILURE", "2026-11-14T01:00:00Z")]))
    add_ready(
        "a running check waits", d=det(contexts=[run("verify", None, "2026-11-14T01:00:00Z", status="IN_PROGRESS")])
    )
    add_ready("no check ran", d=det(contexts=[]))
    add_ready("a conflict", d=det(mergeable="CONFLICTING"))
    add_ready("an unknown merge state", d=det(mergeable="UNKNOWN"))
    add_ready("a draft", rec(draft=True))
    add_ready("a repo hold label", rec(labels=["needs-human"]))
    add_ready(
        "a squash-only repo",
        d=det(
            repo={"merge_commit": False, "squash": True, "rebase": False, "private": False, "default_branch": "main"}
        ),
    )
    add_ready("open review threads", d=det(unresolved_threads=2))
    add_ready("an unticked manual check", d=det(tasks={"total": 3, "done": 2, "open": 1, "items": ["Manual check"]}))
    add_ready("a human-review label", rec(labels=["human-review"]))
    add_ready(
        "an evolution-loop pull request", rec(head="ai-evolution/20261130-1", labels=["ai-evolution", "automation"])
    )
    add_ready("an evolution-loop head alone", rec(head="ai-evolution/20261130-1"))
    add_ready("a bot's pull request", rec(author="dependabot", bot=True))
    tbody2 = "- [x] Docs updated\n- [ ] **CI is green**\n- [ ] Manual check on a phone\n- [ ] Bug fix\n"
    add_ready("a CI claim proven by green checks", d=det(tasks=pq.tasks_of(tbody2)))
    add_ready(
        "a CI claim while red",
        d=det(tasks=pq.tasks_of(tbody2), contexts=[run("verify", "FAILURE", "2026-11-14T01:00:00Z")]),
    )
    add_ready(
        "an unticked template option is not work", d=det(tasks=pq.tasks_of("- [x] Docs updated\n- [ ] Bug fix\n"))
    )
    add_ready("only a CI claim", d=det(tasks=pq.tasks_of("- [x] Docs updated\n- [ ] **CI is green**: tests, lint\n")))
    add_ready(
        "a cached task list read before ci_items",
        d=det(
            tasks={
                "total": 2,
                "done": 1,
                "open": 1,
                "options": 0,
                "items": ["CI is green (checks running)."],
                "ci_open": True,
            }
        ),
    )
    for text in (
        "Manual tests pass on a phone",
        "Smoke checks pass on staging",
        "Tests pass locally on my mac",
        "Run the app: checks pass in a browser",
    ):
        add_ready(f"stays the author's: {text}", d=det(tasks=pq.tasks_of(f"- [ ] {text}\n")))
    add_ready(
        "skipped checks prove nothing",
        d=det(
            tasks=pq.tasks_of("- [ ] **CI is green**\n"), contexts=[run("verify", "SKIPPED", "2026-11-14T01:00:00Z")]
        ),
    )
    add_ready(
        "open ones past the first five",
        d=det(
            tasks={
                "total": 6,
                "done": 0,
                "open": 6,
                "options": 0,
                "ci_items": 5,
                "ci_open": True,
                "items": ["CI is green", "Tests pass", "Checks pass", "CI passes", "All checks pass"],
            }
        ),
    )
    add_ready("changes requested", d=det(review="CHANGES_REQUESTED"))
    add_ready("a required review", d=det(review="REVIEW_REQUIRED"))
    add_ready("approved", d=det(review="APPROVED"))
    add_ready(
        "a false red",
        d=det(
            contexts=[
                run("verify", "CANCELLED", "2026-11-14T01:00:00Z", run_id=1),
                run("verify", "SUCCESS", "2026-11-14T01:05:00Z", run_id=2),
            ],
            rollup="FAILURE",
        ),
    )
    add_ready("behind its base", d=det(merge_state="BEHIND"))

    settle = Cases()
    merge = {"who": "agent", "action": "merge it", "act": "merge", "why": "ok"}
    for name, r in (
        (
            "waits on a wait item",
            {
                "key": "o/app#7",
                "next": merge,
                "readiness": {
                    "verdict": "waiting",
                    "merge": "agent",
                    "items": [{"key": "base", "state": "wait", "text": "GitHub has not yet said whether it merges"}],
                },
            },
        ),
        ("never merges unchecked", {"key": "o/app#7", "next": merge}),
        (
            "only an agent's merge is settled",
            {"next": {"who": "amr", "action": "review and merge it", "act": "merge", "why": "gated"}, "readiness": {}},
        ),
        ("ready for an agent", {"next": merge, "readiness": {"verdict": "ready", "merge": "agent", "items": []}}),
        (
            "held for the maintainer",
            {
                "next": merge,
                "readiness": {
                    "verdict": "ready",
                    "merge": "maintainer",
                    "items": [
                        {
                            "key": "hold",
                            "state": "held",
                            "text": "carries the needs-human label: a person decides",
                            "who": "amr",
                        }
                    ],
                },
            },
        ),
        (
            "a todo with an act",
            {
                "next": merge,
                "readiness": {
                    "verdict": "not-ready",
                    "merge": "agent",
                    "items": [{"key": "label", "state": "todo", "text": "gated", "who": "agent", "act": "needs-amr"}],
                },
            },
        ),
    ):
        settle.add(name, "settle_next", {"row": r}, pq.settle_next(r))

    build = Cases()

    def add_build(name: str, records: list, details: dict, kinds: dict | None = None) -> None:
        build.add(
            name,
            "build",
            {"records": records, "details": details, "index_kinds": kinds or {}},
            pq.build(records, details, CFG, NOW, kinds),
        )

    recs = [rec(id=f"PR_{i}", repo=f"o/r{i}", number=i + 1, head="chore/agent-context-kit") for i in range(3)]
    recs.append(
        rec(
            id="PR_d",
            repo="o/r9",
            number=9,
            author="dependabot[bot]",
            bot=True,
            head="dependabot/npm/x",
            title="Bump x from 1.2.0 to 1.2.1",
            labels=["security"],
        )
    )
    recs.append(rec(id="PR_e", repo="o/r8", number=9, head="dependabot/npm/x"))
    add_build(
        "batches, kinds and counts",
        recs,
        {r["id"]: det(files=[{"path": "CLAUDE.md", "change": "MODIFIED"}]) for r in recs[:3]},
    )
    add_build(
        "task flags and the counts",
        [rec(id="PR_1"), rec(id="PR_2", number=8)],
        {"PR_1": det(tasks=pq.tasks_of(body)), "PR_2": det()},
    )
    add_build(
        "unread waits and the counts add up",
        [rec(id="PR_1"), rec(id="PR_2", number=8, draft=True), rec(id="PR_3", number=9)],
        {"PR_1": det(), "PR_2": det()},
    )
    red = det(contexts=[run("build", "FAILURE", "2026-11-14T01:00:00Z", workflow="CI")])
    records = [
        rec(id="PR_1", number=1),
        rec(id="PR_2", number=2, draft=True),
        rec(id="PR_3", number=3),
        rec(id="PR_4", number=4),
        rec(id="PR_5", number=5),
        rec(id="PR_6", number=6),
        rec(id="PR_7", number=7, head="release-please--branches--main", title="chore: release 1.2.0"),
    ]
    add_build(
        "groups cover every row once and in order",
        records,
        {
            "PR_1": det(),
            "PR_2": det(),
            "PR_3": det(files=gated_files),
            "PR_4": red,
            "PR_5": red,
            "PR_6": det(decisions=[decision()]),
            "PR_7": det(),
        },
    )
    has = det(files=gated_files, repo={**t.detail()["repo"], "gate_label": True})
    lacks = det(files=gated_files, repo={**t.detail()["repo"], "gate_label": False})
    add_build(
        "hygiene names the label work and what blocks it",
        [rec(id="PR_1", number=1), rec(id="PR_2", number=2, repo="o/other")],
        {"PR_1": has, "PR_2": lacks},
    )
    add_build(
        "a stale comment is hygiene",
        [rec(id="PR_1", number=1)],
        {"PR_1": det(triage=written, head_at="2026-11-15T00:00:00Z", mergeable="CONFLICTING")},
    )
    add_build(
        "a ratification the reader classified", [rec(id="PR_1", number=1)], {"PR_1": det()}, {"PR_1": ["ratification"]}
    )
    add_build(
        "records without a repo or number are left out",
        [rec(id="PR_1", number=1), {"id": "PR_x"}, rec(id="PR_y", repo=None)],
        {"PR_1": det()},
    )
    add_build("nothing open", [], {})

    applies = Cases()
    for name, r, d, actions in (
        ("a never-merge repo", rec(repo="o/noagents"), det(), ("comment", "ready")),
        ("behind its base", rec(), det(merge_state="BEHIND"), ("update-branch",)),
        (
            "failing while unstable",
            rec(),
            det(merge_state="UNSTABLE", contexts=[run("ci", "FAILURE", "2026-11-14T01:00:00Z")]),
            ("update-branch", "rerun", "agent"),
        ),
        ("plain", rec(), det(), tuple(a for a in pq.ACTIONS if a not in NOT_BUILT)),
        ("a question on it", rec(), det(decisions=[decision()]), ("ask", "decide")),
        (
            "a private draft",
            rec(draft=True, private=True),
            det(contexts=[run("ci", "FAILURE", "2026-11-14T01:00:00Z")]),
            ("ready", "agent"),
        ),
        ("labelled with the gate label", rec(labels=["Needs-AMR"]), det(), ("needs-amr",)),
        ("a conflict", rec(), det(mergeable="CONFLICTING", merge_state="DIRTY"), ("update-branch",)),
    ):
        r_ = pq.row(r, d, CFG, NOW, set())
        for a in actions:
            applies.add(
                f"{a}: {name}",
                "applies",
                {"action": ACTION_RENAMES.get(a, a), "rec": r, "detail": d},
                pq.applies(a, r_, CFG)[0],
            )
    for a in pq.ACTIONS:
        if a not in NOT_BUILT:
            applies.add(
                f"standing approval is off: {a}",
                "standing_ok",
                {"action": ACTION_RENAMES.get(a, a)},
                pq.standing_ok(a, CFG)[0],
            )

    return {
        "checks": checks.items,
        "tasks": tasks.items,
        "triage": triage.items,
        "gate": gate.items,
        "rows": rows.items,
        "readiness": ready.items,
        "settle": settle.items,
        "build": build.items,
        "applies": applies.items,
    }


def closeout_cases(h: Hub) -> tuple[list[dict], dict[str, dict]]:
    """The live gate's cases (tools/test_weekly_dispositions.py `Trust` and `Gate`) and the policies they run under."""
    w, co = h.twd, h.closeout
    policies = {
        "closeout": policy_for(h, w.FLEET),
        "closeout-extra-gate": policy_for(
            h, {**w.FLEET, "weekly": {"closeout": {**w.FLEET["weekly"]["closeout"], "gate_paths": [r"^extra/"]}}}
        ),
        "bare-strings": policy_for(
            h,
            {
                "jev": {"allowed_authors": "bamr87"},
                "weekly": {
                    "closeout": {
                        "never_merge": "o/locked",
                        "release_heads": "rel--",
                        "repo_gate_paths": {"o/r": "^docs/"},
                    }
                },
            },
        ),
        "bad-pattern": policy_for(h, {**w.FLEET, "weekly": {"closeout": {"repo_gate_paths": {"o/r": ["("]}}}}),
        "human-review-gate": policy_for(h, w.FLEET, ("human-review",)),
    }
    cfgs = {
        "closeout": (w.CFG, w.GATE, w.WHO),
        "closeout-extra-gate": (
            co.config({"weekly": {"closeout": {**w.FLEET["weekly"]["closeout"], "gate_paths": [r"^extra/"]}}}),
            w.GATE,
            w.WHO,
        ),
        "bare-strings": (
            co.config(
                {
                    "weekly": {
                        "closeout": {
                            "never_merge": "o/locked",
                            "release_heads": "rel--",
                            "repo_gate_paths": {"o/r": "^docs/"},
                        }
                    }
                }
            ),
            w.GATE,
            co.trust({"jev": {"allowed_authors": "bamr87"}}),
        ),
        "bad-pattern": (co.config({"weekly": {"closeout": {"repo_gate_paths": {"o/r": ["("]}}}}), w.GATE, w.WHO),
        "human-review-gate": (w.CFG, {"labels": {"gate": ["human-review"], "hold": []}}, w.WHO),
    }
    cases = Cases()

    def verdict(
        name: str,
        policy: str = "closeout",
        repo: str = "o/r",
        facts: Any = w.FACTS,
        doc: dict | None = None,
        **over: Any,
    ) -> None:
        pr = doc if doc is not None else w.live(**over)
        cfg, gate_cfg, who = cfgs[policy]
        cases.add(
            name,
            "gate_verdict",
            {"pr": pr, "repo": repo, "facts": facts},
            co.gate_verdict(pr, cfg, gate_cfg, who, repo, facts),
            policy=policy,
        )

    changed = w.changed
    verdict("nothing holds a plain green change")
    for path in (
        ".github/workflows/ci.yml",
        ".github/actions/x/action.yml",
        ".github/scripts/dash-gen/x.py",
        ".github/dependabot.yml",
        ".github/CODEOWNERS",
        "CODEOWNERS",
        "_data/fleet.yml",
        "_data/agents.yml",
        "docs/constitution.md",
        "docs/amendments/proposed/x.md",
        "docs/adr/0001-x.md",
        "AGENTS.md",
        "CLAUDE.md",
        "SECURITY.md",
        ".claude/settings.json",
        ".claude/settings.local.json",
        ".claude/hooks/stop.sh",
        ".mcp.json",
        ".gitmodules",
        "infra/main.tf",
        "compose/x.yml",
        "docker-compose.yml",
        "Dockerfile",
        "Dockerfile.dev",
        ".env",
        ".env.example",
        "tools/install-weekly.sh",
        "tools/update-submodules.sh",
        "tools/dash",
        "tools/dash-gen",
        "tools/jev/loop.py",
        "tools/weekly/core.py",
        "tools/weekly/closeout.py",
        "tools/pm_review.py",
        "tools/check_rollup.py",
        "tools/console/gh_projects_write.py",
        "tools/console/core.py",
        "tools/console/subscription.py",
        "tools/console/gh_projects.py",
        "tools/fleetcore/graph.py",
        "compose.yml",
        "compose.yaml",
        "projects/fleet-observe/compose.yml",
        "yaml.py",
        "setup.py",
        ".vscode/launch.json",
        ".devcontainer/devcontainer.json",
        ".pre-commit-config.yaml",
        "templates/ci/x.yml",
        "specs/DOCS.md",
        "projects/x/.github/workflows/y.yml",
    ):
        verdict(f"a gated path holds it: {path}", files=changed("README.md", path))
    for path in ("claude.md", "Agents.md", "_data/Fleet.yml", ".GitHub/workflows/x.yml", "DOCS/Constitution.md"):
        verdict(f"a gated path whatever its case: {path}", files=changed(path))
    for path in (
        "README.md",
        "src/x.py",
        "docs/guide.md",
        "pages/posts/a.md",
        "data/fleet.yml.md",
        "tools/console/web/src/App.tsx",
        "tools/weekly_notes.md",
        "tools/dashboard.py",
        "site/package.json",
        "_data/projects.yml",
        "docs/compose.md",
    ):
        verdict(f"an ordinary path does not: {path}", files=changed(path))
    for path in ("extra/x", "_data/fleet.yml"):
        verdict(
            f"a policy can add a gated path and never remove one: {path}",
            policy="closeout-extra-gate",
            files=changed(path),
        )
    verdict("a bare string is one name: a never-merge repo", policy="bare-strings", repo="o/locked")
    verdict("a bare string is one name: a repo's own path", policy="bare-strings", files=changed("docs/a.md"))
    verdict("a bare string is one name: nothing holds", policy="bare-strings")
    verdict("a release head", headRefName="release-please--x")
    verdict("a pattern that does not compile holds everything", policy="bad-pattern")
    files = changed("pages/_quests/1/a.md")
    verdict("a repo's own content gate", repo="o/quests", files=files)
    verdict("a repo's own content gate, any case of the repo", repo="O/Quests", files=files)
    verdict("a repo's own content gate, any case of the path", repo="o/quests", files=changed("Pages/_Quests/1/a.md"))
    verdict("a repo's own content gate applies only there", repo="o/r", files=files)
    verdict("no files", files=[])
    verdict("files not read", files=None)
    verdict("a file that is not a file", files=[*changed("a"), None])
    verdict("an empty path", files=changed(""))
    verdict("100 files", files=changed(*[f"f{n}" for n in range(100)]))
    verdict("99 files", files=changed(*[f"f{n}" for n in range(99)]))
    for kind in ("RENAMED", "COPIED", "renamed"):
        verdict(f"a {kind} file", files=changed("docs/new.md", kind=kind))
    for i, missing in enumerate(
        (
            [{"path": "docs/a.md"}],
            [{"path": "docs/a.md", "changeType": None}],
            [{"path": "docs/a.md", "changeType": ""}],
        )
    ):
        verdict(f"how a file changed is unknown ({i})", files=missing)
    for label in ("Needs-AMR", "agent:hold", "blocked", "needs-amr"):
        verdict(f"labelled {label}", labels=[{"name": label}])
    verdict("an extra gate label", policy="human-review-gate", labels=[{"name": "human-review"}])
    for state in ("MERGED", "CLOSED", None, "", "LOCKED", 7):
        verdict(f"state {state!r}", state=state)
    verdict("a draft", isDraft=True)
    verdict("a conflict", mergeable="CONFLICTING")
    for merge_state in ("BEHIND", "BLOCKED", "UNSTABLE", "DIRTY", "UNKNOWN", None, "HAS_HOOKS"):
        verdict(f"merge state {merge_state!r}", mergeStateStatus=merge_state)
    verdict("mergeable unknown", mergeable="UNKNOWN")
    verdict("changes requested", reviewDecision="CHANGES_REQUESTED")
    for i, over in enumerate(
        (
            {"labels": None},
            {"labels": "needs-amr"},
            {"labels": [None]},
            {"labels": [{"name": None}]},
            {"labels": [{}]},
            {"isDraft": None},
            {"isDraft": "false"},
            {"headRefName": None},
            {"headRefName": ""},
            {"headRefName": 7},
        )
    ):
        verdict(f"a field that cannot be read holds it ({i}: {sorted(over)[0]})", **over)
    for key in ("labels", "isDraft", "headRefName"):
        doc = w.live()
        del doc[key]
        verdict(f"a missing {key} holds it", doc=doc)
    for author in (
        {"login": "stranger", "is_bot": False},
        {"login": "claude", "is_bot": False},
        {"login": "app/bamr87", "is_bot": True},
        {"login": "bamr87", "is_bot": True},
        None,
        {"login": "", "is_bot": True},
        {"login": "app/github-actions", "is_bot": True},
        {"login": "github-actions", "is_bot": True},
    ):
        verdict(f"an author read with its kind: {author}", author=author)
    verdict("a release head on Friday's rules", headRefName="release-please--branches--main")
    verdict("a locked repo", repo="o/locked")
    verdict("a locked repo, any case", repo="O/Locked")
    dep = {"login": "app/dependabot", "is_bot": True}
    for title in ("bump x from 1.0.0 to 2.0.0", "bump the npm group with 4 updates", "bump x from 1.0.0 to 1.0.1"):
        verdict(f"Dependabot: {title}", author=dep, title=title)
    verdict("no merge commits", facts={**w.FACTS, "allow_merge_commit": False})
    verdict("merge settings not read", facts={**w.FACTS, "allow_merge_commit": None})
    verdict("not the default branch", baseRefName="release/1.x")
    verdict("no default branch read", facts={**w.FACTS, "default_branch": None})
    for private in (True, None, "false"):
        verdict(f"private {private!r}", facts={**w.FACTS, "private": private})
    verdict("visibility not said", facts={"allow_merge_commit": True, "default_branch": "main"})
    verdict("no facts: the gate alone", facts=None)
    verdict(
        "a gated path before a failing check",
        files=changed("_data/fleet.yml"),
        statusCheckRollup=[{"name": "ci", "status": "COMPLETED", "conclusion": "FAILURE"}],
    )
    verdict("a failing check", statusCheckRollup=[{"name": "ci", "status": "COMPLETED", "conclusion": "FAILURE"}])
    verdict("a running check", statusCheckRollup=[{"name": "ci", "status": "IN_PROGRESS", "conclusion": None}])
    verdict("no check", statusCheckRollup=[])

    for login, is_bot in (
        ("bamr87", False),
        ("BAMR87", False),
        ("bamr87x", False),
        ("xbamr87", False),
        ("", False),
        ("bamr8", False),
        ("claude", False),
        ("github-actions", False),
        ("dependabot", False),
        ("app/bamr87", True),
        ("bamr87[bot]", False),
        ("bamr87", True),
        ("app/dependabot", True),
        ("dependabot", True),
        ("dependabot[bot]", False),
        ("app/github-actions", True),
        ("github-actions", True),
        ("claude[bot]", True),
    ):
        cases.add(
            f"trusted author: {login!r} bot={is_bot}",
            "trusted_author",
            {"login": login, "is_bot": is_bot},
            co.trusted_author(login, is_bot, w.WHO),
            policy="closeout",
        )
    cases.add(
        "a bare-string person is one name",
        "trusted_author",
        {"login": "b", "is_bot": False},
        co.trusted_author("b", False, cfgs["bare-strings"][2]),
        policy="bare-strings",
    )
    for title in (
        "bump x from 1.2.3 to 1.3.0",
        "bump x from 1.2.3 to 2.0.0",
        "bump x from 0.2.3 to 0.3.0",
        "update requirement from >=2.14.1 to >=2.15",
        "bump the npm group with 4 updates",
        "Bump rails from 7.1.0 to 8.0.1",
        "bump y from v1.9 to v1.10",
        "bump z from 0.0.3 to 0.0.4",
    ):
        cases.add(f"major bump: {title}", "major_bump", {"title": title}, co.major_bump(title))
    return cases.items, policies


# --------------------------------------------------------------------------------------------- #
# Output
# --------------------------------------------------------------------------------------------- #
def documents(hub: Path) -> dict[str, Any]:
    h = Hub(hub)
    policy = policy_for(h, h.tpq.FLEET)
    now = h.tpq.NOW.strftime("%Y-%m-%dT%H:%M:%SZ")
    out: dict[str, Any] = {"hub-policy.json": policy}
    for name, cases in check_rollup_cases(h).items():
        out[f"check_rollup/{name}.json"] = {
            "schema": SCHEMA,
            "source": "tools/check_rollup.py" if name != "checks_green" else "tools/weekly/closeout.py",
            "cases": cases,
        }
    for name, cases in prqueue_cases(h).items():
        out[f"prqueue/{name}.json"] = {
            "schema": SCHEMA,
            "source": "tools/fleetcore/prqueue.py",
            "now": now,
            "policy": "hub-policy.json",
            "cases": cases,
        }
    gate_cases, policies = closeout_cases(h)
    out["prqueue/gate_verdict.json"] = {
        "schema": SCHEMA,
        "source": "tools/weekly/closeout.py",
        "policies": policies,
        "cases": gate_cases,
    }
    dirty = git(hub, "status", "--porcelain", "--", *SOURCES)
    out["SOURCE.json"] = {
        "schema": SCHEMA,
        "hub": {
            "repo": "bamr87/bamr87",
            "commit": git(hub, "rev-parse", "HEAD"),
            "dirty": [line[3:] for line in dirty.splitlines() if line.strip()],
        },
        "generator": "tools/gen_hub_parity.py",
        "generator_version": GENERATOR_VERSION,
        "sources": {path: git(hub, "rev-parse", f"HEAD:{path}") for path in SOURCES},
        "inputs": INPUTS,
        "input_changes": list(INPUT_CHANGES),
        "not_ported": list(NOT_PORTED),
        "files": {
            name: len(doc["cases"]) for name, doc in sorted(out.items()) if isinstance(doc, dict) and "cases" in doc
        },
    }
    return out


def render(doc: Any) -> str:
    return json.dumps(doc, indent=2, ensure_ascii=False) + "\n"


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(
        description=__doc__.split("\n\n")[0], formatter_class=argparse.RawDescriptionHelpFormatter
    )
    ap.add_argument("--hub", help="the bamr87 hub checkout to read (default: $GITHUBAI_HUB, or the superproject)")
    ap.add_argument(
        "--check", action="store_true", help="exit 1 when the fixtures on disk differ from what the hub answers"
    )
    args = ap.parse_args(argv)
    hub = find_hub(args.hub)
    docs = documents(hub)
    stale = []
    for name, doc in docs.items():
        path = OUT / name
        text = render(doc)
        if args.check:
            if not path.is_file() or path.read_text(encoding="utf-8") != text:
                stale.append(name)
            continue
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding="utf-8")
    if args.check:
        if stale:
            print("gen_hub_parity: stale fixtures: " + ", ".join(stale), file=sys.stderr)
            return 1
        print(f"gen_hub_parity: {len(docs)} fixtures match the hub")
        return 0
    total = sum(len(doc["cases"]) for doc in docs.values() if isinstance(doc, dict) and "cases" in doc)
    commit = docs["SOURCE.json"]["hub"]["commit"][:12]
    print(f"gen_hub_parity: wrote {len(docs)} files ({total} cases) to {OUT.relative_to(REPO)} from hub {commit}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
