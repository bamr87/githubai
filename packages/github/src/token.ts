/**
 * What can be said about a token without saying the token: its kind from GitHub's documented prefixes, and a
 * SHA-256 digest to key caches by (constitution I4: a cache key never holds a token).
 *
 * Ported from hub tools/console/github_link.py `token_kind` :142 (and web/src/api/ghdirect.ts `tokenKind`),
 * with the engine's `TokenKind` names in place of the hub's display strings.
 */
import type { TokenKind } from "@bamr87/githubai-engine";

/** GitHub's token prefixes, longest first (https://github.blog/2021-04-05-behind-githubs-new-authentication-token-formats/). */
const PREFIXES: readonly (readonly [string, TokenKind])[] = [
  ["github_pat_", "fine-grained"],
  ["ghp_", "classic"],
  ["gho_", "oauth"],
  ["ghu_", "app-user"],
  ["ghs_", "installation"],
];

/** The token's type from its documented prefix: a kind, never a value. `null` for no token. */
export function tokenKind(token: string | null | undefined): TokenKind | null {
  if (!token) return null;
  for (const [prefix, kind] of PREFIXES) {
    if (token.startsWith(prefix)) return kind;
  }
  return "unknown";
}

/** Lowercase hex SHA-256 of a UTF-8 string, with Web Crypto (Node 22, browsers, the VS Code host). */
export async function sha256Hex(text: string): Promise<string> {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  let out = "";
  for (const b of new Uint8Array(bytes)) out += b.toString(16).padStart(2, "0");
  return out;
}

/** The key a token's cached answers live under: its SHA-256, or `anonymous` for no token. */
export async function tokenDigest(token: string | null | undefined): Promise<string> {
  return token ? sha256Hex(token) : "anonymous";
}

/** GitHub token shapes, for scrubbing text that might echo one (hub core_auth.py `_scrub`). */
const TOKEN_RX = /\b(?:github_pat_[A-Za-z0-9_]{20,}|gh[pousr]_[A-Za-z0-9]{20,})\b/g;
const BEARER_RX = /\b(bearer|token)\s+[A-Za-z0-9_.\-~+/]{16,}=*/gi;

/** Replace anything shaped like a GitHub token or an Authorization value with `[redacted]`. */
export function scrubTokens(text: string): string {
  return text.replace(TOKEN_RX, "[redacted]").replace(BEARER_RX, "$1 [redacted]");
}
