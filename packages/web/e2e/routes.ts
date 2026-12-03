// Every route the e2e suites visit: the registry's samples (src/app/routes.tsx), each once. src/app/routes.test.ts
// holds this list equal to the registry, so a new page cannot ship without its smoke run.
export const E2E_ROUTES = ["/", "/repos", "/repos/acme/web", "/prs", "/audit"] as const;

/** The demo organization's workspace and the repository the plan flow uses (github/fixtures/demo). */
export const DEMO = { workspace: "acme", repo: "acme/web" } as const;
