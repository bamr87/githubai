// The PR queue: every open pull request in the workspace, read as decisions (GET /api/v1/prs, githubai.prs/v1; the
// engine's read model ported from the hub's prqueue.py and prdecide.py). Three views of one document:
//   Decide  the queue by the decision each group takes (PrDecide.tsx)
//   All     every row in one table, filtered from the address bar
//   Plans   what waits for a confirm, and what was applied (PlanList.tsx)
// A row opens its readiness in a dialog. The queue is never shown as complete when it was not read in full (NFR6).
// Ported from the hub's tools/console/web/src/pages/PrQueue.tsx on the toolkit; bulk PR plans arrive with FR21.

import { useQueryClient } from "@tanstack/react-query";
import { GitPullRequest, Search } from "lucide-react";
import { useMemo, useState } from "react";
import { useSearchParams } from "react-router";
import { qk, usePrQueue } from "../api/hooks";
import type { PrQueue as Doc, PrRow, PrWho } from "../api/types";
import { useWorkspace } from "../app/workspace";
import { type Column, DataTable } from "../components/DataTable";
import { Banner, External, Load, PageHeader, Section } from "../components/page";
import { Segmented } from "../components/Segmented";
import { Status } from "../components/Status";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { NativeSelect } from "../components/ui/native-select";
import { repoName } from "../lib/format";
import { PlanList } from "./PlanList";
import { PrDecide } from "./PrDecide";
import { ChecksBadge, LeftBadge, type PrCtx, PrDialog, WhoBadge } from "./PrParts";
import {
  asView,
  byKey,
  emptyMeansNone,
  type Filters,
  filterRows,
  shortKey,
  standingText,
  type View,
  WHO_LABEL,
  WHO_ORDER,
} from "./prQueueView";

const KINDS: Record<string, string> = {
  security: "Security",
  dependabot: "Dependabot",
  release: "Release",
  batch: "Batch across repos",
  harness: "AI automation",
  ratification: "Ratification",
  draft: "Draft",
};
const FLAGS: Record<string, string> = {
  unlabelled: "Gated, no gate label",
  "stale-comment": "Comment out of date",
  "no-comment": "No next-action comment",
  "open-tasks": "Unticked tasks",
  "tasks-contradict": "An unticked CI task, checks pass",
};
/** The flags worth a badge on a row; the rest are a filter away. */
const ROW_FLAGS: Record<string, string> = {
  unlabelled: "no gate label",
  "tasks-contradict": "tasks contradict CI",
  "stale-comment": "comment out of date",
};
const VERDICTS: Record<string, string> = { ready: "Ready to merge", waiting: "Waiting", "not-ready": "Not ready" };

function NextCell({ r }: { r: PrRow }) {
  const n = r.next;
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <div className="flex min-w-0 items-center gap-1.5">
        <WhoBadge who={n.who} />
        <span className="truncate text-sm">{n.action}</span>
      </div>
      <span className="truncate text-ink-2 text-xs" title={n.why}>
        {n.why}
      </span>
    </div>
  );
}

function FilterSelect({
  label,
  value,
  onChange,
  options,
  any,
}: {
  label: string;
  value: string;
  onChange: (v: string | null) => void;
  options: { value: string; label: string }[];
  any: string;
}) {
  return (
    <NativeSelect
      aria-label={label}
      value={value}
      onChange={(e) => onChange(e.currentTarget.value || null)}
      className="max-w-56"
    >
      <option value="">{any}</option>
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </NativeSelect>
  );
}

