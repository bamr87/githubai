/**
 * Shared primitives, schema ids, request headers, /health and the error body.
 * Part of the wire contract re-exported by ../schemas.ts; its conventions apply here.
 */
import { z } from "zod";

// ---------------------------------------------------------------------------------------------------------
// Schema ids, headers and shared primitives
// ---------------------------------------------------------------------------------------------------------

/** The `schema` field of the documents that carry one. */
export const SCHEMA_IDS = {
  prs: "githubai.prs/v1",
  plan: "githubai.plan/v1",
  policy: "githubai.policy/v1",
} as const;

/** Request headers every transport agrees on (the core's guards, the web transport, the VS Code bridge). */
export const API_HEADERS = {
  /** The per-launch token (local mode) or the operator's access key (a network bind): never logged. */
  key: "x-githubai-key",
  /**
   * A client's name for its own surface (`web`, `cli`, ...): a hint for logs only. The core ignores it for plans and
   * the audit, whose `via` it derives from how the request authenticated (`ViaSchema`).
   */
  via: "x-githubai-via",
} as const;

/**
 * The rule of a GitHub login, as a regular expression source with no anchors: letters, digits and hyphens, not
 * starting with a hyphen, at most 39 characters, optionally ending in one underscore and a letters-and-digits suffix.
 * GitHub's own rules ("Username considerations for external authentication"): a username holds only alphanumeric
 * characters and dashes and is at most 39 characters long; an Enterprise Managed User is `IDP-USERNAME_SHORTCODE`
 * (`mona-cat_octo`), its enterprise's setup user `SHORTCODE_admin` (`octo_admin`), and on GHE.com a hidden shortcode
 * is appended the same way (`2abvd19d_admin`), the 39 characters including the underscore and the shortcode.
 * Consecutive and trailing hyphens are accepted because accounts made before GitHub refused them still exist. The
 * suffix is letters and digits only, so nothing new can reach a URL path or a search qualifier.
 */
export const LOGIN_SOURCE = "(?=[A-Za-z0-9_-]{1,39}(?![A-Za-z0-9_-]))[A-Za-z0-9][A-Za-z0-9-]*(?:_[A-Za-z0-9]+)?";
/**
 * `owner/name`, as GitHub spells it (hub tools/console/web/src/api/ghdirect.ts NWO_RX, with the owner a login under
 * `LOGIN_SOURCE`; engine validate.ts re-exports it as `NWO_RX`). A repository name is 1-100 letters, digits, `.`, `_`
 * and `-`; a name of `.` or `..` is refused: GitHub allows neither, and either would walk a URL path.
 */
export const NWO_PATTERN = new RegExp(`^${LOGIN_SOURCE}\\/(?!\\.\\.?$)[A-Za-z0-9._-]{1,100}$`);
/**
 * A user or organization login, Enterprise Managed Users (`mona-cat_octo`) included (bots such as `dependabot[bot]`
 * are authors, not workspaces).
 */
export const LOGIN_PATTERN = new RegExp(`^${LOGIN_SOURCE}$`);

export const NwoSchema = z.string().regex(NWO_PATTERN).describe("A repository as owner/name");
export const LoginSchema = z.string().regex(LOGIN_PATTERN).describe("A GitHub user or organization login");
export const IsoTimeSchema = z.string().describe("An ISO 8601 timestamp, as GitHub writes it");
export const Sha256Schema = z
  .string()
  .regex(/^[0-9a-f]{64}$/)
  .describe("A lowercase hex SHA-256 digest");

/** How the core is hosted: local (loopback, the operator's token), byot (each request brings its token), demo (fixtures), vscode (in the extension host). */
export const ModeSchema = z.enum(["local", "byot", "demo", "vscode"]).meta({ id: "Mode" });
/**
 * How the request that made or applied a plan authenticated, as the core derives it, never as a client says:
 * `vscode` (the extension host's bridge), `key` (the per-launch token or the operator's access key, local mode),
 * `bearer` (the person's own GitHub token, bring-your-own-token mode) or `demo` (no token, the fixtures). The HTTP API
 * applies a plan for anyone holding a credential that could make the same write anyway; the person's confirm is
 * enforced by the surfaces githubai ships (the web dialog, the VS Code modal, no MCP apply tool), not by the API.
 */
export const ViaSchema = z.enum(["vscode", "key", "bearer", "demo"]).meta({ id: "Via" });
/** The token's type from its documented prefix: a kind, never a value (hub github_link.py token_kind :142). */
export const TokenKindSchema = z
  .enum(["classic", "fine-grained", "oauth", "app-user", "installation", "unknown"])
  .meta({ id: "TokenKind" });
/**
 * Where the acting token came from. `GH_TOKEN` and `GITHUB_TOKEN` act only on github.com; a GitHub Enterprise Server
 * takes `GH_ENTERPRISE_TOKEN` or `GITHUB_ENTERPRISE_TOKEN`. `request` is a BYOT bearer; `demo` is no token at all.
 */
export const TokenSourceSchema = z
  .enum([
    "GH_TOKEN",
    "GITHUB_TOKEN",
    "GH_ENTERPRISE_TOKEN",
    "GITHUB_ENTERPRISE_TOKEN",
    "gh",
    "vscode",
    "request",
    "demo",
  ])
  .meta({ id: "TokenSource" });

