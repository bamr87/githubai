/**
 * Redaction: nothing token-shaped, and no secret the core knows (the launch token, the access key, the acting
 * GitHub token), reaches a log line, an error body or an audit file (constitution I4, I12; NFR12).
 *
 * Ported from hub tools/console/core_auth.py `_scrub` (`_SCRUB_RX` :125: any `gh?_` or `github_pat_` token and
 * `sk-` keys, whatever their length) and tools/console/gh_projects.py `redact` / `redact_doc` (every string of a
 * document through one pattern), with the secrets a request holds added by value, since a test token or a GitHub
 * Enterprise token need not have a documented prefix.
 */
import type { Logger } from "./types";

export const REDACTED = "[redacted]";

/** GitHub tokens of every documented prefix, and API keys spelled `sk-…`. */
const TOKEN_RX = /\b(?:github_pat_[A-Za-z0-9_]+|gh[pousr]_[A-Za-z0-9_]+|sk-[A-Za-z0-9_-]{16,})/g;
/** An Authorization value written out: `Bearer …`, `Basic …`, and `token …` when what follows is credential-long. */
const SCHEME_RX = /\b(bearer|basic)(\s+)[A-Za-z0-9_.~+/-]{8,}=*/gi;
const TOKEN_SCHEME_RX = /\b(token)(\s+)[A-Za-z0-9_.~+/-]{20,}=*/gi;
/** A field whose value is a credential by its name. `key` alone is not one: a plan item's key is a target. */
const CREDENTIAL_KEY_RX =
  /^(?:authorization|proxy-authorization|cookie|set-cookie|x-githubai-key|token|access[_-]?key|api[_-]?key|secret|client[_-]?secret|password|passwd|private[_-]?key|credentials?|[a-z0-9_-]*_token)$/i;

/** The shortest secret replaced by value: a shorter one would blank ordinary words. */
const MIN_SECRET = 6;

/** Whether a field name says its value is a credential. */
export function isCredentialKey(key: string): boolean {
  return CREDENTIAL_KEY_RX.test(key);
}

function escapeRx(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** The secrets worth replacing by value, longest first, so a secret containing another is replaced whole. */
function usable(secrets: readonly (string | null | undefined)[]): string[] {
  const out = new Set<string>();
  for (const s of secrets) {
    const v = typeof s === "string" ? s.trim() : "";
    if (v.length >= MIN_SECRET) out.add(v);
  }
  return [...out].sort((a, b) => b.length - a.length);
}

/** `text` with every token shape and every known secret replaced by `[redacted]`. */
export function redact(text: string, secrets: readonly (string | null | undefined)[] = []): string {
  let out = String(text ?? "");
  for (const secret of usable(secrets)) out = out.replace(new RegExp(escapeRx(secret), "g"), REDACTED);
  return out
    .replace(TOKEN_RX, REDACTED)
    .replace(SCHEME_RX, `$1$2${REDACTED}`)
    .replace(TOKEN_SCHEME_RX, `$1$2${REDACTED}`);
}

/**
 * A copy of `value` with every string redacted and every credential-named field's string value replaced, at any
 * depth (gh_projects.py `redact_doc`). For log fields and error details, never for the documents the API answers.
 */
export function redactValue(value: unknown, secrets: readonly (string | null | undefined)[] = []): unknown {
  const list = usable(secrets);
  const seen = new WeakSet<object>();
  const walk = (v: unknown, depth: number): unknown => {
    if (typeof v === "string") return redact(v, list);
    if (v === null || typeof v !== "object") return v;
    if (depth > 8 || seen.has(v)) return REDACTED;
    seen.add(v);
    if (v instanceof Error) return { name: v.name, message: redact(v.message, list) };
    if (Array.isArray(v)) return v.map((x) => walk(x, depth + 1));
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      out[k] = isCredentialKey(k) && typeof x === "string" ? REDACTED : walk(x, depth + 1);
    }
    return out;
  };
  return walk(value, 0);
}

/** An error as a log can carry it: its name and redacted message, never its stack or cause. */
export function describeError(error: unknown, secrets: readonly (string | null | undefined)[] = []): string {
  if (error instanceof Error) return `${error.name}: ${redact(error.message, secrets)}`;
  return redact(String(error), secrets);
}

/** A logger that does nothing (a host that passes none). */
export const SILENT_LOGGER: Logger = {
  debug() {},
  info() {},
  warn() {},
  error() {},
};

/**
 * `log` with every message and field redacted first: token shapes, and the values `secrets()` names at the time
 * of the call (the launch token and access key may be set after the app is made). The core logs only through this.
 */
export function redactingLogger(log: Logger, secrets: () => readonly (string | null | undefined)[] = () => []): Logger {
  const wrap =
    (level: keyof Logger) =>
    (message: string, fields?: Record<string, unknown>): void => {
      const list = secrets();
      const clean = fields === undefined ? undefined : (redactValue(fields, list) as Record<string, unknown>);
      try {
        log[level](redact(message, list), clean);
      } catch {
        // A logger that throws must not fail the request it describes.
      }
    };
  return { debug: wrap("debug"), info: wrap("info"), warn: wrap("warn"), error: wrap("error") };
}
