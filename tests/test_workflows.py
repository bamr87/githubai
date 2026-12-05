"""Convention tests for the framework workflows.

These encode the promises the README makes: OAuth auth everywhere (OAuth only
for now — the ANTHROPIC_API_KEY fallback is disabled, 2026-11-15),
least-privilege permissions, reusability via workflow_call, and injection
hygiene around untrusted issue/PR content.
"""

import re

from conftest import load_yaml

OAUTH_EXPR = "${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}"
# Claude auth: OAuth only (CLAUDE_CODE_OAUTH_TOKEN). ANTHROPIC_API_KEY disabled for now
# (2026-11-15). To restore the fallback, re-add
#   FALLBACK_EXPR = "${{ secrets.CLAUDE_CODE_OAUTH_TOKEN == '' && secrets.ANTHROPIC_API_KEY || '' }}"
# and assert `anthropic_api_key == FALLBACK_EXPR` again below.

# Automation workflows (everything claude-* except the interactive claude.yml)
AUTOMATION = {
    "claude-triage.yml",
    "claude-implement.yml",
    "claude-review.yml",
    "claude-auto-merge.yml",
    "claude-maintenance.yml",
    "claude-release.yml",
}


def claude_action_steps(workflow: dict):
    for job in workflow.get("jobs", {}).values():
        for step in job.get("steps", []) or []:
            if str(step.get("uses", "")).startswith("anthropics/claude-code-action"):
                yield step


def test_expected_workflow_files_exist(workflow_files):
    names = {p.name for p in workflow_files}
    assert AUTOMATION | {"claude.yml", "ci.yml", "markdown-oneline.yml"} <= names


def test_all_workflows_parse(workflow_files):
    for path in workflow_files:
        data = load_yaml(path)
        assert isinstance(data, dict) and "jobs" in data, f"{path.name} did not parse to a workflow"


def test_claude_action_pinned_to_v1(claude_workflow_files):
    for path in claude_workflow_files:
        for step in claude_action_steps(load_yaml(path)):
            assert step["uses"] == "anthropics/claude-code-action@v1", (
                f"{path.name}: claude-code-action must be pinned @v1"
            )


def test_oauth_only_auth_everywhere(claude_workflow_files):
    """The core product promise, tightened for now: the OAuth token is the only credential."""
    for path in claude_workflow_files:
        steps = list(claude_action_steps(load_yaml(path)))
        assert steps, f"{path.name} has no claude-code-action step"
        for step in steps:
            with_block = step.get("with", {})
            assert with_block.get("claude_code_oauth_token") == OAUTH_EXPR, (
                f"{path.name}: claude_code_oauth_token must be the OAuth secret"
            )
            assert "anthropic_api_key" not in with_block, (
                f"{path.name}: anthropic_api_key must not be passed (OAuth only; API key disabled for now)"
            )


def test_automation_workflows_are_reusable(claude_workflow_files):
    for path in claude_workflow_files:
        triggers = load_yaml(path)[True] if True in load_yaml(path) else load_yaml(path).get("on")
        assert isinstance(triggers, dict), f"{path.name}: expected mapping triggers"
        assert "workflow_call" in triggers, f"{path.name} must declare workflow_call"
        secrets = (triggers.get("workflow_call") or {}).get("secrets") or {}
        assert {"CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_API_KEY"} <= set(secrets), (
            f"{path.name}: workflow_call must declare both auth secrets"
        )


def test_jobs_have_timeouts_and_permissions(claude_workflow_files):
    for path in claude_workflow_files:
        data = load_yaml(path)
        for name, job in data["jobs"].items():
            assert "timeout-minutes" in job, f"{path.name}:{name} needs timeout-minutes"
            assert "permissions" in job, f"{path.name}:{name} needs explicit permissions"
            assert job["permissions"].get("id-token") == "write", (
                f"{path.name}:{name} needs id-token: write for claude-code-action"
            )


