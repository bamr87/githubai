"""Repository-level contracts of the githubai product (constitution v2, ADR 0007, ADR 0008).

The product is the npm workspace in packages/. These tests hold the rules that sit
above any one package, so the hub's reusable standard-ci and this repository's
pytest job keep them even when no Node toolchain runs:

- no package.json at the repository root, and one lockfile, in packages/ (ADR 0007
  decisions 1 and 9);
- no model SDK in any manifest (I5); no fleet literal in product source (I9);
- the layering engine < github < core < {cli, web, vscode}, and no node: import in
  engine, github or core (I8);
- one version, owned by release-please (I14);
- the engine's lane denylist covers every label-gated lane a dispatch could reach (I7);
- docs/DATA-HANDLING.md lists every store table and on-disk file (I4, constitution § 5).

Every file is read at test time: a package another builder has not written yet makes
its test fail, never pass vacuously.
"""

import json
import os
import re
import subprocess

from conftest import load_yaml

LOCKFILES = {
    "package-lock.json", "npm-shrinkwrap.json", "yarn.lock", "pnpm-lock.yaml", "bun.lock", "bun.lockb",
    "Pipfile.lock", "poetry.lock", "uv.lock", "Gemfile.lock",
}
SKIP_DIRS = {
    "node_modules", "dist", ".tsbuild", "coverage", "test-results", "playwright-report", "blob-report", ".vite",
}
CODE_EXT = (".ts", ".tsx", ".mts", ".cts", ".js", ".mjs", ".cjs", ".jsx")
# The three layers (ADR 0007 decision 1): a package imports only packages in a lower layer.
LAYERS = {"engine": 0, "github": 1, "core": 2, "cli": 3, "web": 3, "vscode": 3}
WEB_STANDARD = ("engine", "github", "core")  # no node: import: the core also runs in the extension host and a tab
NODE_BUILTINS = {
    "assert", "async_hooks", "buffer", "child_process", "cluster", "crypto", "dgram", "dns", "events", "fs",
    "fs/promises", "http", "http2", "https", "inspector", "module", "net", "os", "path", "perf_hooks",
    "process", "readline", "sqlite", "stream", "tls", "url", "util", "v8", "vm", "worker_threads", "zlib",
}
NPM_MODEL_SDKS = {
    "@anthropic-ai/sdk", "@anthropic-ai/claude-agent-sdk", "@anthropic-ai/claude-code", "@anthropic-ai/bedrock-sdk",
    "@anthropic-ai/vertex-sdk", "openai", "@azure/openai", "@google/generative-ai", "@google/genai",
    "@google-cloud/vertexai", "cohere-ai", "@mistralai/mistralai", "groq-sdk", "ollama", "replicate",
    "@huggingface/inference", "ai", "langchain", "llamaindex", "@aws-sdk/client-bedrock-runtime", "together-ai",
}
NPM_MODEL_PREFIXES = ("@ai-sdk/", "@langchain/", "@anthropic-ai/", "@llamaindex/")
PY_MODEL_SDKS = {"anthropic", "openai", "google-generativeai", "google-genai", "cohere", "mistralai", "groq",
                 "ollama", "langchain", "llama-index", "litellm"}
FLEET_LITERALS = (
    ("bamr87/bamr87", re.compile(r"bamr87/bamr87")),
    ("needs-amr", re.compile(r"needs-amr")),
    ("fleet.yml", re.compile(r"fleet\.yml")),
    ("FLEET_TOKEN", re.compile(r"FLEET_TOKEN")),
    ("the maintainer's name (Amr)", re.compile(r"\bAmr\b")),
)
IMPORT_RE = re.compile(
    r"""(?:\bimport\s+(?:type\s+)?(?:[^'";]*?\s+from\s+)?|\bexport\s+(?:type\s+)?[^'";]*?\s+from\s+|"""
    r"""\bimport\s*\(\s*|\brequire\s*\(\s*)["']([^"']+)["']"""
)


