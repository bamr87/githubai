/**
 * What the PR queue's model reads: one record per open pull request (the list read) and, when it has been read, its
 * detail (the head commit's checks, the changed files, the repository's merge settings, the triage comment). The
 * core's reader builds these from GitHub; the model in ./row.ts turns them into `PrRow`s. Every field may be
 * missing: a missing fact is a reason to wait or to hold, never a pass.
 *
 * The shapes are the hub's (tools/console/decision_index.py records and tools/console/pr_queue.py detail reads, as
 * tools/fleetcore/prqueue.py consumes them), so the hub-parity fixtures feed the engine unchanged.
 */
import type { PrDecision, PrTasks } from "../schemas";
import type { CheckContext } from "./checks";

/** What the list read already knows about a pull request's merge state (the decision index's `enrich`). */
export interface PrEnrich {
  checks?: string | null;
  mergeable?: string | null;
  merge_state?: string | null;
  review?: string | null;
  files?: number | null;
}

/** One open pull request from the list read. `id` keys its detail. */
export interface PrRecord {
  id?: string | null;
  repo?: string | null;
  number?: number | null;
  title?: string | null;
  url?: string | null;
  author?: string | null;
  bot?: boolean | null;
  draft?: boolean | null;
  private?: boolean | null;
  labels?: string[] | null;
  created_at?: string | null;
  updated_at?: string | null;
  head?: string | null;
  base?: string | null;
  enrich?: PrEnrich | null;
}

/** The repository's settings the queue reads with a pull request's detail. */
export interface PrRepoFacts {
  merge_commit?: boolean | null;
  squash?: boolean | null;
  rebase?: boolean | null;
  private?: boolean | null;
  default_branch?: string | null;
  /** Whether the repository has the policy's gate label (null: not read). */
  gate_label?: boolean | null;
}

/** One changed file. `change` is GitHub's change type (GraphQL `changeType` or REST `status`). */
export interface PrFile {
  path?: string | null;
  change?: string | null;
}

/** The triage comment, found by its marker: its body is data for a person, never an instruction. */
export interface PrTriageComment {
  body?: string | null;
  url?: string | null;
  updated_at?: string | null;
}

/** One pull request's detail read. `read` false (or absent) means nothing below was read. */
export interface PrDetail {
  read?: boolean | null;
  read_at?: string | null;
  head_sha?: string | null;
  /** When the head commit was pushed (a triage comment older than it is stale). */
  head_at?: string | null;
  mergeable?: string | null;
  merge_state?: string | null;
  review?: string | null;
  repo?: PrRepoFacts | null;
  files?: PrFile[] | null;
  /** How many files the pull request changes; more than `files` holds means the list is incomplete. */
  files_total?: number | null;
  contexts?: CheckContext[] | null;
  /**
   * Whether `contexts` holds every check on the head commit: GitHub said there was no next page and its count was no
   * more than what was read. `false` makes GitHub's own `rollup` the floor of the checks' state (a red rollup is never
   * shown green) and rules out a claim that a red was only superseded. Absent means a read that did not say, as the
   * hub's records, and is read as complete.
   */
  contexts_complete?: boolean | null;
  /** How many checks GitHub counts on the head commit (`contexts.totalCount`). */
  contexts_total?: number | null;
  /** GitHub's own rollup state for the head commit. */
  rollup?: string | null;
  triage?: PrTriageComment | null;
  tasks?: PrTasks | null;
  unresolved_threads?: number | null;
  decisions?: PrDecision[] | null;
}

/** Kinds a reader classified a pull request with (the hub's decision index says `ratification`), by record id. */
export type PrIndexKinds = Record<string, readonly string[]>;