function AllTable({
  doc,
  ctx,
  sp,
  set,
}: {
  doc: Doc;
  ctx: PrCtx;
  sp: URLSearchParams;
  set: (c: Record<string, string | null>) => void;
}) {
  const f: Filters = {
    who: sp.get("who") ?? "all",
    kind: sp.get("kind") ?? "",
    gate: sp.get("gate") ?? "all",
    batch: sp.get("batch") ?? "",
    repo: sp.get("repo") ?? "",
    group: sp.get("group") ?? "",
    flag: sp.get("flag") ?? "",
    verdict: sp.get("verdict") ?? "",
    q: sp.get("q") ?? "",
  };
  const one = (k: string, v: string | null) => set({ [k]: v && v !== "all" ? v : null });
  const rows = filterRows(doc.rows, f);
  const repos = [...new Set(doc.rows.map((r) => r.repo))].sort((a, b) => repoName(a).localeCompare(repoName(b)));
  const flags = doc.counts.flags;
  const columns: Column<PrRow>[] = [
    {
      key: "pr",
      header: "Pull request",
      sort: (r) => `${repoName(r.repo)}#${String(r.number).padStart(6, "0")}`,
      render: (r) => (
        <div className="flex min-w-0 flex-col gap-0.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <External href={r.url} className="font-mono text-xs">
              {shortKey(r.key)}
            </External>
            {r.draft ? <Badge variant="outline">draft</Badge> : null}
            {r.private ? <Badge variant="outline">private</Badge> : null}
            {(r.decisions ?? []).some((d) => d.open) ? <Badge variant="highlight">question</Badge> : null}
            {r.kinds
              .filter((k) => k !== "draft")
              .map((k) => (
                <Badge key={k} variant="secondary">
                  {KINDS[k] ?? k}
                </Badge>
              ))}
            {r.flags
              .filter((x) => ROW_FLAGS[x])
              .map((x) => (
                <Badge key={x} variant="warn" title={FLAGS[x]}>
                  {ROW_FLAGS[x]}
                </Badge>
              ))}
            {r.review_threads ? (
              <Badge variant="warn">{`${r.review_threads} thread${r.review_threads === 1 ? "" : "s"}`}</Badge>
            ) : null}
          </div>
          <span className="line-clamp-1 text-sm" title={r.title}>
            {r.title}
          </span>
        </div>
      ),
    },
    { key: "checks", header: "Checks", sort: (r) => r.checks.state, render: (r) => <ChecksBadge r={r} />, width: 112 },
    {
      key: "gate",
      header: "Gate",
      sort: (r) => (r.gate.gated ? 0 : 1),
      width: 92,
      render: (r) => (
        <span title={r.gate.reason}>
          {r.gate.gated ? <Status tone="warn">gated</Status> : <Status tone="good">open</Status>}
        </span>
      ),
    },
    {
      key: "left",
      header: "Before merge",
      sort: (r) => r.readiness.left,
      width: 104,
      render: (r) => <LeftBadge r={r} />,
      title: "What is left before it merges",
    },
    {
      key: "next",
      header: "Who moves next",
      sort: (r) => `${WHO_ORDER.indexOf(r.next.who)}${r.gate.gated ? 0 : 1}`,
      render: (r) => <NextCell r={r} />,
      width: 240,
    },
    {
      key: "age",
      header: "Age",
      num: true,
      sort: (r) => r.age_days ?? 0,
      width: 52,
      title: "Days since it was opened",
      render: (r) => `${r.age_days ?? "—"}d`,
    },
    {
      key: "idle",
      header: "Idle",
      num: true,
      sort: (r) => r.idle_days ?? 0,
      width: 52,
      title: "Days since it last changed",
      render: (r) => `${r.idle_days ?? "—"}d`,
    },
  ];
  const who: { value: PrWho | "all"; label: string }[] = [
    { value: "all", label: `All ${doc.counts.total}` },
    ...WHO_ORDER.map((w) => ({ value: w, label: `${WHO_LABEL[w]} ${doc.counts.who[w] ?? 0}` })),
  ];
  return (
    <>
      <div className="mb-3 flex flex-wrap items-center gap-2" data-who-tabs>
        <Segmented label="Who moves next" value={f.who} options={who} onChange={(v) => one("who", v)} />
        <Segmented
          label="Gate"
          value={f.gate}
          options={[
            { value: "all", label: "Gated or not" },
            { value: "gated", label: `Gated ${doc.counts.gated}` },
            { value: "ungated", label: `Ungated ${doc.counts.ungated}` },
          ]}
          onChange={(v) => one("gate", v)}
        />
      </div>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <div className="relative w-full max-w-64">
          <Search
            className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-ink-2"
            aria-hidden="true"
          />
          <Input
            data-page-search
            aria-label="Filter pull requests"
            placeholder="Filter…  ( / )"
            value={f.q}
            onChange={(e) => one("q", e.currentTarget.value)}
            className="h-8 pl-8"
          />
        </div>
        <FilterSelect
          label="Decision group"
          value={f.group}
          onChange={(v) => one("group", v)}
          any="Every decision"
          options={doc.groups.map((g) => ({ value: g.id, label: `${g.title} (${g.count})` }))}
        />
        <FilterSelect
          label="Repository"
          value={f.repo}
          onChange={(v) => one("repo", v)}
          any="Every repo"
          options={repos.map((r) => ({ value: r, label: repoName(r) }))}
        />
        <FilterSelect
          label="Kind"
          value={f.kind}
          onChange={(v) => one("kind", v)}
          any="Every kind"
          options={Object.entries(KINDS).map(([value, label]) => ({
            value,
            label: `${label} (${doc.counts.kinds[value as keyof typeof doc.counts.kinds] ?? 0})`,
          }))}
        />
        <FilterSelect
          label="Says one thing, is another"
          value={f.flag}
          onChange={(v) => one("flag", v)}
          any="Any flag"
          options={Object.entries(FLAGS).map(([value, label]) => ({
            value,
            label: `${label} (${flags[value as keyof typeof flags] ?? 0})`,
          }))}
        />
        <FilterSelect
          label="Merge readiness"
          value={f.verdict}
          onChange={(v) => one("verdict", v)}
          any="Any readiness"
          options={Object.entries(VERDICTS).map(([value, label]) => ({
            value,
            label: `${label} (${doc.counts.readiness[value as keyof typeof doc.counts.readiness] ?? 0})`,
          }))}
        />
        {f.batch ? (
          <Button
            size="xs"
            variant="secondary"
            onClick={() => one("batch", null)}
            aria-label={`Clear the batch filter ${f.batch}`}
          >
            batch {f.batch} ×
          </Button>
        ) : null}
        <span className="text-ink-2 text-sm" data-shown-count>
          {rows.length} of {doc.counts.total}
        </span>
      </div>
      {doc.batches.length ? (
        <div className="mb-3 flex flex-wrap items-center gap-1.5" data-batches>
          <span className="text-ink-2 text-xs">Batches (one branch in several repositories):</span>
          {doc.batches.map((b) => (
            <Button
              key={b.head}
              size="xs"
              variant={f.batch === b.head ? "default" : "outline"}
              aria-pressed={f.batch === b.head}
              title={`${b.count} pull requests in ${b.repos} repos: ${b.green} green, ${b.gated} gated, ${b.draft} drafts`}
              onClick={() => one("batch", f.batch === b.head ? null : b.head)}
            >
              {b.head} · {b.count}
            </Button>
          ))}
        </div>
      ) : null}
      <DataTable<PrRow>
        label="Open pull requests"
        rows={rows}
        columns={columns}
        rowKey={(r) => r.key}
        rowLabel={(r) => r.key}
        onActivate={(r) => ctx.open(r.key)}
        tone={(r) => (r.checks.state === "failing" ? "crit" : r.gate.gated ? undefined : "muted")}
        open={(r) => r.url}
        copy={(r) => r.url}
        initialSort={{ key: "next", desc: false }}
        keys
        empty={
          doc.rows.length
            ? "Nothing matches these filters."
            : emptyMeansNone(doc)
              ? "No open pull request in this workspace."
              : "No pull request could be read: the message above says why."
        }
        minWidth={980}
        dense
      />
      <Section
        title="The actions"
        description="What each bulk action would write and what governs it. Merge and close are not built: you merge on GitHub."
      >
        <ul className="flex flex-col gap-1">
          {doc.actions.map((a) => (
            <li key={a.id} className="flex items-start gap-2 text-sm">
              <Status tone={a.enabled ? "good" : "warn"}>{a.enabled ? "on" : "off"}</Status>
              <span>
                <b>{a.title}</b> — writes {a.writes}. {a.governed}.{a.enabled ? "" : ` ${a.why}`}
                {a.standing ? " An agent may apply it without asking you (auto-apply is on)." : ""}
              </span>
            </li>
          ))}
        </ul>
      </Section>
    </>
  );
}