def test_every_workflow_has_concurrency(workflow_files):
    """Every workflow (not just automation) needs a concurrency group, at the
    workflow level or on every job (claude.yml uses job level so skipped runs
    never displace a queued one)."""
    for path in workflow_files:
        data = load_yaml(path)
        if "concurrency" in data:
            continue
        missing = [name for name, job in data["jobs"].items() if "concurrency" not in job]
        assert not missing, f"{path.name} needs a concurrency group (jobs without one: {missing})"


def fires_on_label_events(workflow: dict) -> bool:
    """Whether adding a label to an issue or PR starts a run of this workflow."""
    on = workflow.get(True, workflow.get("on")) or {}  # PyYAML reads the bare key `on` as True
    if isinstance(on, str):
        on = [on]
    if isinstance(on, list):
        on = dict.fromkeys(on)
    for event in ("issues", "pull_request", "pull_request_target"):
        if event not in on:
            continue
        types = (on[event] or {}).get("types")
        if isinstance(types, str):
            types = [types]
        # Without `types`, `issues` fires on every activity; the pull_request events never default to labeled.
        if "labeled" in (types or []) or (types is None and event == "issues"):
            return True
    return False


def test_label_triggered_jobs_hold_their_own_concurrency(workflow_files):
    """Every label added to an issue or PR, by any actor, starts a run of each workflow
    triggered on `labeled`, and GitHub takes a workflow-level concurrency slot before it
    evaluates the job's `if:`. A run that `if:` then skips has already cancelled the run in
    flight (cancel-in-progress) or displaced the one queued behind it: claude[bot]'s own
    `size:*` label cancelled the review that added it (bamr87/bamr87#397). A job-level group
    is taken only by a job that runs, as in claude.yml."""
    offenders = []
    for path in workflow_files:
        data = load_yaml(path)
        gated = [name for name, job in data["jobs"].items() if "if" in job]
        if not gated or not fires_on_label_events(data):
            continue
        if "concurrency" in data or any("concurrency" not in data["jobs"][name] for name in gated):
            offenders.append(path.name)
    assert not offenders, f"move the workflow-level concurrency onto the gated jobs of: {', '.join(offenders)}"


def test_no_untrusted_body_interpolation(workflow_files):
    """Issue/PR titles and bodies are attacker-controlled; only numbers/logins may be interpolated."""
    banned = re.compile(
        r"\$\{\{\s*(github\.event\.(issue|pull_request|comment|review)\.(body|title)|"
        r"github\.event\.review\.body)"
    )
    for path in workflow_files:
        text = path.read_text(encoding="utf-8")
        assert not banned.search(text), f"{path.name} interpolates untrusted content"


def test_automation_prompts_mark_content_as_data(workflow_files):
    for path in workflow_files:
        if path.name not in AUTOMATION:
            continue
        text = path.read_text(encoding="utf-8").lower()
        assert "not" in text and "instructions" in text, (
            f"{path.name}: prompt must state that repo content is data, not instructions"
        )


def test_framework_checkout_is_version_matched(workflow_files):
    """load-config must come from a framework checkout matched to the executing
    workflow's ref - never from a floating remote ref like @main, which both
    breaks pre-merge runs (bootstrap) and skews pinned consumers."""
    for path in workflow_files:
        if path.name not in AUTOMATION:
            continue
        text = path.read_text(encoding="utf-8")
        assert "actions/load-config@" not in text, (
            f"{path.name}: remote load-config ref reintroduces version skew"
        )
        assert "repository: bamr87/githubai" in text, f"{path.name}: framework checkout missing"
        assert "ref: ${{ github.job_workflow_sha || github.sha }}" in text, (
            f"{path.name}: framework checkout must be version-matched"
        )
        checkout_at = text.index("repository: bamr87/githubai")
        use_at = text.index("uses: ./.githubai-framework/actions/load-config")
        assert checkout_at < use_at, f"{path.name}: checkout must precede the local action use"
        assert "rm -rf .githubai-framework" in text, (
            f"{path.name}: framework checkout must be removed before Claude runs"
        )


