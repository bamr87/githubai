/**
 * The /api/v1 documents: one zod schema per document the core serves and every surface reads, with its
 * inferred type. This module is the wire contract between the engine, the core, the web UI, the VS Code
 * extension and (from P1) the CLI and MCP; the schemas live in ./schemas/ by document family.
 *
 * Conventions:
 * - Wire keys are snake_case, as GitHub and the hub console spell them; TypeScript names are camelCase.
 * - `XSchema` is the zod schema and `X` its inferred type. `.meta({ id })` names the OpenAPI component.
 * - A schema change is an API change: the OpenAPI snapshot (packages/core/openapi.snapshot.json) shows it in
 *   review (constitution I11). Add fields; do not rename them.
 * - Values GitHub owns (run status, conclusion, merge state) are strings, so a new GitHub value never fails a
 *   parse; values the engine owns (who moves next, check state, verdict) are closed enums.
 * - A stored record never holds GitHub text (titles, bodies, comments, diffs), only `*_sha256` digests
 *   (constitution I4): `PlanSchema` is the stored plan, `PlanViewSchema` the response that may add display text.
 *
 * Ported shapes are recorded in packages/PORTED.yml; the renames from the hub's spelling are listed in
 * packages/CONTRACTS.md.
 */
export * from "./schemas/bridge";
export * from "./schemas/common";
export * from "./schemas/github";
export * from "./schemas/plans";
export * from "./schemas/prs";
