/**
 * Where GitHub is: the REST, GraphQL and web bases for github.com, GitHub Enterprise Cloud with data residency
 * (`*.ghe.com`) and GitHub Enterprise Server (NFR14), and a path builder that encodes every value it is given.
 *
 * Ported from hub tools/console/github_link.py `API`/`WEB` (GITHUB_API_URL, GITHUB_WEB_URL) and
 * decision_index.py `API + "/graphql"`, generalized to the documented GHES layout (`/api/v3`, `/api/graphql`).
 */

export const DEFAULT_API_URL = "https://api.github.com";
export const DEFAULT_WEB_URL = "https://github.com";
/** The REST API version every request names (`X-GitHub-Api-Version`). */
export const API_VERSION = "2022-11-28";

export interface GithubUrls {
  /** REST base without a trailing slash: `https://api.github.com`, `https://ghe.example.com/api/v3`. */
  apiUrl: string;
  /** GraphQL endpoint: `https://api.github.com/graphql`, `https://ghe.example.com/api/graphql`. */
  graphqlUrl: string;
  /** Web base for links: `https://github.com`, `https://ghe.example.com`. */
  webUrl: string;
}

interface Base {
  /** Scheme and host (with any port). */
  origin: string;
  /** The path without a trailing slash: "" for a bare host. */
  path: string;
  /** The host name, lower case. */
  host: string;
}

/** A loopback host (`localhost`, 127.0.0.0/8, `::1`): the one place plain http may carry a token, to a test server. */
export function isLoopbackHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, "");
  return h === "localhost" || h === "::1" || /^127(?:\.\d{1,3}){3}$/.test(h);
}

function parseBase(url: string): Base {
  let parsed: URL;
  try {
    parsed = new URL(url.trim());
  } catch {
    throw new TypeError("the GitHub base URL is not a URL");
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new TypeError("the GitHub base URL must be http or https");
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new TypeError("the GitHub base URL must not carry credentials, a query or a fragment");
  }
  return { origin: parsed.origin, path: parsed.pathname.replace(/\/+$/, ""), host: parsed.hostname.toLowerCase() };
}

/**
 * The three bases from whatever the user gave: an API base or a web base, on github.com, `*.ghe.com`, or a
 * GHES host. `https://github.com` and `https://api.github.com` are github.com; a host starting `api.` is the
 * github.com layout on that domain; a path ending `/api/v3` (or a bare host) is GHES. An `http:` API base is
 * refused unless its host is loopback: every request carries a token, which plain http would send in the clear.
 */
export function githubUrls(apiUrl: string = DEFAULT_API_URL, webUrl?: string): GithubUrls {
  const b = parseBase(apiUrl);
  if (b.origin.startsWith("http:") && !isLoopbackHost(b.host)) {
    throw new TypeError("the GitHub API base URL must be https (plain http only to a loopback test server)");
  }
  let api: string;
  let graphql: string;
  let web: string;
  if (/\/api\/v3$/i.test(b.path)) {
    const prefix = b.path.replace(/\/api\/v3$/i, "");
    api = `${b.origin}${b.path}`;
    graphql = `${b.origin}${prefix}/api/graphql`;
    web = `${b.origin}${prefix}`;
  } else if (b.host.startsWith("api.") && b.path === "") {
    api = b.origin;
    graphql = `${b.origin}/graphql`;
    web = b.origin.replace("//api.", "//");
  } else if (b.path === "" && (b.host === "github.com" || b.host.endsWith(".ghe.com"))) {
    api = b.origin.replace("//", "//api.");
    graphql = `${api}/graphql`;
    web = b.origin;
  } else {
    // A GHES web base (`https://ghe.example.com`), possibly under a path prefix.
    web = `${b.origin}${b.path}`;
    api = `${web}/api/v3`;
    graphql = `${web}/api/graphql`;
  }
  if (webUrl) {
    const w = parseBase(webUrl);
    web = `${w.origin}${w.path}`;
  }
  return { apiUrl: api, graphqlUrl: graphql, webUrl: web };
}

/**
 * A REST path with every interpolated value encoded: ghPath`/repos/${owner}/${repo}/issues`. A value that is
 * empty, `.` or `..` is refused, so no input can climb out of the path it was put in.
 */
export function ghPath(strings: TemplateStringsArray, ...values: (string | number)[]): string {
  let out = strings[0] ?? "";
  values.forEach((value, i) => {
    const text = String(value);
    if (text === "" || text === "." || text === "..") {
      throw new TypeError(`ghPath: ${JSON.stringify(text)} is not a path segment`);
    }
    out += encodeURIComponent(text) + (strings[i + 1] ?? "");
  });
  return out;
}

/** True when a path climbs (`..` or `.` segments, encoded or not): such a path is refused before sending. */
export function hasDotSegment(path: string): boolean {
  const bare = path.split("?")[0] ?? "";
  return bare.split("/").some((seg) => /^(?:\.|%2e){1,2}$/i.test(seg));
}