# --------------------------------------------------------------------------- helpers
def repo_files(root):
    """Tracked and new (not ignored) files that exist on disk, repository-relative."""
    try:
        out = subprocess.run(["git", "ls-files", "--cached", "--others", "--exclude-standard"],
                             cwd=root, capture_output=True, text=True, check=True).stdout
        return sorted(p for p in set(out.splitlines()) if p and (root / p).is_file())
    except (OSError, subprocess.CalledProcessError):
        found = []
        for base, dirs, names in os.walk(root):
            dirs[:] = [d for d in dirs if d != ".git" and d not in SKIP_DIRS]
            found += [os.path.relpath(os.path.join(base, n), root).replace(os.sep, "/") for n in names]
        return sorted(found)


def walk(top, exts=None):
    """Files under `top`, skipping install and build output."""
    for base, dirs, names in os.walk(top):
        dirs[:] = sorted(d for d in dirs if d not in SKIP_DIRS)
        for name in sorted(names):
            if exts is None or name.endswith(exts):
                yield os.path.join(base, name)


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8"))


def workspace(repo_root):
    """The workspace root manifest and {dir: manifest} for every listed workspace package."""
    root = read_json(repo_root / "packages" / "package.json")
    return root, {d: read_json(repo_root / "packages" / d / "package.json") for d in root["workspaces"]}


def dependency_names(manifest):
    names = set()
    for key in ("dependencies", "devDependencies", "peerDependencies", "optionalDependencies"):
        names |= set((manifest.get(key) or {}).keys())
    return names


def strip_comments(source):
    source = re.sub(r"/\*.*?\*/", "", source, flags=re.S)
    return re.sub(r"(^|[\s;{}()])//[^\n]*", r"\1", source)


def markdown_section(text, heading):
    lines = text.splitlines()
    if heading not in lines:
        return ""
    body = []
    for line in lines[lines.index(heading) + 1:]:
        if line.startswith("## "):
            break
        body.append(line)
    return "\n".join(body)


# --------------------------------------------------------------------------- tests
def test_no_root_package_json(repo_root):
    """The workspace root is packages/: a root manifest would make the hub's standard-ci build it on Node 20."""
    for name in ("package.json", "package-lock.json", "pnpm-workspace.yaml", "yarn.lock", "pnpm-lock.yaml"):
        assert not (repo_root / name).exists(), f"{name} at the repository root: the npm workspace root is packages/"
    root, packages = workspace(repo_root)
    assert root.get("private") is True, "packages/package.json must be private (it is never published)"
    assert set(packages) == set(LAYERS), f"the workspaces must be {sorted(LAYERS)}, found {sorted(packages)}"
    floor = re.match(r"^>=\s*(\d+)\.(\d+)", str((root.get("engines") or {}).get("node", "")))
    assert floor and (int(floor.group(1)), int(floor.group(2))) >= (22, 13), (
        "packages/package.json engines.node must be >=22.13")


def test_lockfile_only_in_packages(repo_root):
    """One committed lockfile, packages/package-lock.json (ADR 0007 decision 9, a recorded deviation)."""
    lockfiles = [p for p in repo_files(repo_root) if p.rsplit("/", 1)[-1] in LOCKFILES]
    assert lockfiles == ["packages/package-lock.json"], f"expected only packages/package-lock.json, found {lockfiles}"
    lock = read_json(repo_root / "packages" / "package-lock.json")
    assert lock.get("lockfileVersion", 0) >= 3, "packages/package-lock.json must be lockfile v3"
    root = read_json(repo_root / "packages" / "package.json")
    assert lock.get("name") == root.get("name"), "packages/package-lock.json is not the lockfile of packages/"
    deviations = {d.get("id") for d in (load_yaml(repo_root / ".github" / "sdlc.yml").get("deviations") or [])}
    assert {"UPS-REPO-07", "UPS-QA-40"} <= deviations, (
        "the committed lockfile must be a declared deviation in .github/sdlc.yml")