/** GitHub's repository permission booleans (`maintain` and `triage` are absent on some answers). */
export const PermissionsSchema = z
  .object({
    admin: z.boolean().optional(),
    maintain: z.boolean().optional(),
    push: z.boolean().optional(),
    triage: z.boolean().optional(),
    pull: z.boolean().optional(),
  })
  .meta({ id: "Permissions" });
/** The highest permission, for the badge (FR4). */
export const PermissionLevelSchema = z
  .enum(["admin", "maintain", "push", "triage", "read", "none"])
  .meta({ id: "PermissionLevel" });

/** One rate-limit resource as GitHub's x-ratelimit-* headers state it. `reset` is epoch seconds. */
export const RateLimitSchema = z
  .object({
    resource: z.string(),
    limit: z.number().int().nonnegative(),
    remaining: z.number().int().nonnegative(),
    used: z.number().int().nonnegative(),
    reset: z.number().int().nonnegative(),
  })
  .meta({ id: "RateLimit" });

/** A list answer: `truncated` is true when more existed than were read (never shown as complete). */
export function listOf<T extends z.ZodType>(item: T) {
  return z.object({
    items: z.array(item),
    truncated: z.boolean(),
    total_count: z.number().int().nonnegative().optional(),
    /** What the person should know about how the list was read: what was left out, and why (the core's words). */
    warnings: z.array(z.string()).optional(),
  });
}

// ---------------------------------------------------------------------------------------------------------
// Health and errors
// ---------------------------------------------------------------------------------------------------------

/** `GET /health`: liveness and version. Answered without a credential, so it says nothing else. */
export const HealthSchema = z
  .object({
    status: z.literal("ok"),
    name: z.literal("githubai"),
    version: z.string(),
  })
  .meta({ id: "Health" });

export const ErrorCodeSchema = z
  .enum([
    "bad_request",
    "unauthorized",
    "forbidden",
    "not_found",
    "misdirected",
    "conflict",
    "gone",
    "rate_limited",
    "github_error",
    // GitHub refused the token for an organization that enforces SAML single sign-on until it is authorized there
    "sso_required",
    "unavailable",
    "internal",
    // The plan protocol (constitution I2)
    "confirm_required",
    "plan_moved",
    "plan_expired",
    "plan_not_yours",
    "plan_not_pending",
    "no_permission",
    "cap_exceeded",
    "write_slot_busy",
    "text_mismatch",
    "lane_refused",
    // One operation GitHub refused (a 403 or 422 for that target alone): recorded for it, the rest still tried
    "github_refused",
  ])
  .meta({ id: "ErrorCode" });

/** A value observed on a target when a plan was made, or read again at apply. */
export const ObservedValueSchema = z.union([z.string(), z.number(), z.boolean(), z.null(), z.array(z.string())]);

/** One field that moved between the plan and the apply: the 409's "what moved" (FR26). */
export const MovedSchema = z
  .object({
    key: z.string(),
    field: z.string(),
    planned: ObservedValueSchema,
    observed: ObservedValueSchema,
  })
  .meta({ id: "Moved" });

/** Every 4xx and 5xx body. `message` is the core's own text, never GitHub content and never a credential. */
export const ErrorBodySchema = z
  .object({
    error: z.object({
      code: ErrorCodeSchema,
      message: z.string(),
      status: z.number().int(),
      moved: z.array(MovedSchema).optional(),
      retry_after_s: z.number().int().nonnegative().optional(),
      github: z
        .object({
          status: z.number().int(),
          kind: z.string(),
          documentation_url: z.string().nullable().optional(),
        })
        .optional(),
      /**
       * With `sso_required`: where the person authorizes this token for the organization's SAML single sign-on
       * (GitHub's own link from its `X-GitHub-SSO` header, on the GitHub web host), and the organization, when the
       * link names it.
       */
      sso: z.object({ url: z.string().nullable(), organization: z.string().nullable() }).optional(),
    }),
  })
  .meta({ id: "ErrorBody" });

// ---------------------------------------------------------------------------------------------------------
// Inferred types
// ---------------------------------------------------------------------------------------------------------

export type Mode = z.infer<typeof ModeSchema>;
export type Via = z.infer<typeof ViaSchema>;
export type TokenKind = z.infer<typeof TokenKindSchema>;
export type TokenSource = z.infer<typeof TokenSourceSchema>;
export type Permissions = z.infer<typeof PermissionsSchema>;
export type PermissionLevel = z.infer<typeof PermissionLevelSchema>;
export type RateLimit = z.infer<typeof RateLimitSchema>;
export type ListOf<T> = {
  items: T[];
  truncated: boolean;
  total_count?: number | undefined;
  warnings?: string[] | undefined;
};
export type Health = z.infer<typeof HealthSchema>;
export type ErrorCode = z.infer<typeof ErrorCodeSchema>;
export type ObservedValue = z.infer<typeof ObservedValueSchema>;
export type Moved = z.infer<typeof MovedSchema>;
export type ErrorBody = z.infer<typeof ErrorBodySchema>;
