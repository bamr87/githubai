// The pieces every view of the PR queue shares: a row as one line, the checks and who-moves-next badges, what is left
// before a merge, a question with its options, what a group's bulk action would plan, and one pull request's
// readiness in a dialog. Nothing here writes. Ported from the hub's tools/console/web/src/pages/PrParts.tsx (rows),
// on the toolkit.

import { Check, CircleDot, Clock, Hand, Info } from "lucide-react";
import type { ReactNode } from "react";
import type { PrDecision, PrQueue, PrReadinessItem, PrRow, PrWho } from "../api/types";
import { Banner, External, Mono } from "../components/page";
import { Status, type Tone } from "../components/Status";
import { Badge } from "../components/ui/badge";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "../components/ui/dialog";
import { startsWith } from "../lib/focus";
import { cn } from "../lib/utils";
import { ageText, answerText, leftItems, type Offer, shortKey, WHO_LABEL } from "./prQueueView";

/** What a view needs from the page: the document, its rows by key, and how to open a row. */
export interface PrCtx {
  doc: PrQueue;
  rows: Map<string, PrRow>;
  /** Open one pull request's readiness. */
  open: (key: string) => void;
}

const CHECK_TONE: Record<string, Tone> = {
  failing: "crit",
  action_required: "warn",
  cancelled: "warn",
  pending: "info",
  green: "good",
  skipped: "info",
  none: "info",
};

export function ChecksBadge({ r }: { r: PrRow }) {
  const c = r.checks;
  const names = [...c.failing, ...c.cancelled, ...c.pending, ...c.action_required];
  const title = names.length ? names.slice(0, 6).join(", ") : `${c.green} green, ${c.skipped} skipped`;
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      <Status tone={CHECK_TONE[c.state] ?? "info"} title={title}>
        {c.state === "action_required" ? "approval" : c.unread ? "unread" : c.state}
      </Status>
      {c.false_red ? (
        <Badge
          variant="warn"
          title={`GitHub shows this pull request red only because of ${c.superseded} older run(s) that a later run replaced (a cancelled run, then a passing one). The queue sets them aside.`}
        >
          red only on GitHub
        </Badge>
      ) : null}
    </span>
  );
}

const WHO_VARIANT: Record<PrWho, "highlight" | "info" | "outline"> = {
  maintainer: "highlight",
  agent: "info",
  ci: "outline",
  author: "outline",
};

export function WhoBadge({ who }: { who: PrWho }) {
  return (
    <Badge variant={WHO_VARIANT[who]} className="shrink-0">
      {WHO_LABEL[who]}
    </Badge>
  );
}

const ITEM: Record<string, { icon: ReactNode; label: string; className: string }> = {
  done: { icon: <Check className="size-3" />, label: "done", className: "border-good text-good-text" },
  todo: { icon: <CircleDot className="size-3" />, label: "to do", className: "border-warning text-warning" },
  wait: { icon: <Clock className="size-3" />, label: "waiting on CI or GitHub", className: "border-accent text-ink" },
  held: { icon: <Hand className="size-3" />, label: "held for the maintainer", className: "border-highlight text-ink" },
  note: { icon: <Info className="size-3" />, label: "a note, blocks nothing", className: "border-grid text-ink-2" },
};

/** Everything checked before a merge, item by item, with who moves each one that is left. */
export function ReadinessList({ items }: { items: PrReadinessItem[] }) {
  return (
    <ul className="flex flex-col gap-1.5" data-readiness>
      {items.map((i, n) => {
        const meta = ITEM[i.state] ?? ITEM.note;
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: an item's key repeats (one per unticked task)
          <li key={`${i.key}-${n}`} data-item={i.key} data-state={i.state} className="flex items-start gap-2 text-sm">
            <span
              className={cn(
                "mt-0.5 inline-flex size-5 shrink-0 items-center justify-center rounded-full border",
                meta?.className,
              )}
              title={meta?.label}
              aria-hidden="true"
            >
              {meta?.icon}
            </span>
            <span className="sr-only">{meta?.label}: </span>
            <span className={cn(i.state === "done" || i.state === "note" ? "text-ink-2" : undefined)}>{i.text}</span>
            {i.state === "todo" && i.who ? <span className="text-ink-2 text-xs">{`→ ${WHO_LABEL[i.who]}`}</span> : null}
          </li>
        );
      })}
    </ul>
  );
}

