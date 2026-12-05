#!/usr/bin/env python3
"""hub_drift.py: list the hub commits that touched each ported source since its port.

githubai's product rewrites parts of the bamr87 hub's Harness Console (and a few
patterns from fleet repositories) in TypeScript. packages/PORTED.yml records each
ported file, the hub (or fleet repository) files it came from and the commit it
was ported at. The hub keeps changing those files, so a generic fix made there
after the port would be lost unless someone looks. This script looks: for every
source in PORTED.yml it runs `git log <commit>..HEAD -- <file>` in a local
checkout and prints the commits since the port.

Read-only and offline: it reads PORTED.yml and runs `git log` in the checkouts you
name. It never fetches, checks out or writes anything.

Usage:
  python3 tools/hub_drift.py --hub ../bamr87                 drift of every port, as text
  python3 tools/hub_drift.py --hub ../bamr87 --json          the same, as JSON
  python3 tools/hub_drift.py --hub ../bamr87 --only packages/engine/src/prs/
  python3 tools/hub_drift.py --hub ../bamr87 --repo zer0-cms=../zer0-cms
  python3 tools/hub_drift.py --hub ../bamr87 --fail          exit 1 when anything drifted

A port whose source lives in a fleet repository (PORTED.yml `repo:`) is read from
--repo NAME=PATH, or else from <hub>/projects/NAME when that submodule is checked
out there. Exit: 0 (1 with --fail when any source drifted), 2 on a usage error.
Needs PyYAML (requirements-dev.txt).
"""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parent.parent
PORTED = ROOT / "packages" / "PORTED.yml"
LOG_FORMAT = "%h%x09%as%x09%s"


def load_ported(path: Path) -> dict:
    data = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
    if not isinstance(data, dict) or not isinstance(data.get("ports"), list):
        raise SystemExit(f"{path}: expected a mapping with a `ports:` list")
    return data


def git(checkout: Path, *args: str) -> subprocess.CompletedProcess:
    return subprocess.run(
        ["git", "-C", str(checkout), *args],
        capture_output=True,
        text=True,
        check=False,
    )


def commit_known(checkout: Path, commit: str) -> bool:
    return git(checkout, "cat-file", "-e", f"{commit}^{{commit}}").returncode == 0


def commits_since(checkout: Path, commit: str, source: str) -> list[dict]:
    result = git(checkout, "log", f"--format={LOG_FORMAT}", f"{commit}..HEAD", "--", source)
    if result.returncode != 0:
        raise RuntimeError(result.stderr.strip() or f"git log failed in {checkout}")
    rows = []
    for line in result.stdout.splitlines():
        sha, _, rest = line.partition("\t")
        date, _, subject = rest.partition("\t")
        rows.append({"commit": sha, "date": date, "subject": subject})
    return rows


def checkouts(data: dict, hub: Path, overrides: dict[str, Path]) -> dict[str | None, tuple[Path | None, str | None]]:
    """Where each origin's sources are read, and the commit its ports were made at, by repo name (None = the hub)."""
    hub_commit = (data.get("hub") or {}).get("commit")
    found: dict[str | None, tuple[Path | None, str | None]] = {None: (hub, hub_commit)}
    for name, info in (data.get("fleet") or {}).items():
        path = overrides.get(name) or hub / "projects" / name
        found[name] = (path if (path / ".git").exists() else None, (info or {}).get("commit"))
    for name, path in overrides.items():
        found.setdefault(name, (path, None))
    return found


def drift(data: dict, hub: Path, overrides: dict[str, Path], only: str | None) -> list[dict]:
    origins = checkouts(data, hub, overrides)
    report = []
    for port in data["ports"]:
        path = str(port.get("path", ""))
        if only and not path.startswith(only):
            continue
        repo = port.get("repo")
        checkout, origin_commit = origins.get(repo, (None, None))
        commit = port.get("commit") or origin_commit
        entry = {
            "path": path,
            "status": port.get("status"),
            "repo": repo or "hub",
            "commit": commit,
            "sources": [],
        }
        for source in port.get("sources") or []:
            file = source.get("file") if isinstance(source, dict) else str(source)
            row = {"file": file, "commits": [], "error": None}
            if checkout is None:
                row["error"] = f"no checkout of {repo}: pass --repo {repo}=PATH"
            elif not commit:
                row["error"] = "PORTED.yml records no commit for this port"
            elif not commit_known(checkout, commit):
                row["error"] = f"commit {commit[:12]} is not in {checkout} (fetch it, or the checkout is shallow)"
            else:
                try:
                    row["commits"] = commits_since(checkout, commit, file)
                except RuntimeError as err:
                    row["error"] = str(err)
            entry["sources"].append(row)
        report.append(entry)
    return report


def render(report: list[dict]) -> str:
    lines = []
    drifted = sum(1 for e in report if any(s["commits"] for s in e["sources"]))
    unread = sum(1 for e in report if any(s["error"] for s in e["sources"]))
    lines.append(f"{len(report)} ports: {drifted} with hub changes since the port, {unread} not read")
    for entry in report:
        changed = [s for s in entry["sources"] if s["commits"] or s["error"]]
        if not changed:
            continue
        commit = (entry["commit"] or "?")[:12]
        lines.append("")
        lines.append(f"{entry['path']}  ({entry['status']}, {entry['repo']} @ {commit})")
        for source in changed:
            if source["error"]:
                lines.append(f"  {source['file']}: not read: {source['error']}")
                continue
            lines.append(f"  {source['file']}: {len(source['commits'])} commit(s) since the port")
            for c in source["commits"]:
                lines.append(f"    {c['commit']} {c['date']} {c['subject']}")
    return "\n".join(lines)


def parse_repo(value: str) -> tuple[str, Path]:
    name, sep, path = value.partition("=")
    if not sep or not name or not path:
        raise argparse.ArgumentTypeError("expected NAME=PATH")
    return name, Path(path).expanduser().resolve()


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n", 1)[0])
    parser.add_argument("--hub", required=True, help="a local checkout of the hub (bamr87/bamr87)")
    parser.add_argument("--repo", action="append", type=parse_repo, default=[], metavar="NAME=PATH",
                        help="a local checkout of a fleet repository named in PORTED.yml `fleet:`")
    parser.add_argument("--ported", default=str(PORTED), help="the provenance file (default: packages/PORTED.yml)")
    parser.add_argument("--only", help="only ports whose githubai path starts with this prefix")
    parser.add_argument("--json", action="store_true", help="print the report as JSON")
    parser.add_argument("--fail", action="store_true", help="exit 1 when any source changed since its port")
    args = parser.parse_args(argv)

    hub = Path(args.hub).expanduser().resolve()
    if not (hub / ".git").exists():
        print(f"hub_drift: {hub} is not a git checkout", file=sys.stderr)
        return 2
    ported = Path(args.ported)
    if not ported.is_file():
        print(f"hub_drift: {ported} not found", file=sys.stderr)
        return 2

    report = drift(load_ported(ported), hub, dict(args.repo), args.only)
    print(json.dumps(report, indent=2) if args.json else render(report))
    drifted = any(s["commits"] for e in report for s in e["sources"])
    return 1 if args.fail and drifted else 0


if __name__ == "__main__":
    sys.exit(main())
