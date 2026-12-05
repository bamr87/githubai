# githubai

> The `githubai` command: the hostable core and the web UI on macOS, Linux or Windows, for any GitHub account, organization or repository. Every write is a plan you preview and confirm. Published to npm as `githubai`, bundled into one file that declares no dependencies.

Requires Node 22.13 or newer. Run it with an exact version, `npx githubai@<version> serve --demo`, or from a checkout after `npm ci && npm run build` in `packages/`: `node cli/dist/githubai.mjs serve --demo`.

## Commands

| Command | What it does |
| --- | --- |
| `githubai serve --demo` | The whole UI on the fictional `acme` organization: no token, no network |
| `githubai serve` | Your own repositories, issues, runs and PR queue on 127.0.0.1:4400, acting as your own GitHub token; prints an address whose `#key=` fragment is a one-time key for this launch |
| `githubai serve --host 0.0.0.0` | A network bind: bring-your-own-token mode (each person connects their own token on the Home page), or local mode behind `GITHUBAI_ACCESS_KEY` |
| `githubai doctor` | Runtime, mode, token source and kind, scopes, rate limit and data dir; never the token |
| `githubai version` | The version (`--json` for the runtime too) |

## serve

| Flag | Default | Meaning |
| --- | --- | --- |
| `--demo` | off | Demo mode |
| `--host ADDR` | `127.0.0.1` | The address to listen on |
| `--port N` | `4400` | The port; `0` picks a free one |
| `--mode MODE` | local on loopback, byot on a network address | `local`, `byot` or `demo` |
| `--data DIR` | none (memory only) | Keeps `audit.jsonl` (every applied or refused operation) and `server.json` (this core's pid, port, address without the key, mode and version; no credential), both at 0600, and reloads the audit log on the next start |
| `--open` | off | Opens the address in your browser |
| `--check` | off | Starts, reads `/health`, the API (`/api/v1/repos?workspace=acme` in demo) and the page, stops; exits 0 or 1 |
| `--api-url URL` | `https://api.github.com` | A GitHub Enterprise Server, over https (plain http only to a loopback test server) |
| `--allowed-host HOST[:PORT]` | none | Another Host name to answer: the server's own name, or the name a TLS proxy forwards (repeatable; `--allow-host` is the earlier spelling) |
| `--verbose` | off | Logs every request as JSON lines on stderr |

The modes, and what every `/api` request must carry:

| Bind | Mode | Who acts on GitHub | Each request carries |
| --- | --- | --- | --- |
| Loopback (default) | local | Your token: `GH_TOKEN`, `GITHUB_TOKEN`, or `gh auth token` (for `--api-url`: `GH_ENTERPRISE_TOKEN`, `GITHUB_ENTERPRISE_TOKEN`, or `gh auth token --hostname <host>`) | The per-launch key from the printed address |
| Network, without the API host's token variable | byot | The person's own token, typed on the Home page, kept in their tab | Their token as `Authorization: Bearer`, and `GITHUBAI_ACCESS_KEY` when it is set |
| Network, with the API host's token variable | local | Your token | `GITHUBAI_ACCESS_KEY`; `serve` refuses to start without it |
| Anywhere | demo | Nobody: fixtures | Nothing, or `GITHUBAI_ACCESS_KEY` when it is set |

`GITHUBAI_ACCESS_KEY` is read from the environment only, must be at least 16 characters, and is never printed or logged. The core answers only the Host names it was started for (127.0.0.1, localhost and [::1] on any port, the bound address, every interface address on `0.0.0.0`, and `--allowed-host`/`GITHUBAI_ALLOWED_HOSTS`); any other Host gets 421, which defeats DNS rebinding, and the 421 names the refused host and both ways to allow it. On a network bind `serve` prints the names it answers. In a container, pass the public name: `docker run -e GITHUBAI_ALLOWED_HOSTS=githubai.example.com …`.

## Environment

| Variable | Used for |
| --- | --- |
| `GH_TOKEN`, `GITHUB_TOKEN` | The operator's token in local mode for github.com only, in that order; then `gh auth token` |
| `GH_ENTERPRISE_TOKEN`, `GITHUB_ENTERPRISE_TOKEN` | The operator's token for any host other than github.com that `--api-url` names (a GitHub Enterprise Server, or a `*.ghe.com` data-residency host, where `gh` itself would send `GH_TOKEN`), in that order; then `gh auth token --hostname <host>` |
| `GITHUBAI_ACCESS_KEY` | The key every `/api` request must carry, in any mode |
| `GITHUBAI_API_URL` | A GitHub Enterprise Server's API or web address |
| `GITHUBAI_ALLOWED_HOSTS` | More Host names to answer (`host` or `host:port`), comma separated |

`gh` is run as `gh auth token --hostname <host>` with no shell, a 10-second limit, an empty stdin and the token variables removed from its environment; its answer is kept in memory for a minute. A token is never written to disk, logged, printed or passed as an argument.

## Exit codes

`0` done; `1` failed (a check, a doctor that is not connected, a port that could not be bound); `2` a usage error or a configuration `serve` refuses.

## Development

From `packages/`: `npm test -w cli`, `npx tsc -b cli`, `npx biome check cli`, `npm run build -w cli` (after `npm run build -w web`). `build.mjs` bundles `src/bin.ts` with esbuild into `dist/githubai.mjs`, copies `packages/web/dist/web` to `dist/web`, writes `dist/package.json` (named `githubai`, `dependencies: {}`) and `dist/THIRD_PARTY_NOTICES.txt`, and fails when the manifest would declare a dependency, the bundle would import a package at run time, or the web UI is not built. The release publishes `packages/cli/dist`.

| Module | What it holds |
| --- | --- |
| `src/main.ts`, `src/bin.ts` | The command line (`node:util` parseArgs) and the bundle's entry |
| `src/bind.ts` | Bind rules, modes, the Host allowlist |
| `src/serve.ts`, `src/static.ts` | The server, `--check`, `server.json`; the web UI's files and the app's routes |
| `src/tokens.ts` | The operator's token by the API host: `GH_TOKEN`, `GITHUB_TOKEN` (github.com), `GH_ENTERPRISE_TOKEN`, `GITHUB_ENTERPRISE_TOKEN` (an enterprise host), `gh auth token --hostname` |
| `src/deps.ts` | The core's dependencies per mode, the audit file, the JSON log |
| `src/doctor.ts`, `src/version.ts` | `doctor`; the version |