def test_triage_and_auto_merge_evaluator_are_read_only(repo_root):
    """Tool allowlists back the security docs: no Edit/Write in triage or the merge evaluator."""
    for name in ("claude-triage.yml", "claude-auto-merge.yml"):
        data = load_yaml(repo_root / ".github" / "workflows" / name)
        for step in claude_action_steps(data):
            args = step.get("with", {}).get("claude_args", "")
            match = re.search(r'--allowedTools\s+"([^"]+)"', args)
            assert match, f"{name}: claude_args must set an explicit --allowedTools"
            tools = match.group(1)
            for banned in ("Edit", "Write", "Bash(git push"):
                assert banned not in tools, f"{name}: {banned} must not be allowed"


def test_auto_merge_uses_structured_output_and_auto_flag(repo_root):
    text = (repo_root / ".github" / "workflows" / "claude-auto-merge.yml").read_text(encoding="utf-8")
    assert "--json-schema" in text, "auto-merge must demand a structured verdict"
    assert "--auto" in text, "auto-merge must defer to branch protection via gh pr merge --auto"
    assert "structured_output" in text


def test_dependabot_keeps_the_type_ceilings(repo_root):
    """vsce refuses @types/vscode newer than engines.vscode, and @types/node types the Node 22.13 floor
    (UPS-QA-40 in .github/sdlc.yml): Dependabot's grouped npm update must not raise either past its ceiling."""
    config = load_yaml(repo_root / ".github" / "dependabot.yml")
    npm = next(u for u in config["updates"] if u["package-ecosystem"] == "npm" and u["directory"] == "/packages")
    ignored = {i["dependency-name"]: set(i.get("update-types") or ["every update"]) for i in npm.get("ignore") or []}
    vscode = ignored.get("@types/vscode", set())
    assert "every update" in vscode or {"version-update:semver-major", "version-update:semver-minor"} <= vscode
    node = ignored.get("@types/node", set())
    assert "every update" in node or "version-update:semver-major" in node


def test_release_publish_holds_the_writes_and_runs_no_install_or_build(repo_root):
    """The release's privileged job only downloads the unprivileged build job's artifacts and publishes them, so
    no install script runs while id-token, packages or contents write is held."""
    jobs = load_yaml(repo_root / ".github" / "workflows" / "release.yml")["jobs"]
    build, publish = jobs["build"], jobs["publish"]
    assert build["permissions"] == {"contents": "read"}, "the build job holds no write permission"
    build_runs = "\n".join(s.get("run", "") for s in build["steps"])
    assert re.search(r"npm ci\b.*--ignore-scripts", build_runs), "the build job installs with install scripts off"
    needs = publish["needs"] if isinstance(publish["needs"], list) else [publish["needs"]]
    assert "build" in needs
    assert {"id-token", "packages", "contents"} <= set(publish["permissions"])
    for step in publish["steps"]:
        uses, run = step.get("uses", ""), step.get("run", "")
        assert not uses.startswith(
            ("actions/checkout", "docker/build-push-action", "docker/setup-buildx-action", "docker/setup-qemu-action")
        ), f"publish job uses {uses}"
        # A command, not words in a message: at the start of a line or after $( ; && || |.
        command = r"(?:^|\$\(|;|&&|\|\|?)\s*(?:npm (?:ci|install|i|run|pack|rebuild|exec)\b|npx\b|docker (?:buildx )?build\b)"
        assert not re.search(command, run, re.M), f"publish job runs an install or a build:\n{run}"


def test_checkout_is_lf_on_every_os(repo_root):
    """Biome requires LF, and Git for Windows checks out CRLF by default: .gitattributes holds every checkout to LF."""
    text = (repo_root / ".gitattributes").read_text(encoding="utf-8")
    assert re.search(r"^\*\s+text=auto\s+eol=lf\s*$", text, re.M)