def test_no_model_sdk(repo_root):
    """githubai calls no model (constitution I5): no manifest, lockfile entry or import names a model SDK."""
    def is_sdk(name):
        return name in NPM_MODEL_SDKS or name.startswith(NPM_MODEL_PREFIXES)

    offenders = []
    manifests = [p for p in repo_files(repo_root) if p.endswith("package.json")]
    assert "packages/package.json" in manifests
    for rel in manifests:
        offenders += [f"{rel}: {n}" for n in sorted(dependency_names(read_json(repo_root / rel))) if is_sdk(n)]
    lock = read_json(repo_root / "packages" / "package-lock.json")
    for key in lock.get("packages", {}):
        name = key.rsplit("node_modules/", 1)[-1] if "node_modules/" in key else ""
        if name and is_sdk(name):
            offenders.append(f"packages/package-lock.json: {key}")
    for path in walk(repo_root / "packages", CODE_EXT):
        for spec in IMPORT_RE.findall(open(path, encoding="utf-8").read()):
            bare = "/".join(spec.split("/")[:2]) if spec.startswith("@") else spec.split("/")[0]
            if is_sdk(bare):
                offenders.append(f"{os.path.relpath(path, repo_root)}: imports {spec}")
    for rel in ("requirements-dev.txt", "pyproject.toml"):
        text = (repo_root / rel).read_text(encoding="utf-8").lower()
        offenders += [f"{rel}: {sdk}" for sdk in sorted(PY_MODEL_SDKS)
                      if re.search(rf"^\s*[\"']?{re.escape(sdk)}\s*([<>=!~\[;\"']|$)", text, re.M)]
    assert not offenders, "model SDKs found (constitution I5):\n" + "\n".join(offenders)


def test_no_fleet_literals(repo_root):
    """Product source works for any repository or organization (constitution I9); bamr87/githubai is allowed."""
    _, packages = workspace(repo_root)
    offenders = []
    for name in sorted(packages):
        src = repo_root / "packages" / name / "src"
        assert src.is_dir(), f"packages/{name}/src does not exist yet"
        for path in walk(src):
            try:
                text = open(path, encoding="utf-8").read()
            except UnicodeDecodeError:
                continue  # an image or another binary asset
            for lineno, line in enumerate(text.splitlines(), 1):
                for label, rx in FLEET_LITERALS:
                    if rx.search(line):
                        offenders.append(f"{os.path.relpath(path, repo_root)}:{lineno}: {label}")
    assert not offenders, "fleet literals in product source (constitution I9):\n" + "\n".join(offenders)


def test_layering(repo_root):
    """engine < github < core < {cli, web, vscode}; engine does no I/O; engine, github and core import no node:."""
    _, packages = workspace(repo_root)
    assert set(packages) == set(LAYERS), f"every workspace package needs a layer; found {sorted(packages)}"
    by_name = {manifest["name"]: d for d, manifest in packages.items()}
    offenders = []
    for d, manifest in sorted(packages.items()):
        for dep in sorted(dependency_names(manifest)):
            if dep in by_name and LAYERS[by_name[dep]] >= LAYERS[d]:
                offenders.append(f"packages/{d}/package.json depends on {dep} ({by_name[dep]}), not a lower layer")
    for d in sorted(packages):
        top = repo_root / "packages" / d
        for path in walk(top, CODE_EXT):
            rel = os.path.relpath(path, repo_root)
            in_src = os.path.relpath(path, top).split(os.sep)[0] == "src"
            source = strip_comments(open(path, encoding="utf-8").read())
            for spec in IMPORT_RE.findall(source):
                if spec.startswith("."):
                    target = os.path.relpath(os.path.normpath(os.path.join(os.path.dirname(path), spec)),
                                             repo_root / "packages").split(os.sep)[0]
                    if target in packages and target != d:
                        offenders.append(f"{rel}: relative import {spec} reaches into packages/{target}")
                    continue
                bare = "/".join(spec.split("/")[:2]) if spec.startswith("@") else spec.split("/")[0]
                if bare in by_name and by_name[bare] != d and LAYERS[by_name[bare]] >= LAYERS[d]:
                    offenders.append(f"{rel}: imports {spec} ({by_name[bare]}), not a lower layer")
                if in_src and d in WEB_STANDARD and (spec.startswith("node:") or spec in NODE_BUILTINS):
                    offenders.append(f"{rel}: imports {spec}; packages/{d}/src uses Web APIs only")
            if in_src and d == "engine" and re.search(r"\b(?:fetch\s*\(|XMLHttpRequest\b|WebSocket\s*\()", source):
                offenders.append(f"{rel}: calls the network; packages/engine does no I/O (constitution I8)")
    assert (repo_root / "packages" / "engine" / "src").is_dir()
    assert not offenders, "layering violations (constitution I8):\n" + "\n".join(offenders)


