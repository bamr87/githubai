# githubai — GitHub and AI across the SDLC

> githubai integrates GitHub and AI across the software-delivery life cycle wherever you work: one engine behind a web app, a VS Code extension, a hostable core for any OS or container, a CLI and MCP, plus Claude Code lanes that run inside GitHub Actions, with a person in charge of every write ([constitution](docs/constitution.md) § 1).

[![CI](https://github.com/bamr87/githubai/actions/workflows/ci.yml/badge.svg)](https://github.com/bamr87/githubai/actions/workflows/ci.yml) [![License](https://img.shields.io/github/license/bamr87/githubai)](LICENSE)

## Overview

Working across many repositories and organizations means many tabs, no single view of what waits on whom, and writes that are easy to fire by mistake. githubai gives you one console for core GitHub work, for any account, organization or repository: your repositories, issues, Actions runs and every open pull request in a workspace, with who moves next and why. Every write it makes is a plan you preview, confirm and can audit, made with your own token, so GitHub's permissions decide.

AI comes in two places, and githubai itself calls no model. The **Claude lanes** run in each repository's own GitHub Actions on that repository's own `CLAUDE_CODE_OAUTH_TOKEN`: triage, label-gated implementation, review, a guarded auto-merge, weekly maintenance and release drafting. **Your own agent** (Claude Code, VS Code agent mode, Cursor) reads through githubai's MCP tools and proposes plans that a person applies (from 0.9.0).

The console's design comes from the Harness Console, the console its maintainer uses to run his own few dozen repositories (the [bamr87 hub](https://github.com/bamr87/bamr87)), generalized for any repository or organization: the same information architecture, keymap and dense tables, on an open toolkit (Tailwind, shadcn/ui, Radix).

## Surfaces

| Surface | What it is | Since |
| --- | --- | --- |
| **The command** | `githubai serve` on macOS, Linux or Windows (Node 22.13 or newer): the core and the web UI on 127.0.0.1:4400, with your `gh` login or `GH_TOKEN`; `githubai doctor` | 0.8.0 |
| **The container** | The repository's `Dockerfile` (published as `ghcr.io/bamr87/githubai`), multi-arch, non-root: bring-your-own-token by default, so each user's browser tab brings its own token and the core keeps none | 0.8.0 |
| **The web app** | The React UI the core serves: Home, Repos, a repository (issues, pull requests, runs, workflows), the PR queue, Audit; the ⌘K palette and keymap | 0.8.0 |
| **VS Code** | The extension `bamr87.githubai`: the same core in-process on the editor's GitHub sign-in, the same pages in a panel, native confirms; no port, and the panel never holds your token | 0.8.0 (panel), 0.9.0 (trees, status bar, MCP) |
| **CLI and MCP** | `githubai <command> --json` and `githubai mcp` for any MCP client; agents propose, people apply | 0.9.0 |
| **Browser-direct** | The web app with the core running in your tab against api.github.com | 0.9.0 |
| **GitHub itself** | The reusable `claude-*.yml` lanes, profiles and the one-command installer | kept from v1 |

What ships in each release, and what comes after, is in the [rebuild plan](docs/rebuild-plan.md) and the [PRD](docs/PRD.md).

## Quick start

What works today is a clone. You need Node.js 22.13 or newer; this builds the command and the web UI, then serves them on recorded fixtures of a fictional organization, with no token and no network:

```bash
git clone https://github.com/bamr87/githubai && cd githubai/packages
npm ci && npm run build
node cli/dist/githubai.mjs serve --demo --open
```

On your own github.com data, githubai reads `GH_TOKEN`, then `GITHUB_TOKEN`, then your GitHub CLI login (a GitHub Enterprise Server takes its own token: see [getting started](docs/getting-started.md)):

```bash
gh auth login
node cli/dist/githubai.mjs serve --open
```

In a container built from the repository root, where each browser tab connects with its own token:

```bash
docker build -t githubai .
docker run --rm -p 4400:4400 -v githubai-data:/data githubai
```

Open it at http://127.0.0.1:4400 on the machine that runs it. To reach it by another name (a server, or a TLS proxy in front of it), add `-e GITHUBAI_ALLOWED_HOSTS=githubai.example.com`: the core answers any other `Host` with 421.

After the 0.8.0 release is published, the same runs without a clone as `npx githubai@0.8.0 serve --demo --open` and `docker run --rm -p 4400:4400 -v githubai-data:/data ghcr.io/bamr87/githubai:0.8.0`, and the VS Code extension installs from `githubai-0.8.0.vsix` on the [release](https://github.com/bamr87/githubai/releases) (then run **githubai: Open**). Publishing needs two things from the maintainer: the repository's `NPM_TOKEN` secret, without which the release skips npm, and the `ghcr.io/bamr87/githubai` package made public after its first push, without which anonymous pulls are denied. Run `npx githubai@0.8.0` only once the release page lists the npm package.

The Claude lanes in any repository, in about two minutes:

```bash
curl -fsSL https://raw.githubusercontent.com/bamr87/githubai/main/setup/install.sh | bash -s -- --labels
claude setup-token && gh secret set CLAUDE_CODE_OAUTH_TOKEN
```

Every path is explained in [docs/getting-started.md](docs/getting-started.md).

## How a write works

1. You choose an action, say "Re-run failed jobs" on a run. githubai reads the run's current state and shows a preview: the target, what it observed, what the action will do, and a plan id that covers all of it.
2. You confirm in githubai's dialog (a native modal in VS Code).
3. githubai reads the run again. If anything changed since the preview, it refuses and says what moved; if you no longer have permission, or the plan is older than 15 minutes, or it was made by someone else, it refuses too.
4. It writes with your own token and records an audit row: who, where, how the request authenticated (`via`: the VS Code panel, the launch or access key, your own bearer token, or demo), what, and the outcome. The core works out `via` itself; a client cannot choose it.

The confirm is enforced by the surfaces githubai ships: the web dialog, the VS Code modal (which drops any confirm the panel sends) and, from 0.9.0, MCP tools with no apply tool. The HTTP API itself applies a plan for anyone holding a credential that could make the same write on GitHub anyway (the launch key, the access key, or their own token), so a script with your key is not stopped by it. No token is stored at rest and no GitHub text is stored at all. [docs/security.md](docs/security.md) and [docs/DATA-HANDLING.md](docs/DATA-HANDLING.md) give the full model.

## The Claude lanes

Seven reusable workflows cover the life cycle, from first issue to release:

| Workflow | Trigger | What Claude does |
| --- | --- | --- |
| [`claude.yml`](.github/workflows/claude.yml) | `@claude` mention, issue assignment | Interactive: answers, fixes, implements whatever you ask |
| [`claude-triage.yml`](.github/workflows/claude-triage.yml) | Issue opened or reopened | Labels type, priority and size, finds duplicates, asks clarifying questions |
| [`claude-implement.yml`](.github/workflows/claude-implement.yml) | `claude:implement` label | Builds the issue on a branch, runs your tests, opens a pull request |
| [`claude-review.yml`](.github/workflows/claude-review.yml) | Pull request opened or ready, `claude:review` label | Reviews against your repository type's standards, inline comments and a verdict |
| [`claude-auto-merge.yml`](.github/workflows/claude-auto-merge.yml) | `claude:auto-merge` label, trusted bot pull requests | A read-only safety verdict; approves and enables auto-merge only for low-risk minor changes |
| [`claude-maintenance.yml`](.github/workflows/claude-maintenance.yml) | Weekly cron, manual | Docs drift, a TODO sweep, a dependency report, stale nudges, a health report |
| [`claude-release.yml`](.github/workflows/claude-release.yml) | Tag push, manual | Categorized release notes; version-bump release pull requests |

Each is a reusable workflow (`workflow_call`) that installed repositories call at a ref: behavior in [docs/workflows.md](docs/workflows.md), the generated contract in [docs/reference/workflows.md](docs/reference/workflows.md). Standards come from repo-type [profiles](profiles/) (library, webapp, service, cli, github-action, docs, data, template) merged with your `.github/githubai.yml` ([docs/configuration.md](docs/configuration.md)). Labels are the control plane: `claude:implement` authorizes work, `claude:auto-merge` nominates a pull request for the merge lane, `claude:skip` opts anything out, `claude:needs-human` is Claude asking for you. The console reaches these lanes only through labels you apply as yourself.

Every lane authenticates with `CLAUDE_CODE_OAUTH_TOKEN` only (from `claude setup-token`, included in Claude subscriptions). Optionally, your own [agent identity App](app/identity/README.md) makes every lane write as your bot, so the agent's work is authored by the agent and approved by you. Org-wide routing through a GitHub App relay ([app/](app/README.md)) is frozen while the core's webhook router replaces it in 1.0.

## Documentation

The [docs index](docs/README.md) lists every document with a one-line summary. Start with [getting started](docs/getting-started.md); then the [architecture](docs/architecture.md), the [security model](docs/security.md), [data handling](docs/DATA-HANDLING.md), the [configuration schema](docs/configuration.md) and [workflow behavior](docs/workflows.md). The rules are the [constitution](docs/constitution.md) and the requirements the [PRD](docs/PRD.md); decisions are in [docs/adr/](docs/adr/README.md). The Django/React application that lived here before v0.6 was replaced long ago; [docs/migration-v0.md](docs/migration-v0.md) maps where each capability went.

## Project structure

```text
packages/            the product: engine, github, core, cli, web, vscode (npm workspace root)
.github/workflows/   the reusable claude-*.yml lanes + this repo's CI and release
actions/             load-config (profile + repo config) and agent-identity
profiles/            repo-type standards
template/            what the installer copies into adopting repos
setup/install.sh     the one-command installer
app/                 the GitHub App relay (frozen until 1.0) and the agent identity App
docs/                constitution, PRD, architecture, security, data handling, ADRs; reference/ is generated
features/            the feature catalog
verify/              how to run the app as a user and the user scenarios
tests/               pytest for the Actions half and the repository contracts
tools/               docs generators, the prose gate, the hub parity and drift tools
Dockerfile           the container image
```

This repository runs its own lanes, configured by [.github/githubai.yml](.github/githubai.yml).

## Development

```bash
cd packages && npm ci && npm run check    # biome, typecheck, tests, build
node cli/dist/githubai.mjs serve --demo --open
cd .. && pip install -r requirements-dev.txt && python3 -m pytest -q
```

The full command list, conventions, sync duties and invariants for people and AI agents are in [AGENTS.md](AGENTS.md).

## Contributing

Contributions are welcome by pull request. Use [Conventional Commits](https://www.conventionalcommits.org/) and keep CI green. The fleet-wide workflow is described in the hub's [CONTRIBUTING.md](https://github.com/bamr87/bamr87/blob/main/CONTRIBUTING.md). AI agents start with [AGENTS.md](AGENTS.md); [CLAUDE.md](CLAUDE.md) imports it for Claude Code.

Found a vulnerability? Report it privately as [SECURITY.md](SECURITY.md) describes, never in a public issue.

## Changelog

Notable changes are recorded in [CHANGELOG.md](CHANGELOG.md); the full record is in the [commit history](https://github.com/bamr87/githubai/commits/main).

## License

Released under the [MIT License](LICENSE).

---

<!-- bamr87-portfolio-footer -->
Part of the [bamr87 portfolio](https://github.com/bamr87) — browse every project on [Amr's GitHub profile](https://github.com/bamr87).