/** One readiness item in a word or two, for a badge: what kind of thing is left. */
const LEFT_WORD: Record<string, string> = {
  ci: "checks",
  base: "conflict",
  state: "draft",
  label: "needs label",
  tasks: "open tasks",
  threads: "review threads",
  review: "review",
  decision: "question",
  read: "unread",
};

/** What is left before the merge, as one small badge. One thing left is named; more are counted. */
export function LeftBadge({ r }: { r: PrRow }) {
  const left = leftItems(r);
  const v = r.readiness?.verdict;
  if (v === "ready") {
    return (
      <Badge
        variant="good"
        title={
          r.readiness.merge === "auto-merge"
            ? "Nothing is left: the repository's auto-merge lane may take it (its label), and GitHub merges it"
            : "Nothing is left: the merge is the maintainer's"
        }
      >
        ready
      </Badge>
    );
  }
  if (v === "waiting") return <Badge variant="info">waiting</Badge>;
  const first = left[0];
  return (
    <Badge
      variant="warn"
      className="shrink-0"
      title={left.map((i) => `${i.text}${i.who ? ` → ${WHO_LABEL[i.who]}` : ""}`).join("\n")}
    >
      {left.length === 1 && first ? (LEFT_WORD[first.key] ?? "1 left") : `${left.length} left`}
    </Badge>
  );
}

/** One pull request as one line: its name opens its readiness, the arrow opens GitHub. */
export function RowLine({ r, ctx, extra }: { r: PrRow; ctx: PrCtx; extra?: ReactNode }) {
  return (
    <div
      className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 border-grid border-b py-1.5 last:border-0 md:flex-nowrap"
      data-pr={r.key}
    >
      <span className="w-full shrink-0 truncate font-mono text-ink-2 text-xs md:w-36">{shortKey(r.key)}</span>
      <button
        type="button"
        className="min-w-0 flex-1 basis-full truncate text-left text-sm hover:underline md:basis-auto"
        onClick={() => ctx.open(r.key)}
        aria-label={`Open ${r.key}: ${r.title}`}
      >
        {r.title}
      </button>
      {r.draft ? <Badge variant="outline">draft</Badge> : null}
      {extra}
      <ChecksBadge r={r} />
      <LeftBadge r={r} />
      <span className="hidden min-w-14 text-right text-ink-2 text-xs md:inline">{ageText(r.age_days)}</span>
      <External href={r.url} className="text-xs">
        GitHub
      </External>
    </div>
  );
}

/** What a group's bulk action would plan. githubai plans these from the PR queue in a later release; until then the
 * line says what the plan would hold, and why it is off when it is. */
export function OfferNote({ offer }: { offer: Offer | null }) {
  if (!offer) return null;
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5 text-ink-2 text-xs" data-offer={offer.action}>
      <Badge variant="outline">{offer.label}</Badge>
      {offer.blocked ? <span>off: {offer.blocked}</span> : <span>bulk PR plans are not available yet</span>}
      {offer.over > 0 ? <span>{`+${offer.over} in a second plan`}</span> : null}
      {offer.standing ? <Badge variant="info">an agent may apply it</Badge> : null}
      {offer.spend ? (
        <Badge variant="warn" title="It runs the repository's own Claude workflow, which uses its Claude usage">
          uses Claude
        </Badge>
      ) : null}
    </span>
  );
}

