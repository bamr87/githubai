<!-- kit: community v0.1.0 · the fleet default SECURITY policy (UPS-REPO-14), extended with githubai's scope. -->

# Security Policy

> Which githubai versions get security fixes, how to report a vulnerability privately, how soon you hear back, and what the policy covers.

## Supported versions

| Version | Supported |
| --- | --- |
| The [latest release](https://github.com/bamr87/githubai/releases/latest), and `main`, which installed workflow stubs reference by default | ✅ |
| Anything older | ❌ |

Security fixes land on `main` first and ship as patch releases through release-please. A repository pinned to an older tag with the installer's `--ref` gets a fix by moving to the latest release. The same holds for a pinned `githubai@<version>` command, `.vsix` or `ghcr.io/bamr87/githubai:<version>` image: move to the latest release.

## Reporting a vulnerability

**Do not open a public issue.** Report privately through GitHub's [private vulnerability reporting](https://docs.github.com/en/code-security/security-advisories/guidance-on-reporting-and-writing-information-about-vulnerabilities/privately-reporting-a-security-vulnerability) on [bamr87/githubai](https://github.com/bamr87/githubai/security) (**Security → Report a vulnerability**), or email **amr.abdel@gmail.com**.

Please include the affected component (see [Scope](#scope)), the version or commit, what an attacker can do, and the steps to reproduce.

## Response window

You will get an acknowledgement **within 7 days**. We then agree a fix timeline with you, and credit you in the advisory unless you ask us not to.

## Scope

This policy covers everything githubai ships: the product, which people run with their own GitHub tokens, and the code it ships into the repositories that adopt its lanes.

- the product workspace in `packages/`: the engine and the GitHub client (`packages/engine`, `packages/github`), the hostable core (`packages/core`), the `githubai` command and its published bundle (`packages/cli`), the web UI (`packages/web`) and the VS Code extension (`packages/vscode`);
- the `Dockerfile` and the container image it builds, `ghcr.io/bamr87/githubai`;
- the reusable workflows, `.github/workflows/claude.yml` and `.github/workflows/claude-*.yml`, and the stubs in `template/workflows/` that call them;
- the composite actions `actions/load-config/` and `actions/agent-identity/`;
- the installer, `setup/install.sh`;
- the GitHub App relay, `app/relay/`, while it exists (it is frozen and is replaced in 1.0), and the agent identity App in `app/identity/`.

[docs/security.md](docs/security.md) describes how these handle credentials, authorization and untrusted issue and pull request content, including the core's threat model. [docs/DATA-HANDLING.md](docs/DATA-HANDLING.md) lists what the core stores and what it never stores, and [app/DATA-HANDLING.md](app/DATA-HANDLING.md) does the same for the relay. A way around any of them is a vulnerability under this policy: for example a GitHub token or the launch key reaching a store, a file, a log or the VS Code webview, a write applied through githubai's web UI, VS Code panel or MCP tools without a person's confirmation, a write against state that moved, an audit `via` a client can choose, or a request from another origin reaching a local core. The known limitations docs/security.md lists (among them, that the HTTP API applies a plan for any caller holding a key or token that could make the same write anyway) are documented trade-offs; a report showing one is worse than described is in scope.

Out of scope: flaws in GitHub, GitHub Actions, VS Code or `anthropics/claude-code-action` themselves, which belong to those projects, and a deployment that ignores the documented bind rules (for example a core exposed on a network over plain HTTP without TLS).
