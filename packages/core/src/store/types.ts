/**
 * The storage contract, where the rebuild plan § 3 puts it. The types live in ../types.ts with the rest of what a
 * host supplies (`CoreDeps`); this module re-exports them so store implementations import from beside themselves.
 */
export type {
  AuditFilter,
  AuditSink,
  PlanFilter,
  SqlDatabase,
  SqlRunResult,
  SqlStatement,
  SqlValue,
  Store,
} from "../types";
