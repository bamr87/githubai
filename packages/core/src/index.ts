/**
 * @bamr87/githubai-core: the web-standard core. Hosts import `createApp`, the store and audit sink they choose, and
 * the types they must supply; the guards, the redactor and the error body are exported for hosts and tests that
 * need the same rules (the CLI's `--check`, the VS Code bridge).
 */
export { type AppType, createApp, MAX_BODY_BYTES, OPENAPI_PATH, openApiConfig, openApiDocument } from "./app";
export { CoreError, errorBody, githubRefusal, refusalOf } from "./errors";
export type { Acting, AppEnv, Identity } from "./http";
export {
  API_CSP,
  API_PREFIX,
  AVATAR_ORIGINS,
  hostAllowed,
  keyMatches,
  originRefusal,
  pagePolicy,
  SECURE_HEADERS,
} from "./middleware/guards";
export { bearerOf, IDENTITY_TTL_MS, viaOf } from "./middleware/identity";
export { WRITE_SLOT_TTL_MS } from "./plan-ops";
export {
  describeError,
  isCredentialKey,
  REDACTED,
  redact,
  redactingLogger,
  redactValue,
  SILENT_LOGGER,
} from "./redact";
export { auditLine, jsonlAuditSink, type LineWriter, parseAuditJsonl } from "./store/audit-jsonl";
export { type MemoryStoreOptions, memoryStore } from "./store/memory";
export * from "./types";