def test_single_version_source(repo_root):
    """One product version: release-please's manifest, written into every package (I14, ADR 0007 decision 10)."""
    for name in ("VERSION", "version.txt"):  # version.txt is the file release-type simple would also keep, if present
        assert not (repo_root / name).exists(), f"{name}: .release-please-manifest.json is the one version source"
    manifest = read_json(repo_root / ".release-please-manifest.json")
    assert list(manifest) == ["."], "release-please must release one component, the repository root"
    version = manifest["."]
    config = read_json(repo_root / "release-please-config.json")["packages"]["."]
    assert config.get("release-type") == "simple", "release-please-config.json: release-type must be simple"
    assert config.get("include-v-in-tag") is True, "tags stay vX.Y.Z, the shape adopters pin the lanes at"
    extra = {(e.get("path"), e.get("jsonpath")) for e in config.get("extra-files", []) if isinstance(e, dict)}
    root, packages = workspace(repo_root)
    lock = read_json(repo_root / "packages" / "package-lock.json")
    # The workspace root carries the release version too: release.yml's `npm sbom` refuses an unversioned root
    # (EINVALIDPURLTYPE), and release-please keeps the root's three copies in step with the rest.
    assert root.get("version") == version, "packages/package.json needs the release version for npm sbom"
    assert lock.get("version") == version, "packages/package-lock.json $.version is not the release version"
    assert lock["packages"][""].get("version") == version, 'packages/package-lock.json $.packages[""].version'
    for entry in (
        ("packages/package.json", "$.version"),
        ("packages/package-lock.json", "$.version"),
        ("packages/package-lock.json", '$.packages[""].version'),
    ):
        assert entry in extra, f"release-please-config.json extra-files misses {entry}"
    for d, pkg in sorted(packages.items()):
        assert pkg.get("version") == version, (
            f"packages/{d}/package.json is {pkg.get('version')}, the release is {version}")
        assert (f"packages/{d}/package.json", "$.version") in extra, (
            f"release-please-config.json extra-files misses packages/{d}/package.json")
        assert lock["packages"].get(d, {}).get("version") == version, (
            f"packages/package-lock.json `{d}` is not {version}")
        assert ("packages/package-lock.json", f"$.packages.{d}.version") in extra, (
            f"release-please-config.json extra-files misses the lockfile's `{d}` entry")
    pyproject = (repo_root / "pyproject.toml").read_text(encoding="utf-8")
    assert not re.search(r"^\[project\]", pyproject, re.M), "pyproject.toml configures tools; it declares no version"


def lane_files_named(text):
    """Lane workflow files a TypeScript source names, literally or as a `claude-(a|b)` regular expression."""
    text = re.sub(r"\\([./-])", r"\1", text)
    names = set()
    for m in re.finditer(r"claude-(?:\((?:\?:)?([a-z0-9|-]+)\)|([a-z0-9-]+))\.y", text):
        for stem in (m.group(1) or m.group(2)).split("|"):
            names.add(f"claude-{stem}.yml")
    return names


