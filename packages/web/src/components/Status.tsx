// A status is always a glyph and a label, never colour alone (the hub's components/ui.tsx Status, Conclusion and
// StatTile on the toolkit). The tone colours the edge and the glyph through the role variables; the label stays ink.
import type { ReactNode } from "react";
import { Link } from "react-router";
import { cn } from "../lib/utils";
import { Badge } from "./ui/badge";

export type Tone = "good" | "warn" | "crit" | "info";

const GLYPH: Record<Tone, string> = { good: "✓", warn: "⚠", crit: "✖", info: "●" };
const GLYPH_CLASS: Record<Tone, string> = {
  good: "text-good-text",
  warn: "text-warning",
  crit: "text-critical",
  info: "text-ink-2",
};

/** A status pill: glyph + label, toned through the role variables. */
export function Status({ tone, children, title }: { tone: Tone; children: ReactNode; title?: string }) {
  return (
    <Badge variant={tone} title={title} data-tone={tone}>
      <span aria-hidden="true" className={GLYPH_CLASS[tone]}>
        {GLYPH[tone]}
      </span>
      {children}
    </Badge>
  );
}

/** The tone of a run or job conclusion. */
export function conclusionTone(value: string | null | undefined): Tone | null {
  if (value === "success") return "good";
  if (value === "failure" || value === "timed_out" || value === "startup_failure") return "crit";
  if (value === "cancelled" || value === "action_required" || value === "stale") return "warn";
  return null;
}

/** A run/workflow conclusion as a status pill; a dash when there is none yet. */
export function Conclusion({ value }: { value?: string | null }) {
  const tone = conclusionTone(value);
  if (tone) return <Status tone={tone}>{(value ?? "").replace(/_/g, " ")}</Status>;
  return <span className="text-ink-2 text-sm">{value ? value.replace(/_/g, " ") : "—"}</span>;
}

/** A run's state: its conclusion once complete, else what GitHub says it is doing. */
export function RunState({ status, conclusion }: { status: string | null; conclusion: string | null }) {
  if (status === "completed") return <Conclusion value={conclusion} />;
  return <Status tone="info">{(status ?? "unknown").replace(/_/g, " ")}</Status>;
}

/** One number with its label, optionally a link to the page that acts on it. */
export function StatTile({
  label,
  value,
  sub,
  href,
  tone,
}: {
  label: ReactNode;
  value: ReactNode;
  sub?: ReactNode;
  href?: string;
  tone?: Tone;
}) {
  const body = (
    <div className="flex flex-col gap-1">
      <div className="text-ink-2 text-sm">{label}</div>
      <div className={cn("font-semibold text-2xl leading-tight", tone === "crit" && "text-critical")}>{value}</div>
      {sub ? <div className="text-ink-2 text-xs">{sub}</div> : null}
    </div>
  );
  const frame = "block min-w-0 rounded-lg border border-grid bg-surface p-4";
  return href ? (
    <Link to={href} className={cn(frame, "hover:border-accent")}>
      {body}
    </Link>
  ) : (
    <div className={frame}>{body}</div>
  );
}
