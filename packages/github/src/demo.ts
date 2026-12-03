/**
 * The demo world: recordings of a fictional organization, `acme`, as its member `octo-demo` sees it, for
 * `githubai serve --demo`, the web UI's tests and the verify scenarios (FR44). No token, no network, no real
 * data: every URL is on the reserved `github.example` domain and every avatar is an inline SVG.
 *
 * What is in it, and the exact REST paths and GraphQL operations it answers, is in fixtures/demo/README.md.
 */
import account from "../fixtures/demo/account.json" with { type: "json" };
import actions from "../fixtures/demo/actions.json" with { type: "json" };
import graphql from "../fixtures/demo/graphql.json" with { type: "json" };
import issues from "../fixtures/demo/issues.json" with { type: "json" };
import nodes from "../fixtures/demo/nodes.json" with { type: "json" };
import repos from "../fixtures/demo/repos.json" with { type: "json" };
import {
  asRecordings,
  FIXTURE_API_URL,
  FIXTURE_WEB_URL,
  type FixtureClient,
  type FixtureOptions,
  fixtureClient,
  mergeRecordings,
  type Recordings,
} from "./fixtures";

/** Who and where the demo is. */
export const DEMO = {
  apiUrl: FIXTURE_API_URL,
  webUrl: FIXTURE_WEB_URL,
  /** The signed-in user. */
  login: "octo-demo",
  /** The organization the demo opens on. */
  org: "acme",
  /** The workspace switcher's entries: the user's account and the organizations they belong to. */
  workspaces: ["octo-demo", "acme", "acme-labs"],
  /** The repository the Repo page shows first. */
  repo: "acme/web",
} as const;

const FILES: Record<string, unknown> = { account, repos, issues, actions, graphql, nodes };

/** A fresh copy of the demo recordings (a test may change its copy without touching another's). */
export function demoRecordings(): Recordings {
  return mergeRecordings(
    ...Object.entries(FILES).map(([name, doc]) => asRecordings(structuredClone(doc), `fixtures/demo/${name}.json`)),
  );
}

/** The demo as a client: `fixtureClient(demoRecordings())` on the demo's base URLs. */
export function demoClient(opts: FixtureOptions = {}): FixtureClient {
  return fixtureClient(demoRecordings(), { apiUrl: DEMO.apiUrl, webUrl: DEMO.webUrl, ...opts });
}
