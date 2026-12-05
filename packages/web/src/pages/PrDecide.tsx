// The PR queue by decision: one card per group of pull requests that take the same decision (the engine's groups),
// in the order a maintainer works them. The questions asked of the maintainer come first; then what is ready for a
// merge; then what an agent or CI moves; failing checks are grouped by cause, because one fix often covers several
// pull requests. Ported from the hub's tools/console/web/src/pages/PrDecide.tsx on the toolkit.

import { useState } from "react";
import type { PrGroup, PrGroupPart, PrHygiene } from "../api/types";
import { Empty } from "../components/page";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { OfferNote, type PrCtx, QuestionCard, RowLine, WhoBadge } from "./PrParts";
import {
  emptyMeansNone,
  groupOffer,
  hygieneOffer,
  offerFor,
  openQuestions,
  owedByAuthor,
  readyCandidates,
  rowsOf,
} from "./prQueueView";

const SHOWN = 6;

/** The first few rows of a group or a part, and a button that shows the rest in place. */
function Rows({ keys, ctx }: { keys: string[]; ctx: PrCtx }) {
  const [all, setAll] = useState(false);
  const rows = rowsOf(keys, ctx.rows);
  const shown = all ? rows : rows.slice(0, SHOWN);
  return (
    <div className="flex flex-col">
      {shown.map((r) => (
        <RowLine key={r.key} r={r} ctx={ctx} />
      ))}
      {rows.length > SHOWN ? (
        <Button variant="link" size="xs" className="self-start px-0" onClick={() => setAll((v) => !v)}>
          {all ? "Show fewer" : `Show all ${rows.length}`}
        </Button>
      ) : null}
    </div>
  );
}

/** The author's group: each pull request with what its author still owes. */
function AuthorRows({ keys, ctx }: { keys: string[]; ctx: PrCtx }) {
  return (
    <div className="flex flex-col gap-1.5">
      {rowsOf(keys, ctx.rows).map((r) => {
        const owed = owedByAuthor(r);
        return (
          <div key={r.key} data-owed={r.key}>
            <RowLine r={r} ctx={ctx} />
            {owed.length ? <p className="line-clamp-2 pl-3 text-ink-2 text-xs">{`owes: ${owed.join(" · ")}`}</p> : null}
          </div>
        );
      })}
    </div>
  );
}

function Part({ g, part, ctx }: { g: PrGroup; part: PrGroupPart; ctx: PrCtx }) {
  // A cause of failure is fixed once, so its plan is for that cause alone.
  const offer = g.id === "fix-checks" ? offerFor(g.act, part.keys, ctx.doc, ctx.rows) : null;
  return (
    <div className="flex flex-col gap-1" data-part={part.id}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <h3 className="font-semibold text-sm">{part.title}</h3>
          <Badge variant="secondary">{part.count}</Badge>
        </div>
        <OfferNote offer={offer} />
      </div>
      <Rows keys={part.keys} ctx={ctx} />
    </div>
  );
}

function GroupCard({ g, ctx, onTable }: { g: PrGroup; ctx: PrCtx; onTable: (group: string) => void }) {
  // The author's group has no action of its own; its green drafts can be planned ready, which the maintainer confirms.
  const offer =
    g.id === "fix-checks"
      ? null
      : g.id === "author"
        ? offerFor(
            "ready",
            readyCandidates(rowsOf(g.keys, ctx.rows)).map((r) => r.key),
            ctx.doc,
            ctx.rows,
          )
        : groupOffer(g, ctx.doc, ctx.rows);
  const questions = g.id === "questions" ? openQuestions(rowsOf(g.keys, ctx.rows)) : [];
  return (
    <section
      className="rounded-lg border border-grid bg-surface p-4"
      data-group={g.id}
      aria-labelledby={`group-${g.id}`}
    >
      <div className="flex flex-col gap-2.5">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <h2 id={`group-${g.id}`} className="font-semibold text-[15px]">
              {g.title}
            </h2>
            <Badge variant="secondary" data-group-count>
              {g.count}
            </Badge>
            <WhoBadge who={g.who} />
            {g.parts.length > 1 && g.id === "fix-checks" ? (
              <span className="text-ink-2 text-xs">{`${g.parts.length} causes`}</span>
            ) : null}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <OfferNote offer={offer} />
            <Button variant="link" size="xs" className="px-0" onClick={() => onTable(g.id)}>
              Open in the table
            </Button>
          </div>
        </div>
        <p className="max-w-[900px] text-ink-2 text-sm">{g.hint}</p>
        {g.id === "questions" ? (
          <div className="flex flex-col gap-2">
            {questions.map(({ row, decision }) => (
              <QuestionCard key={`${row.key}:${decision.id}`} row={row} d={decision} ctx={ctx} />
            ))}
          </div>
        ) : g.parts.length ? (
          <div className="flex flex-col gap-3 border-grid border-l-2 pl-3">
            {g.parts.map((p) => (
              <Part key={p.id} g={g} part={p} ctx={ctx} />
            ))}
          </div>
        ) : g.id === "author" ? (
          <AuthorRows keys={g.keys} ctx={ctx} />
        ) : (
          <Rows keys={g.keys} ctx={ctx} />
        )}
      </div>
    </section>
  );
}

function HygieneLine({ h, ctx }: { h: PrHygiene; ctx: PrCtx }) {
  return (
    <div className="flex flex-col gap-0.5" data-hygiene={h.id}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <h3 className="font-semibold text-sm">{h.title}</h3>
          <Badge variant="secondary">{h.count + (h.blocked?.count ?? 0)}</Badge>
        </div>
        <OfferNote offer={hygieneOffer(h, ctx.doc, ctx.rows)} />
      </div>
      <p className="text-ink-2 text-sm">{h.hint}</p>
      {h.blocked ? (
        <p className="text-ink-2 text-xs">{`${h.blocked.count} more cannot be labelled: ${h.blocked.why} (${h.blocked.repos
          .map((r) => r.split("/")[1] ?? r)
          .join(", ")}).`}</p>
      ) : null}
    </div>
  );
}

export function PrDecide({ ctx, onTable }: { ctx: PrCtx; onTable: (group: string) => void }) {
  const { doc } = ctx;
  if (!doc.groups.length) {
    return (
      <Empty>
        {emptyMeansNone(doc)
          ? "No open pull request in this workspace."
          : "No pull request could be read: the message above says why."}
      </Empty>
    );
  }
  return (
    <div className="flex flex-col gap-3" data-decide>
      {doc.groups.map((g) => (
        <GroupCard key={g.id} g={g} ctx={ctx} onTable={onTable} />
      ))}
      {doc.hygiene.length ? (
        <section
          className="rounded-lg border border-grid bg-surface p-4"
          data-group="hygiene"
          aria-labelledby="group-hygiene"
        >
          <div className="flex flex-col gap-2.5">
            <div className="flex items-center gap-2">
              <h2 id="group-hygiene" className="font-semibold text-[15px]">
                What the pull requests say about themselves
              </h2>
              <WhoBadge who="agent" />
            </div>
            <p className="max-w-[900px] text-ink-2 text-sm">
              A label or a comment that disagrees with the queue's reading. Each is work an agent can close; none of it
              changes who merges.
            </p>
            {doc.hygiene.map((h) => (
              <HygieneLine key={h.id} h={h} ctx={ctx} />
            ))}
          </div>
        </section>
      ) : null}
    </div>
  );
}