/** A question asked of the maintainer, with its options. The text is data read from GitHub, shown as text. */
export function QuestionCard({ row, d, ctx }: { row: PrRow; d: PrDecision; ctx: PrCtx }) {
  return (
    <div
      className="flex flex-col gap-1.5 rounded-md border border-grid p-3"
      data-question={d.id}
      data-open={d.open || undefined}
    >
      <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs">
        <span className="font-mono text-ink-2">{shortKey(row.key)}</span>
        <button type="button" className="min-w-0 truncate text-ink-2 hover:underline" onClick={() => ctx.open(row.key)}>
          {row.title}
        </button>
        {d.url ? <External href={d.url}>the comment</External> : null}
      </div>
      <p className="font-semibold text-sm">{d.question}</p>
      {d.context ? <p className="whitespace-pre-wrap break-words text-ink-2 text-sm">{d.context}</p> : null}
      {d.problem ? (
        <Banner tone="warn" title="This question cannot be answered as it stands">
          {d.problem}. Fix the comment on GitHub.
        </Banner>
      ) : null}
      {d.open ? (
        <ul className="flex flex-col gap-1 text-sm">
          {d.options.map((o) => (
            <li key={o.key} data-option={o.key}>
              <b>{o.key}.</b> {o.text}
              {d.suggested === o.key ? (
                <Badge variant="info" className="ml-2">
                  suggested
                </Badge>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm">
          <b>Answered:</b> {answerText(d)}
          {d.decided?.note ? ` — ${d.decided.note}` : ""}
        </p>
      )}
      {d.suggested && d.suggested_why ? (
        <p className="text-ink-2 text-xs">{`Suggested ${d.suggested}: ${d.suggested_why}`}</p>
      ) : null}
      <p className="text-ink-2 text-xs">
        {[d.asked_by ? `Asked by ${d.asked_by}` : null, d.asked_at].filter(Boolean).join(", ")}
      </p>
    </div>
  );
}

/** One pull request: who moves it next, what is left before it merges, its checks and its gate. */
export function PrDialog({ row, onClose }: { row: PrRow | null; onClose: () => void }) {
  return (
    <Dialog open={Boolean(row)} onOpenChange={(open) => (open ? undefined : onClose())}>
      {row ? (
        <DialogContent
          className="sm:max-w-2xl"
          data-pr-dialog={row.key}
          // Opened from the address bar (?pr=), nothing had focus: the row's own button is where the keyboard goes.
          returnFocusTo={startsWith("aria-label", `Open ${row.key}:`)}
        >
          <DialogHeader>
            <DialogTitle>
              <Mono>{row.key}</Mono> {row.title}
            </DialogTitle>
            <DialogDescription>
              {row.next.action}: {row.next.why}
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-wrap items-center gap-2">
            <WhoBadge who={row.next.who} />
            <ChecksBadge r={row} />
            <LeftBadge r={row} />
            {row.gate.gated ? <Status tone="warn">gated</Status> : <Status tone="good">not gated</Status>}
            {row.draft ? <Badge variant="outline">draft</Badge> : null}
            <External href={row.url}>on GitHub</External>
          </div>
          <section>
            <h3 className="mb-1.5 font-semibold text-sm">Before it merges</h3>
            <ReadinessList items={row.readiness.items} />
          </section>
          <section>
            <h3 className="mb-1 font-semibold text-sm">Gate</h3>
            <p className="text-sm">{row.gate.reason}</p>
          </section>
          {row.check_runs.length ? (
            <section>
              <h3 className="mb-1 font-semibold text-sm">Checks on the head commit</h3>
              <ul className="flex flex-col gap-1 text-sm">
                {row.check_runs.map((c) => (
                  <li key={`${c.workflow}/${c.name}/${c.run_id ?? ""}`} className="flex flex-wrap items-center gap-2">
                    <Status tone={CHECK_TONE[c.state] ?? "info"}>{c.state}</Status>
                    <External href={c.url}>{c.workflow ? `${c.workflow} / ${c.name}` : c.name}</External>
                    {c.superseded ? <span className="text-ink-2 text-xs">{`${c.superseded} superseded`}</span> : null}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
          {row.triage?.next_action ? (
            <section>
              <h3 className="mb-1 font-semibold text-sm">The triage comment says</h3>
              <p className="whitespace-pre-wrap break-words text-ink-2 text-sm">{row.triage.next_action}</p>
            </section>
          ) : null}
        </DialogContent>
      ) : null}
    </Dialog>
  );
}
