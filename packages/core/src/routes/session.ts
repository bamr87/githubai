/**
 * `GET /api/v1/session` (FR1, FR2): who the core acts as, the token's source, kind and scopes, the rate limit, the
 * mode and the data directory, never the token. `GET /api/v1/workspaces` (FR3): the signed-in user's account and
 * every organization the token can see, with the viewer's role.
 *
 * Ported from hub tools/console/github_link.py `status` :372 (a refused token is said, not thrown, so the page can
 * show it) and the console's account switcher, read from `GET /user/memberships/orgs` (the role), falling back to
 * `GET /user/orgs` where a token may not read memberships, and to the user's own account alone, with a warning that
 * says why, where it may not list organizations either (a classic token without `read:org` or `user`).
 */
import { type Session, SessionSchema, type Workspace, WorkspaceListSchema } from "@bamr87/githubai-engine";
import { isGithubError, type PageResult } from "@bamr87/githubai-github";
import { createRoute } from "@hono/zod-openapi";
import { API_ERRORS, type CoreContext, errors, json, router } from "../http";
import { isRaw } from "../map";
import { requireIdentity } from "../middleware/identity";

const sessionRoute = createRoute({
  method: "get",
  path: "/session",
  summary: "Who the core acts as: login, token kind and scopes, rate limit, mode, capabilities (never the token)",
  tags: ["session"],
  responses: { 200: json(SessionSchema, "The session"), ...errors(401, 421) },
});

const workspacesRoute = createRoute({
  method: "get",
  path: "/workspaces",
  summary: "The signed-in user's account and organizations",
  tags: ["session"],
  responses: { 200: json(WorkspaceListSchema, "The workspaces"), ...errors(...API_ERRORS) },
});

/** The most organizations listed (100 a page). */
const ORG_PAGES = 5;

/** What the list says when GitHub refused to list the token's organizations. */
export const ORGS_REFUSED =
  "Organizations are not listed: GitHub refused to list them for this token. A classic token needs the read:org " +
  "(or user) scope; a fine-grained token, read access to the organization's members. Your own account is listed.";
/** What the list says when GitHub left out organizations that enforce SAML single sign-on. */
export const ORGS_SSO_PARTIAL =
  "Some organizations are left out: they use SAML single sign-on and this token is not authorized for them. " +
  "Authorize the token for each on GitHub, then reload.";

const refusedToList = (error: unknown) =>
  isGithubError(error) && (error.kind === "forbidden" || error.kind === "not_found");

function str(v: unknown): string | null {
  return typeof v === "string" && v ? v : null;
}

export function sessionRoutes(ctx: CoreContext) {
  const { deps } = ctx;
  return router()
    .openapi(sessionRoute, async (c) => {
      const acting = c.var.acting;
      const doc: Session = {
        connected: false,
        mode: deps.mode,
        version: deps.version,
        login: null,
        name: null,
        avatar_url: null,
        token: { source: acting.source, kind: acting.kind, scopes: [] },
        rate: null,
        github: { api_url: acting.github.apiUrl, web_url: acting.github.webUrl },
        data_dir: deps.dataDir ?? null,
        capabilities: { apply: false, connect: deps.mode === "byot", native_confirm: deps.mode === "vscode" },
        error: null,
      };
      const who = await acting.identity({ fresh: true });
      if (!who.ok) {
        // In bring-your-own-token mode with no token yet, the Connect page is the answer, not an error.
        doc.error = deps.mode === "byot" && !acting.hasToken ? null : who.error.message;
        return c.json(doc, 200);
      }
      const me = who.identity;
      Object.assign(doc, {
        connected: true,
        login: me.login,
        name: me.name,
        avatar_url: me.avatar_url,
        rate: me.rate,
      });
      doc.token.scopes = me.scopes;
      doc.capabilities = { apply: true, connect: false, native_confirm: deps.mode === "vscode" };
      return c.json(doc, 200);
    })
    .openapi(workspacesRoute, async (c) => {
      const me = await requireIdentity(c);
      const gh = c.var.acting.github;
      const web = gh.webUrl.replace(/\/+$/, "");
      const user: Workspace = {
        id: me.login,
        login: me.login,
        kind: "user",
        name: me.name,
        avatar_url: me.avatar_url,
        html_url: `${web}/${me.login}`,
        role: null,
      };
      let page: PageResult<unknown>;
      let viaMemberships = true;
      try {
        page = await gh.paginate("/user/memberships/orgs", {
          query: { state: "active" },
          perPage: 100,
          maxPages: ORG_PAGES,
        });
      } catch (error) {
        // A token that may not read memberships (a fine-grained token without the org permission) can list orgs.
        if (!refusedToList(error)) throw error;
        viaMemberships = false;
        try {
          page = await gh.paginate("/user/orgs", { perPage: 100, maxPages: ORG_PAGES });
        } catch (again) {
          // GitHub refuses both lists to a classic token without read:org or user: the user's own account still is a
          // workspace, and the list says why it holds nothing else.
          if (!refusedToList(again)) throw again;
          return c.json({ items: [user], truncated: false, warnings: [ORGS_REFUSED] }, 200);
        }
      }
      const orgs: Workspace[] = [];
      const seen = new Set<string>();
      for (const raw of page.items) {
        if (!isRaw(raw)) continue;
        const org = viaMemberships ? raw.organization : raw;
        if (!isRaw(org)) continue;
        const login = str(org.login);
        if (!login || seen.has(login.toLowerCase())) continue;
        seen.add(login.toLowerCase());
        orgs.push({
          id: login,
          login,
          kind: "org",
          name: str(org.name),
          avatar_url: str(org.avatar_url),
          html_url: str(org.html_url) ?? `${web}/${login}`,
          role: viaMemberships ? (raw.role === "admin" ? "admin" : "member") : null,
        });
      }
      orgs.sort((a, b) => a.login.toLowerCase().localeCompare(b.login.toLowerCase()));
      const warnings = page.ssoPartial ? [ORGS_SSO_PARTIAL] : [];
      return c.json(
        { items: [user, ...orgs], truncated: page.truncated, ...(warnings.length ? { warnings } : {}) },
        200,
      );
    });
}
