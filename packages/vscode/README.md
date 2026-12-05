# githubai for VS Code

> Repositories, issues, workflow runs and the pull-request queue of any GitHub account or organization, in a VS Code panel, on the editor's own GitHub session. Every write is a plan you preview, then confirm in a VS Code dialog.

The extension runs githubai's core inside the extension host and shows the same web UI the `githubai` command serves, in a webview. It opens no port, needs nothing else installed, and never hands your GitHub token to the page.

## Commands

| Command | What it does |
| --- | --- |
| githubai: Open (`githubai.open`) | Opens the githubai panel (or brings it forward) |
| githubai: Sign in to GitHub (`githubai.signIn`) | Asks VS Code for a GitHub session with the `repo` and `read:org` scopes |
| githubai: Refresh (`githubai.refresh`) | Reads everything in the panel again |

## How it keeps your token

- The core reads the token from VS Code's GitHub session for each request, silently, and acts with it on GitHub; nothing else holds it.
- The panel's page has no network at all (its Content-Security-Policy is `default-src 'none'; connect-src 'none'`, scripts only by a per-render nonce). It asks the extension for data by message, and no message carries a token.
- The extension forwards only reads under `/api/v1/` and the two plan writes, with an allowlist of headers.
- Applying a plan always asks you in a VS Code modal dialog first, with the plan as the core describes it. A confirmation the page sends by itself is ignored. GitHub is read again before anything is written, and the write is refused if anything moved.
- Each applied operation is recorded in the extension's global storage as `audit.jsonl` (readable only by you), with ids, states and digests, never GitHub text or a token.

## Development

From `packages/` in the githubai repository: `npm run build -w web` (the webview build), then `npm run build -w vscode` (minified) or `npm run build:dev -w vscode` (with source maps). Press F5 on "Run the extension" in the repository's launch configurations, and run "githubai: Open". `npx @vscode/vsce package --no-dependencies -o githubai.vsix` in `packages/vscode` packs `dist/`, this README and the licence (`.vscodeignore`).

| File | What it holds |
| --- | --- |
| `src/extension.ts` | Activation, the three commands, the panel |
| `src/host.ts` | The core in-process: the session token provider, the memory store, the JSONL audit file, the output-channel log |
| `src/bridge.ts` | The message relay: paths, methods and headers allowed, the native confirm of every apply |
| `src/webview.ts` | The panel's HTML and its nonce CSP |
| `esbuild.mjs` | The bundle (`dist/extension.cjs`, only `vscode` external), the copied webview build, the third-party notices |
| `test/` | Vitest with a `vscode` mock (`vscode.mock.ts`): the bridge, the page, the manifest |
