# packages — the githubai product

> One TypeScript npm workspace holds the engine, the GitHub client, the hostable core, the `githubai` command, the web UI and the VS Code extension; every surface runs the same `createApp` (constitution I8, ADR 0007).

The workspace root is this directory, not the repository root, so no `package.json` sits at the top of the repository (ADR 0007 decision 1). Run every command below from `packages/`, or from the repository root with `npm --prefix packages …`. The contracts between the packages, the ownership of each and the version notes are in [CONTRACTS.md](CONTRACTS.md); the provenance of every file ported from the bamr87 hub is in [PORTED.yml](PORTED.yml).

## Layers

Each layer imports only the layers to its left; `tests/test_product_contract.py::test_layering` fails on an import against the order.

| Package | Name | What it is | Runs where |
| --- | --- | --- | --- |
| `engine/` | `@bamr87/githubai-engine` | The `/api/v1` document schemas (zod), the read models (the PR queue's rows, checks, readiness, gate, who moves next), the plan protocol, the workspace `Policy`, the lane denylist | Anywhere: it imports no `node:` module and calls no `fetch`, and its compile settings make either a type error |
| `github/` | `@bamr87/githubai-github` | The thin GitHub client (REST, GraphQL, pagination, ETag cache, rate budget, typed errors) and the fixture client behind `--demo` | Anywhere with a `fetch` |
| `core/` | `@bamr87/githubai-core` | `createApp(deps)`: the Hono app with the routes, guards, plans, audit and store | Node, the VS Code extension host, a browser tab |
| `cli/` | `@bamr87/githubai-cli`, published as `githubai` | `githubai serve`, `doctor`, `version`; bundled with esbuild so the published manifest declares no dependency | Node 22.13 or newer on macOS, Linux, Windows and in the container |
| `web/` | `@bamr87/githubai-web` | The React UI (the Harness Console's information architecture, keymap and token roles on Tailwind v4 and shadcn/ui), built for the browser and for the webview | A browser, the VS Code webview |
| `vscode/` | `githubai` (publisher `bamr87`) | The extension: the core in-process, the UI in a webview, a postMessage bridge, native modal confirms | VS Code 1.101 or newer and its forks |

`engine`, `github` and `core` are consumed as TypeScript source (their `exports` point at `src/index.ts`); the bundlers (Vite, esbuild, Vitest) compile them where they are used, so they have no build step of their own.

## Commands

| Command | What it does |
| --- | --- |
| `npm ci` | Installs from the committed `package-lock.json` (a recorded deviation, ADR 0007 decision 9) |
| `npm run check` | The gate: `lint`, `typecheck`, `test`, `build`, in that order |
| `npm run lint` | Biome: lint, format and import order for TS, TSX, JS, JSON and CSS (`npm run format` writes the fixes) |
| `npm run typecheck` | `tsc -b` over every project in `tsconfig.json` |
| `npm test` | Vitest over every package (`vitest.config.ts` lists them as projects) |
| `npm test -w engine` | One package's tests, with that package's own `vitest.config.ts` |
| `npm run test:coverage` | The same with V8 coverage into `coverage/`; fails when the engine's line coverage is under 90 % (NFR13) |
| `npm run build` | `web`, then `cli` (which bundles the web assets), then `vscode` |
| `npm run e2e` | After `npm run build` and `npx playwright install chromium`: Playwright and axe against `githubai serve --demo` at 1280 and 360 px, the plan flow and the evidence screenshots (`web/e2e/`, `npm run e2e -w web`), then the VS Code panel in Chromium under its own CSP (`vscode/test/webview.browser.test.ts`, `npm run e2e -w vscode`) |
| `npm run dev` | Vite on :5173, proxying `/api` to a core on :4400 |
| `npm run build:dev -w vscode` | The extension with source maps, for F5 ("Run the extension" in `.vscode/launch.json`) |
| `npm run package -w vscode` | `vsce package` into `vscode/githubai.vsix` |

## Entry points

| Surface | Entry point |
| --- | --- |
| The core | `core/src/app.ts` `createApp(deps)`; the host's dependencies are `core/src/types.ts` `CoreDeps` |
| The command | `cli/src/bin.ts` (which runs `cli/src/main.ts`), bundled by `cli/build.mjs` into `cli/dist/githubai.mjs` with the web UI in `cli/dist/web/` and the published manifest `cli/dist/package.json` |
| The web app | `web/index.html` and `web/src/entries/web.tsx` |
| The webview | `web/webview.html` and `web/src/entries/webview.tsx` |
| The extension | `vscode/src/extension.ts`, bundled by `vscode/esbuild.mjs` into `vscode/dist/extension.cjs` |
| The wire contract | `engine/src/schemas.ts` (the documents) and `engine/src/policy.ts` (the policy) |

## Running it

```bash
cd packages && npm ci && npm run build
node cli/dist/githubai.mjs serve --demo --open      # fixtures of the fictional acme organization, no token, no network
node cli/dist/githubai.mjs serve --open             # your own github.com data: GH_TOKEN, GITHUB_TOKEN or `gh auth token`
```

The container, a GitHub Enterprise Server and the VS Code extension are in [docs/getting-started.md](../docs/getting-started.md), and the release artifacts in [docs/rebuild-plan.md](../docs/rebuild-plan.md) § 7; where the build departs from that plan is in [CONTRACTS.md](CONTRACTS.md).