/** The queue as a strip of its groups: how much waits on whom, each a step to that group. */
function Flow({ doc, onGroup }: { doc: Doc; onGroup: (id: string) => void }) {
  return (
    <nav aria-label="Decision groups" className="mb-2 flex flex-wrap gap-1.5" data-flow>
      {doc.groups.map((g) => (
        <Button
          key={g.id}
          size="xs"
          variant="outline"
          title={g.hint}
          onClick={() => onGroup(g.id)}
          data-flow-group={g.id}
        >
          {g.title} · {g.count}
          {g.id === "fix-checks" && g.parts.length ? ` (${g.parts.length} causes)` : ""}
        </Button>
      ))}
    </nav>
  );
}

function QueueStatus({ doc, onRetry, retrying }: { doc: Doc; onRetry?: () => void; retrying?: boolean }) {
  if (doc.status === "ok" && doc.complete && !doc.warnings.length && !doc.errors.length) return null;
  const title =
    doc.status === "error"
      ? "The queue could not be read"
      : !doc.complete
        ? doc.counts.unread
          ? `Read ${doc.counts.total - doc.counts.unread} of ${doc.counts.total} pull requests: the rest are not shown as passing`
          : "Part of the queue is not current: nothing it did not read is shown as passing"
        : "The queue is current, with a warning";
  return (
    <Banner tone={doc.status === "error" ? "crit" : "warn"} title={title}>
      <div className="flex flex-col gap-0.5">
        {doc.warnings.map((w) => (
          <span key={w}>{w}</span>
        ))}
        {doc.errors.slice(0, 3).map((e) => (
          <span key={`${e.stage ?? ""}:${e.message}`}>
            {[e.stage, e.kind].filter(Boolean).join("/")}
            {e.stage || e.kind ? ": " : ""}
            {e.message}
          </span>
        ))}
        {doc.hint ? <span>{doc.hint}</span> : null}
        {onRetry && !emptyMeansNone(doc) ? (
          <span>
            <Button
              size="xs"
              variant="outline"
              className="mt-1.5"
              aria-disabled={retrying || undefined}
              onClick={onRetry}
            >
              {retrying ? "Reading GitHub…" : "Try again"}
            </Button>
          </span>
        ) : null}
      </div>
    </Banner>
  );
}

