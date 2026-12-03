# @bamr87/githubai-web

> githubai's React UI: the Harness Console's information architecture, keymap v1 and token roles on Tailwind v4, shadcn/ui, Radix, lucide, cmdk and sonner, built once for a browser tab and once for the VS Code webview.

The core (`@bamr87/githubai-core`) serves the `web` build at `/`; the extension loads the `webview` build into its panel. Both builds run the same pages over a different transport, and neither holds a GitHub token in code it can reach: a tab sends the per-launch key (and, in bring-your-own-token mode, the token the person typed) from its own `sessionStorage`, and the webview sends messages only, which the extension host answers with the core in-process.

## Commands

Run from `packages/`:

| What | Command |
| --- | --- |
| Unit tests (Vitest, jsdom) | `npm test -w web` |
| Typecheck | `npx tsc -b web web/tsconfig.node.json` |
| Both builds | `npm run build -w web` (`dist/web/` and `dist/webview/`) |
| UI development | `npm run dev -w web` (Vite on 127.0.0.1:5173, proxying `/api` and `/health` to a core on :4400, or `GITHUBAI_CORE_URL`) |
| End-to-end (Playwright, axe) | `npm run e2e -w web` (starts `node ../cli/dist/githubai.mjs serve --demo --port 4400`, so build first; or set `GITHUBAI_E2E_URL` to a running core, and `GITHUBAI_E2E_KEY` when it asks for its launch key). Use a fresh demo core for each run: a plan id is computed from the target's state, so a second run against the same core finds `plan.spec.ts`'s re-run already applied |

The e2e suite needs a Chromium for Playwright 1.65 (`npx playwright install --with-deps chromium` in CI). `evidence.spec.ts` writes its screenshots to `test/evidence/rebuild-p0/` at the repository root; with `GITHUBAI_HUB_CONSOLE_URL` set it also captures the hub console's pages for the side-by-side.

## The two builds

| Build | Entry | Base | Output | Router | Transport |
| --- | --- | --- | --- | --- | --- |
| `web` | `index.html`, `src/entries/web.tsx` | `/` | `dist/web/` (hashed assets) | `BrowserRouter` | `http`: same origin, `x-githubai-key` from the `#key=` fragment, `Authorization: Bearer` only in BYOT mode |
| `webview` | `webview.html`, `src/entries/webview.tsx` | `./` | `dist/webview/webview.js` and `webview.css` (fixed names, one chunk) | `MemoryRouter`, its path kept in VS Code's webview state | `postMessage`: `githubai.request` and `githubai.platform` messages to the host (`BridgeInboundSchema`), never a credential |

Both copy the repository's `public/` beside the page; the page loads only the feedback kit's capture script from it, not the widget (see the rules below). The extension writes the panel's own HTML with its nonce CSP and may set `data-route` on `#root` to open a page.

## Layout

| Path | What lives there |
| --- | --- |
| `src/entries/` | The two entries: transport, platform, theme, router |
| `src/app/` | The shell: `routes.tsx` (the one registry that makes the routes, the sidebar, the palette, the keys' section order and the e2e list), `Shell.tsx`, `Sidebar.tsx`, `HeaderParts.tsx`, `CommandMenu.tsx` (⌘K), `keys.ts` and `GlobalKeys.tsx` (keys v1, the hub's keymap), `overlays.ts` (the palette, the key sheet and "Improve this page"), `keyscope.ts`, `workspace.tsx`, `theme.ts`, `ErrorBoundary.tsx`, `pageTitle.ts`, `links.ts` |
| `src/api/` | `client.ts` (typed calls, `ApiError`), `transport.ts` (`http`, `postMessage`), `hooks.ts` (TanStack Query), `types.ts` (the engine's documents, re-exported) |
| `src/components/` | `DataTable.tsx`, `Status.tsx`, `page.tsx`, `Segmented.tsx`, `ConfirmPlan.tsx` (the only confirm before a write), `Feedback.tsx` ("Improve this page"); `ui/` holds the shadcn/ui copies, whose dialogs return focus to their opener |
| `src/pages/` | Home, Repositories, Repository, PR queue (`PrQueue.tsx`, `PrDecide.tsx`, `PrParts.tsx`, `prQueueView.ts`), plans, Audit |
| `src/styles/` | `tokens.css` (the console's role variables from the hub's `tools/fleetcore/theme.py`), `app.css` (Tailwind and the role mapping), `webview.css` (the roles on `--vscode-*`) |
| `src/lib/` | `format.ts`, `ansi.ts`, `prefs.ts` (keys namespaced `githubai.`), `focus.ts` (where focus returns when an overlay closes), `utils.ts` |
| `e2e/` | `smoke.spec.ts`, `keyboard.spec.ts` (a visible focus on every control Tab reaches, light and dark, and focus returning to the opener), `plan.spec.ts`, `evidence.spec.ts`, `helpers.ts`, `routes.ts` |

## Rules this package keeps

- A write is a plan: a page calls `usePlanConfirm().propose(...)`, the core previews it, and only `components/ConfirmPlan.tsx` sends `confirm: true`, from a modal AlertDialog (`src/confirm-source.test.ts`).
- Colours are roles, never hex: secondary text is `text-ink-2` (muted fails AA on the light page), the accent is a ring, a marker and an edge, a primary button is ink on page. Every route passes axe at 1280 and 360 px with no sideways scroll (`e2e/smoke.spec.ts`).
- A list the core marks `truncated` says so on the page, in the core's own `warnings` when it sent any (`Truncated` in `components/page.tsx`).
- A refusal because an organization's SAML single sign-on has not authorized the token (`sso_required`) names the organization and shows GitHub's own "Authorize on GitHub" link with Try again (`SsoRefusal` in `components/page.tsx`); the workspace switcher's tooltip and description say why only the user's own account is listed when GitHub refused to list organizations.
- "Re-run failed" is offered only on a run GitHub would re-run (the engine's `rerunRefusal`, with GitHub's clock from `RunList.as_of`); a run GitHub still refuses shows as that run's own result in the confirm dialog, `github_refused`.
- A PR queue answered `partial` says how many pull requests are not read yet (`counts.unread` of `counts.total`) and never shows them as passing; the auto-merge group is the maintainer's hand-off to the repository's own lane, and nothing on the page merges.
- The keyboard is always visible and never lost: every control shows a solid accent outline under `:focus-visible` (Tailwind v4's `outline-none` and `outline-hidden` set the style to none, so a component that uses one adds `focus-visible:outline-solid`), and a dialog or the phone's menu returns focus to the control that opened it (`e2e/keyboard.spec.ts`).
- "Who moves next" reads You (the maintainer), Author, An agent or CI; a number in the sidebar is always a count, and the digit keys are in each tooltip, `aria-keyshortcuts` and the key sheet.
- An empty queue says "no open pull request" only when it was read in full without an error; otherwise it says nothing could be read and offers a retry.
- "Improve this page" opens a prefilled issue on `bamr87/githubai`, which is public: it carries the route pattern (`/repos/:owner/:repo`), the source file and the person's words, never the address, its query, the page title, a repository or organization name or the console log, and warns first when the workspace has private repositories. The fleet feedback widget (`public/fleet-feedback.js`) is not mounted, because it attaches `location.href` and the console log; the issue keeps the kit's marker line.
- No fleet literal in `src/` apart from that issue target.
