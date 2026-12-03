// Audit: every operation githubai applied in the workspace, newest first (FR28, NFR10): who confirmed it, from which
// surface, the action, the target, the plan it belonged to and how it went. Rows hold ids and digests, never
// GitHub text (constitution I4). Above it, the plans that still wait for a person's confirm.

import { Search } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import { useAudit } from "../api/hooks";
import type { AuditRow } from "../api/types";
import { to } from "../app/links";
import { useWorkspace } from "../app/workspace";
import { type Column, DataTable } from "../components/DataTable";
import { Load, Mono, PageHeader, Section, Truncated } from "../components/page";
import { Status, type Tone } from "../components/Status";
import { Input } from "../components/ui/input";
import { includesText, targetText, viaText, when } from "../lib/format";
import { PlanList } from "./PlanList";

const OUTCOME: Record<AuditRow["outcome"], Tone> = { ok: "good", failed: "crit", refused: "warn" };
const ACTION: Record<string, string> = { "run.rerun_failed": "Re-run failed jobs", "run.cancel": "Cancel a run" };

export function Audit() {
  const { workspace } = useWorkspace();
  const audit = useAudit(workspace);
  const [q, setQ] = useState("");
  const columns: Column<AuditRow>[] = [
    {
      key: "at",
      header: "When",
      sort: (a) => a.at,
      render: (a) => <span className="text-ink-2 text-xs">{when(a.at)}</span>,
    },
    {
      key: "outcome",
      header: "Outcome",
      sort: (a) => a.outcome,
      render: (a) => <Status tone={OUTCOME[a.outcome]}>{a.outcome}</Status>,
      width: 100,
    },
    {
      key: "action",
      header: "Action",
      sort: (a) => a.action,
      render: (a) => <span className="text-sm">{ACTION[a.action] ?? a.action}</span>,
    },
    {
      key: "repo",
      header: "Repository",
      sort: (a) => a.repo,
      render: (a) => (
        <Link className="link font-mono text-[13px]" to={to.repo(a.repo)}>
          {a.repo}
        </Link>
      ),
    },
    {
      key: "target",
      header: "Target",
      sort: (a) => a.target,
      render: (a) => <Mono>{targetText(a.target, a.number)}</Mono>,
    },
    {
      key: "login",
      header: "Confirmed by",
      sort: (a) => a.login,
      render: (a) => <span className="text-sm">{a.login}</span>,
    },
    {
      key: "via",
      header: "Via",
      sort: (a) => a.via,
      title: "How the write reached githubai: VS Code, githubai's key, your own GitHub token, or the demo",
      render: (a) => <span className="text-sm">{viaText(a.via)}</span>,
      width: 96,
    },
    {
      key: "status",
      header: "GitHub",
      num: true,
      sort: (a) => a.status ?? 0,
      title: "GitHub's HTTP status for the write",
      render: (a) => (a.status === null ? "—" : a.status),
      width: 70,
    },
    {
      key: "error",
      header: "Error",
      sort: (a) => a.error ?? "",
      render: (a) => <span className="text-ink-2 text-xs">{a.error ?? ""}</span>,
    },
    { key: "plan", header: "Plan", render: (a) => <Mono dim>{a.plan_id}</Mono> },
  ];
  return (
    <>
      <PageHeader
        title="Audit"
        description={`Every write githubai applied in ${workspace ?? "this workspace"}, newest first: who confirmed it, from where, and how GitHub answered. Each row names the plan it came from; nothing here holds GitHub's text.`}
      />
      <Section
        title="Waiting for a confirm"
        description="Plans made here or proposed by an agent that nobody has applied yet. A plan expires 15 minutes after it was made."
        className="mt-0"
      >
        <PlanList workspace={workspace} pendingOnly />
      </Section>
      <Section title="Applied">
        <Load q={audit} rows={6}>
          {(list) => {
            const rows = list.items.filter((a) =>
              includesText(
                [a.repo, targetText(a.target, a.number), a.login, a.action, a.plan_id, viaText(a.via), a.outcome],
                q,
              ),
            );
            return (
              <>
                <Truncated list={list} what="audit row" />
                <div className="mb-3 flex flex-wrap items-center gap-3">
                  <div className="relative w-full max-w-72">
                    <Search
                      className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-ink-2"
                      aria-hidden="true"
                    />
                    <Input
                      data-page-search
                      aria-label="Filter the audit log"
                      placeholder="Filter…  ( / )"
                      value={q}
                      onChange={(e) => setQ(e.currentTarget.value)}
                      className="h-8 pl-8"
                    />
                  </div>
                  <span className="text-ink-2 text-sm" data-shown-count>
                    {rows.length} of {list.items.length}
                  </span>
                </div>
                <DataTable<AuditRow>
                  label="Applied operations"
                  rows={rows}
                  columns={columns}
                  keys
                  rowKey={(a) => a.id}
                  tone={(a) => (a.outcome === "failed" ? "crit" : a.outcome === "refused" ? "warn" : undefined)}
                  initialSort={{ key: "at", desc: true }}
                  empty="No writes yet. Re-run or cancel a run from a repository's Runs tab; each applied operation is listed here."
                  minWidth={1000}
                  dense
                />
              </>
            );
          }}
        </Load>
      </Section>
    </>
  );
}