def test_lane_denylist_covers_label_gated_lanes(repo_root):
    """No surface may dispatch a lane whose label is its authorization (constitution I7, ADR 0008 § 6).

    A lane is label-gated when its area in profiles/_base.yml declares a `trigger_label`; if its workflow also
    has `workflow_dispatch`, a manual dispatch would skip its kill switch and its label, so the engine's lane
    denylist must name it.
    """
    automation = load_yaml(repo_root / "profiles" / "_base.yml")["automation"]
    gated = {}
    for area, cfg in automation.items():
        if not (isinstance(cfg, dict) and cfg.get("trigger_label")):
            continue
        name = f"claude-{area.replace('_', '-')}.yml"
        path = repo_root / ".github" / "workflows" / name
        assert path.is_file(), f"automation.{area} declares a trigger_label but {name} does not exist"
        data = load_yaml(path)
        on = data.get(True, data.get("on")) or {}
        assert any(cfg["trigger_label"] in str(job.get("if", "")) for job in data["jobs"].values()), (
            f"{name}: no job's `if:` names its trigger label {cfg['trigger_label']}")
        if "workflow_dispatch" in on:
            gated[name] = cfg["trigger_label"]
    assert {"claude-implement.yml", "claude-auto-merge.yml"} <= set(gated), f"label-gated lanes found: {sorted(gated)}"
    lanes = (repo_root / "packages" / "engine" / "src" / "lanes.ts").read_text(encoding="utf-8")
    named = lane_files_named(lanes)
    missing = sorted(set(gated) - named)
    assert not missing, f"packages/engine/src/lanes.ts does not deny {missing} (named: {sorted(named)})"
    assert re.search(r"\buses\b", lanes), "lanes.ts must also refuse a workflow whose `uses:` calls a denied lane"


def test_data_handling_lists_every_store_table(repo_root):
    """docs/DATA-HANDLING.md names every store table and on-disk file the code has (constitution I4 and § 5)."""
    doc = (repo_root / "docs" / "DATA-HANDLING.md").read_text(encoding="utf-8")
    documented = set(re.findall(r"^\|\s*`([a-z_][a-z0-9_]*)`\s*\|", markdown_section(doc, "## Store tables"), re.M))
    assert documented, "docs/DATA-HANDLING.md has no `## Store tables` table"
    missing = []
    # Every SQL table the product creates (P2's SQLite store, a later D1 adapter): source and schema files, not
    # the scratch tables a test may make.
    sql_files = [p for d in LAYERS for p in walk(repo_root / "packages" / d / "src", (".ts", ".js", ".mjs", ".sql"))]
    sql_files += [p for p in walk(repo_root / "packages", (".sql",)) if f"{os.sep}test" not in p]
    for path in sorted(set(sql_files)):
        text = open(path, encoding="utf-8").read()
        for table in re.findall(r"CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?[\"`\[]?([A-Za-z_]\w*)", text, re.I):
            if table.lower() not in documented:
                missing.append(f"table `{table.lower()}` ({os.path.relpath(path, repo_root)})")
    # Every kind of record the Store writes: putPlan -> plans, appendAudit -> audit, acquireWriteSlot -> write_slots.
    types = (repo_root / "packages" / "core" / "src" / "types.ts").read_text(encoding="utf-8")
    store = re.search(r"interface\s+Store\s*\{(.*?)\n\}", types, re.S)
    assert store, "packages/core/src/types.ts declares no `interface Store`"
    writers = re.findall(r"^\s*(?:put|append|acquire)([A-Z]\w*)\s*\(", store.group(1), re.M)
    assert writers, "the Store interface has no put*, append* or acquire* method"
    for kind in writers:
        stem = re.sub(r"(?<!^)(?=[A-Z])", "_", kind).lower()
        if not any(t.startswith(stem) for t in documented):
            missing.append(f"the records Store writes with *{kind}")
    # Every data file a host writes: the JSONL audit, server.json, a database file.
    for d in ("cli", "vscode"):
        for path in walk(repo_root / "packages" / d / "src", CODE_EXT):
            text = open(path, encoding="utf-8").read()
            for name in set(re.findall(r"[\"'`]([\w.-]+\.(?:jsonl|db|sqlite3?)|server\.json)[\"'`]", text)):
                if f"`{name}`" not in doc:
                    missing.append(f"file `{name}` ({os.path.relpath(path, repo_root)})")
    assert not missing, "docs/DATA-HANDLING.md does not list:\n" + "\n".join(missing)