function Page({ doc, onRetry, retrying }: { doc: Doc; onRetry?: () => void; retrying?: boolean }) {
  const [sp, setSp] = useSearchParams();
  const view = asView(sp.get("view"));
  const prKey = sp.get("pr");
  const rows = useMemo(() => byKey(doc.rows), [doc.rows]);
  const set = (changes: Record<string, string | null>) => {
    const next = new URLSearchParams(sp);
    for (const [k, v] of Object.entries(changes)) {
      if (v) next.set(k, v);
      else next.delete(k);
    }
    setSp(next, { replace: true });
  };
  const ctx: PrCtx = { doc, rows, open: (key) => set({ pr: key }) };
  const toGroup = (id: string) => {
    if (view === "decide")
      document.querySelector(`[data-group="${CSS.escape(id)}"]`)?.scrollIntoView({ block: "start" });
    else set({ view: "all", group: id });
  };
  const tabs: { value: View; label: string }[] = [
    { value: "decide", label: "Decide" },
    { value: "all", label: `All ${doc.counts.total}` },
    { value: "plans", label: "Plans" },
  ];
  return (
    <>
      <QueueStatus doc={doc} onRetry={onRetry} retrying={retrying} />
      <Flow doc={doc} onGroup={toGroup} />
      <p className="mb-3 text-ink-2 text-sm" data-standing={doc.standing.enabled ? "on" : "off"}>
        {standingText(doc)}
      </p>
      <Segmented
        label="View"
        value={view}
        options={tabs}
        onChange={(v) => set({ view: v === "decide" ? null : v })}
        className="mb-4"
      />
      {view === "decide" ? (
        <PrDecide ctx={ctx} onTable={(g) => set({ view: "all", group: g })} />
      ) : view === "all" ? (
        <AllTable doc={doc} ctx={ctx} sp={sp} set={set} />
      ) : (
        <PlanList workspace={doc.workspace} />
      )}
      <PrDialog row={prKey ? (rows.get(prKey) ?? null) : null} onClose={() => set({ pr: null })} />
    </>
  );
}

export function PrQueue() {
  const { workspace } = useWorkspace();
  const queue = usePrQueue(workspace);
  const qc = useQueryClient();
  const [reading, setReading] = useState(false);
  const readNow = async () => {
    if (!workspace || reading) return;
    setReading(true);
    try {
      await qc.refetchQueries({ queryKey: qk.prs(workspace) });
    } finally {
      setReading(false);
    }
  };
  const doc = queue.data;
  return (
    <>
      <PageHeader
        title="PR queue"
        badges={
          doc ? (
            <Status tone={doc.status === "error" ? "crit" : doc.complete && doc.status === "ok" ? "good" : "warn"}>
              {doc.status === "ok" && doc.complete ? "current" : doc.status === "ok" ? "incomplete" : doc.status}
            </Status>
          ) : null
        }
        description={`Every open pull request in ${workspace ?? "the workspace"}, read as decisions: what is asked of the maintainer, what is ready for a merge, and what an agent, CI or the author moves next. Open one to see what is left before it merges.`}
        actions={
          <Button
            size="sm"
            variant="outline"
            disabled={!workspace || reading || queue.isFetching}
            onClick={() => void readNow()}
          >
            <GitPullRequest aria-hidden="true" />
            {reading || queue.isFetching ? "Reading GitHub…" : "Read GitHub now"}
          </Button>
        }
      />
      {workspace ? (
        <Load q={queue} rows={6}>
          {(d) => <Page doc={d} onRetry={() => void readNow()} retrying={reading || queue.isFetching} />}
        </Load>
      ) : (
        <Banner tone="info" title="No workspace yet">
          Connect to GitHub on Home, then choose a workspace in the header.
        </Banner>
      )}
    </>
  );
}
