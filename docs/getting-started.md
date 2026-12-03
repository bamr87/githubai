# Getting started

> Three ways into githubai's console (the command on any OS, the container, the VS Code extension) and the unchanged one-command install of the Claude lanes into a repository.

githubai has two halves you can use separately. The **console** shows your repositories, issues, Actions runs and every open pull request across a workspace, and turns each write into a plan you preview and confirm. It runs as a command on macOS, Linux or Windows, as a container, or inside VS Code. The **Claude lanes** are reusable GitHub Actions workflows you install into a repository; they need nothing running anywhere.

What works today is a clone of this repository: the command and the container below are built from it. The published package and image arrive with the 0.8.0 release ([after the release](#after-the-080-release-is-published)); the launch commands for those name an exact version, as every githubai document does (constitution I14).

## 1. The command, on any OS

You need Node.js 22.13 or newer and a clone. Build it once, then try it on recorded fixtures of a fictional `acme` organization, with no token and no network:

```bash
git clone https://github.com/bamr87/githubai && cd githubai/packages
npm ci && npm run build
node cli/dist/githubai.mjs serve --demo --open
```

Then on your own data. For github.com, githubai uses `GH_TOKEN`, then `GITHUB_TOKEN`, then the token of the [GitHub CLI](https://cli.github.com/) if you are signed in to it:

```bash
gh auth login                                   # once, if you have not already
node cli/dist/githubai.mjs serve --open         # binds 127.0.0.1:4400 and opens a one-time URL
node cli/dist/githubai.mjs doctor               # token source and kind, scopes, rate limit, data directory
```

The URL `serve` opens carries a per-launch token after `#`. That token, not your GitHub token, is what the page uses to talk to the core, and it changes every time the core starts. It is held in memory only and never written to disk; `--open` hands the whole URL to your system's browser opener, which [security.md](security.md#known-limitations) lists as a known limitation on a machine shared with other users. The header's workspace switcher lists your account and every organization your token can see (a classic token with neither `read:org` nor `user` lists only your own account, and the switcher's tooltip says why); **Repos**, a repository's page (issues, pull requests, runs, workflows) and the **PR queue** read live. An organization that enforces SAML single sign-on and has not authorized your token shows GitHub's own **Authorize on GitHub** link instead of its data. A busy workspace's PR queue fills in over a few requests, newest first, and says how much is not read yet until it is complete. "Re-run failed jobs" (offered for a failed, cancelled or timed-out run GitHub can still re-run, within 30 days) and "Cancel" on a run show a preview first and apply only after you confirm; the **Audit** page lists what was applied.

For a GitHub Enterprise Server, pass its address with `--api-url https://ghe.example.com` (or `GITHUBAI_API_URL`). `GH_TOKEN` and `GITHUB_TOKEN` are github.com credentials and are never sent there: githubai uses `GH_ENTERPRISE_TOKEN`, then `GITHUB_ENTERPRISE_TOKEN`, then `gh auth token --hostname ghe.example.com`. GitHub Enterprise Cloud with data residency (`https://<name>.ghe.com`) is treated the same way, although `gh` itself sends `GH_TOKEN` there: set `GH_ENTERPRISE_TOKEN` or sign in with `gh auth login --hostname <name>.ghe.com`. An `http://` API address is refused unless its host is loopback (`127.0.0.1`, `localhost` or `[::1]`), so a token never crosses a network unencrypted.

## 2. The container

Build the image from the repository root. It runs the same bundle as a non-root user, on port 4400, with its state in `/data`:

```bash
docker build -t githubai .
docker run --rm -p 127.0.0.1:4400:4400 githubai serve --demo --host 0.0.0.0
```

With no arguments it starts in **bring-your-own-token** mode: the Connect page asks each browser tab for its own GitHub token (a fine-grained token works), the core keeps none, and two people using one container see only their own plans and audit rows.

```bash
docker run --rm -p 4400:4400 -v githubai-data:/data githubai
```

From the machine that runs Docker, open http://127.0.0.1:4400 (or `localhost`, on whatever port you map). The core answers only the `Host` names it knows, which defeats DNS rebinding: the loopback names on any port, plus any name you add. To reach it by a server's name or address, or through a proxy, name that host when you start it; every other `Host` gets 421:

```bash
docker run --rm -p 4400:4400 -v githubai-data:/data -e GITHUBAI_ALLOWED_HOSTS=githubai.example.com githubai
```

`GITHUBAI_ALLOWED_HOSTS` takes a comma-separated list of `host` or `host:port` entries; outside a container, `githubai serve --allowed-host githubai.example.com` does the same and can be repeated.

To run it for one person on a server with that person's token, set an access key, which the core then requires on every request and never prints:

```bash
docker run --rm -p 4400:4400 -e GH_TOKEN -e GITHUBAI_ACCESS_KEY -e GITHUBAI_ALLOWED_HOSTS=githubai.example.com githubai serve --host 0.0.0.0
```

The core speaks plain HTTP. Anywhere but your own machine, put it behind TLS (a reverse proxy or your platform's ingress), because bring-your-own-token requests carry tokens. Start the core with the proxy's public name in `GITHUBAI_ALLOWED_HOSTS`, and let the proxy pass the browser's `Host` header through unchanged: the core compares a write's `Origin` with that `Host`, so a proxy that rewrites `Host` breaks every write. Caddy, Traefik and ingress-nginx pass it by default; with plain nginx, set `proxy_set_header Host $http_host;`, which keeps a non-default port.

## After the 0.8.0 release is published

The release publishes the command to npm and the image to the GitHub Container Registry, so the same steps run without a clone:

```bash
npx githubai@0.8.0 serve --demo --open
npx githubai@0.8.0 serve --open
docker run --rm -p 4400:4400 -v githubai-data:/data ghcr.io/bamr87/githubai:0.8.0
```

Publishing needs two things from the maintainer: the repository's `NPM_TOKEN` secret (without it the release skips npm) and the `ghcr.io/bamr87/githubai` package made public after its first push (until then anonymous pulls are denied). Run `npx githubai@0.8.0` only once the [release page](https://github.com/bamr87/githubai/releases) lists the npm package. Every container example above works with `ghcr.io/bamr87/githubai:0.8.0` in place of `githubai`.

## 3. The VS Code extension

The extension runs the core inside VS Code on the editor's own GitHub sign-in and shows the same pages in a panel. It opens no port, and the panel never holds your token.

1. From a clone, after the build in § 1, run `npm run package -w vscode` in `packages/` and install `packages/vscode/githubai.vsix` with **Extensions: Install from VSIX…**. After the 0.8.0 release is published, install `githubai-0.8.0.vsix` from the [release](https://github.com/bamr87/githubai/releases) the same way (Marketplace and Open VSX publishing follows in 0.9.0).
2. Run **githubai: Open** from the Command Palette and allow the GitHub sign-in it asks for (`repo` and `read:org`).
3. Applying a plan asks in a native VS Code dialog.

To develop it, open the repository in VS Code and press F5 on **Run the extension** ([.vscode/launch.json](../.vscode/launch.json)).

## 4. The Claude lanes in a repository

This half is unchanged from v1 and needs no core. You need a repository you maintain, the GitHub CLI signed in, and a Claude subscription.

From the repository's root:

```bash
curl -fsSL https://raw.githubusercontent.com/bamr87/githubai/main/setup/install.sh | bash -s -- --labels
```

This detects your repository type, writes thin workflow stubs to `.github/workflows/` (they call this repository's reusable workflows, so your copy stays small), a starter `.github/githubai.yml`, a starter `CLAUDE.md` and, with `--labels`, the label taxonomy. Nothing existing is overwritten without `--force`; `--dry-run` previews. Pin to a release with `--ref <tag>`, and pick the type explicitly with `--profile library|webapp|service|cli|github-action|docs|data|template` if detection guesses wrong.

Authenticate with a Claude Code OAuth token, the only credential the lanes accept:

```bash
claude setup-token                        # from Claude Code; prints an OAuth token
gh secret set CLAUDE_CODE_OAUTH_TOKEN     # paste it
```

Organizations can set it once as an organization secret. Then install the [Claude GitHub App](https://github.com/apps/claude) on the repository: `claude-code-action` uses it for branch, comment and pull request operations.

Edit `.github/githubai.yml`: confirm `repo.type`, write a real `repo.purpose` in one sharp sentence, and set `standards.test_command` so implemented pull requests arrive tested. Commit and push. Then:

- **Open an issue**: the triage lane labels it, checks for duplicates, asks clarifying questions if needed, and marks it `claude:triaged`.
- **Apply `claude:implement`** to a triaged issue: Claude builds it on a `claude/` branch and opens a pull request that closes the issue, with test evidence in the body.
- **Open a pull request** (or mark one ready): Claude reviews it against your repository type's standards with inline findings and a verdict. The `claude:review` label re-runs it.
- **Label a minor pull request `claude:auto-merge`** (or wait for Dependabot): the safety gate evaluates it read-only, and low-risk verdicts are approved and auto-merged once your required checks pass. It is off by default; enable `automation.auto_merge` after reading [security.md](security.md).
- **Weekly**: maintenance files capped, deduplicated issues (docs drift, TODOs, a dependency report) and keeps a "Repo health report" issue current.
- **Push a `v*` tag**: categorized release notes appear as a draft release.
- **Mention `@claude`** in an issue or pull request comment for interactive help; label anything `claude:skip` to keep automation away from it.

To uninstall, delete the stub workflows (and labels). To pause one lane while keeping the files, set `automation.<area>.enabled: false` in `githubai.yml`; `claude:skip` excludes individual items. The console reaches these lanes only through labels you apply as yourself; it never dispatches the implement or auto-merge lanes directly.
