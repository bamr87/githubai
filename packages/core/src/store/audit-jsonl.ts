/**
 * The JSONL audit sink: every audit row appended as one line of JSON, the second, append-only copy of the record
 * (FR28, NFR10). The core stays web-standard, so it never opens a file: the host passes a writer (the CLI an
 * `fs.appendFile` on `<data>/audit.jsonl` at 0600, the VS Code host its global storage), and the sink hands it
 * whole lines.
 *
 * Each row is checked against `AuditRowSchema` first, so only the schema's fields reach the file (ids, states,
 * digests, never GitHub text or a credential), and passed through the redactor besides.
 *
 * Ported from the append-only audit of hub tools/console/gh_projects_write.py `_audit` (one redacted JSON object
 * per line).
 */
import { type AuditRow, AuditRowSchema } from "@bamr87/githubai-engine";
import { redact } from "../redact";
import type { AuditSink } from "./types";

/** Receives one or more complete lines, each ending in `\n`. Appends them; never rewrites. */
export type LineWriter = (lines: string) => void | Promise<void>;

/** One audit row as its JSONL line (with the newline). */
export function auditLine(row: AuditRow): string {
  return `${redact(JSON.stringify(AuditRowSchema.parse(row)))}\n`;
}

/** An `AuditSink` that appends each batch of rows through `write`, in order. */
export function jsonlAuditSink(write: LineWriter): AuditSink {
  let queue: Promise<void> = Promise.resolve();
  return {
    write(rows) {
      if (!rows.length) return queue;
      const text = rows.map(auditLine).join("");
      // One batch after another, so two applies never interleave their lines.
      const next = queue.then(() => write(text));
      queue = next.catch(() => undefined);
      return next;
    },
  };
}

/** Rows read back from a JSONL file (a host reloading its record): each line a row, a damaged line skipped. */
export function parseAuditJsonl(text: string): { rows: AuditRow[]; skipped: number } {
  const rows: AuditRow[] = [];
  let skipped = 0;
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      rows.push(AuditRowSchema.parse(JSON.parse(line)));
    } catch {
      skipped += 1;
    }
  }
  return { rows, skipped };
}
