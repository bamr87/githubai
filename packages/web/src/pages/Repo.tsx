// One repository, live from GitHub (FR5): issues, pull requests, Actions runs with their jobs and steps, and
// workflows. Re-run failed jobs and Cancel are plans (FR9, constitution I2): the button asks the core for a preview,
// ConfirmPlan shows it, and only a confirm there writes. A person without push permission sees both buttons off,
// and the core re-checks the permission live at apply anyway. Ported from the hub's github/RepoManager.tsx; issue
// threads arrive in P1, issue and label writes in P2.

import { rerunRefusal } from "@bamr87/githubai-engine";
import { RotateCcw, Square } from "lucide-react";
import { Link, useParams, useSearchParams } from "react-router";
import { useIssues, usePulls, useRepo, useRunJobs, useRuns, useWorkflows } from "../api/hooks";
import type { Issue, Pull, RepoDetail, Run, RunJob, Workflow } from "../api/types";
import { to } from "../app/links";
import { usePlanConfirm } from "../components/ConfirmPlan";
import { type Column, DataTable } from "../components/DataTable";
import { Banner, External, Load, Mono, PageHeader, Section, Truncated } from "../components/page";
import { Segmented } from "../components/Segmented";
import { Conclusion, RunState, Status } from "../components/Status";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../components/ui/tabs";
import { duration, fmt, when } from "../lib/format";
import { canWrite, PermissionBadge } from "./Repos";

const TABS = ["issues", "pulls", "runs", "workflows"] as const;
type Tab = (typeof TABS)[number];
const asTab = (v: string | null): Tab => (TABS.includes(v as Tab) ? (v as Tab) : "issues");

function Labels({ names }: { names: string[] }) {
  if (!names.length) return null;
  return (
    <span className="flex flex-wrap gap-1">
      {names.map((n) => (
        <Badge key={n} variant="outline">
          {n}
        </Badge>
      ))}
    </span>
  );
}

function IssuesTab({ nwo }: { nwo: string }) {
  const issues = useIssues(nwo);
  const columns: Column<Issue>[] = [
    { key: "n", header: "#", num: true, sort: (i) => i.number, render: (i) => i.number, width: 64 },
    {
      key: "t",
      header: "Title",
      sort: (i) => i.title,
      render: (i) => (
        <div className="flex min-w-0 flex-col gap-1">
          <External href={i.html_url} className="font-medium text-sm">
            {i.title}
          </External>
          <Labels names={i.labels} />
        </div>
      ),
    },
    { key: "u", header: "Author", sort: (i) => i.user ?? "", render: (i) => <span className="text-sm">{i.user}</span> },
    { key: "c", header: "Comments", num: true, sort: (i) => i.comments, render: (i) => i.comments },
    {
      key: "up",
      header: "Updated",
      sort: (i) => i.updated_at,
      render: (i) => <span className="text-ink-2 text-xs">{when(i.updated_at)}</span>,
    },
  ];
  return (
    <Load q={issues} rows={6}>
      {(list) => (
        <>
          <Truncated list={list} what="issue" />
          <DataTable<Issue>
            label={`Open issues in ${nwo}`}
            rows={list.items}
            columns={columns}
            keys
            rowKey={(i) => String(i.number)}
            open={(i) => i.html_url}
            copy={(i) => i.html_url}
            initialSort={{ key: "up", desc: true }}
            empty="No open issues."
            minWidth={720}
          />
        </>
      )}
    </Load>
  );
}

function PullsTab({ nwo }: { nwo: string }) {
  const pulls = usePulls(nwo);
  const columns: Column<Pull>[] = [
    { key: "n", header: "#", num: true, sort: (p) => p.number, render: (p) => p.number, width: 64 },
    {
      key: "t",
      header: "Title",
      sort: (p) => p.title,
      render: (p) => (
        <div className="flex min-w-0 flex-col gap-1">
          <span className="flex flex-wrap items-center gap-1.5">
            <External href={p.html_url} className="font-medium text-sm">
              {p.title}
            </External>
            {p.draft ? <Badge variant="outline">draft</Badge> : null}
          </span>
          <Labels names={p.labels} />
        </div>
      ),
    },
    {
      key: "b",
      header: "Branch",
      render: (p) => (
        <Mono dim>
          {p.head} → {p.base}
        </Mono>
      ),
    },
    { key: "u", header: "Author", sort: (p) => p.user ?? "", render: (p) => <span className="text-sm">{p.user}</span> },
    {
      key: "up",
      header: "Updated",
      sort: (p) => p.updated_at,
      render: (p) => <span className="text-ink-2 text-xs">{when(p.updated_at)}</span>,
    },
  ];
  return (
    <Load q={pulls} rows={6}>
      {(list) => (
        <>
          <Truncated list={list} what="pull request" />
          <p className="mb-2 text-ink-2 text-sm">
            Who moves each one next, and what is left before it merges, is in the{" "}
            <Link className="link" to={to.prs({ repo: nwo, view: "all" })}>
              PR queue
            </Link>
            .
          </p>
          <DataTable<Pull>
            label={`Open pull requests in ${nwo}`}
            rows={list.items}
            columns={columns}
            keys
            rowKey={(p) => String(p.number)}
            open={(p) => p.html_url}
            copy={(p) => p.html_url}
            initialSort={{ key: "up", desc: true }}
            empty="No open pull requests."
            minWidth={760}
          />
        </>
      )}
    </Load>
  );
}

function JobRow({ job }: { job: RunJob }) {
  const took = job.started_at && job.completed_at ? Date.parse(job.completed_at) - Date.parse(job.started_at) : null;
  return (
    <li className="rounded-md border border-grid bg-surface p-3" data-job={job.id}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium text-sm">{job.name}</span>
        <RunState status={job.status} conclusion={job.conclusion} />
        <span className="text-ink-2 text-xs">{took !== null && Number.isFinite(took) ? duration(took) : ""}</span>
        <span className="flex-1" />
        <External href={job.html_url} className="text-xs">
          on GitHub
        </External>
      </div>
      {job.steps.length ? (
        <details className="mt-2">
          <summary className="cursor-pointer text-ink-2 text-sm">{`${job.steps.length} steps`}</summary>
          <ol className="mt-1.5 flex flex-col gap-1">
            {job.steps.map((s) => (
              <li key={s.number} className="flex flex-wrap items-center gap-2 text-sm">
                <span className="w-6 text-right font-mono text-ink-2 text-xs">{s.number}</span>
                <span className="min-w-0 flex-1 break-words">{s.name}</span>
                {s.status === "completed" ? (
                  <Conclusion value={s.conclusion} />
                ) : (
                  <Status tone="info">{s.status.replace(/_/g, " ")}</Status>
                )}
              </li>
            ))}
          </ol>
        </details>
      ) : null}
    </li>
  );
}

function RunJobs({ nwo, run, onClose }: { nwo: string; run: Run; onClose: () => void }) {
  const jobs = useRunJobs(nwo, run.id);
  return (
    <Section
      title={`Jobs of run ${run.run_number}${run.run_attempt > 1 ? `, attempt ${run.run_attempt}` : ""}: ${run.name ?? ""}`}
      description={run.display_title ?? undefined}
      actions={
        <>
          <External href={run.html_url} className="text-sm">
            the run on GitHub
          </External>
          <Button size="xs" variant="outline" onClick={onClose}>
            Close
          </Button>
        </>
      }
    >
      <Load q={jobs} rows={3}>
        {(list) => (
          <>
            <Truncated list={list} what="job" />
            {list.items.length ? (
              <ul className="flex flex-col gap-2" data-run-jobs={run.id}>
                {list.items.map((j) => (
                  <JobRow key={j.id} job={j} />
                ))}
              </ul>
            ) : (
              <p className="text-ink-2 text-sm">This run has no jobs yet.</p>
            )}
          </>
        )}
      </Load>
    </Section>
  );
}

type RunFilter = "all" | "failed" | "active";

function RunsTab({ repo }: { repo: RepoDetail }) {
  const nwo = repo.full_name;
  const runs = useRuns(nwo);
  const [sp, setSp] = useSearchParams();
  const plan = usePlanConfirm();
  // Re-run failed is offered only where GitHub re-runs (the engine's rule: failed, cancelled or timed out, and within
  // GitHub's 30 days by GitHub's own clock on the answer; a recorded world sends none, so its runs never age out).
  const asOf = runs.data?.as_of ? new Date(runs.data.as_of) : null;
  const rerunnable = (r: Run) => rerunRefusal(r, asOf) === null;
  const filter = (["all", "failed", "active"].includes(sp.get("runs") ?? "") ? sp.get("runs") : "all") as RunFilter;
  const selected = Number(sp.get("run")) || null;
  const writable = canWrite(repo.permission);
  const set = (k: string, v: string | null) => {
    const next = new URLSearchParams(sp);
    if (v) next.set(k, v);
    else next.delete(k);
    setSp(next, { replace: true });
  };
  const busyFor = (action: string, id: number) => plan.busy === `${action}:${nwo}:${id}`;
  // While its plan is being made the button stays focusable (aria-disabled, the click ignored), so the keyboard is
  // still on it when the confirm opens and returns to it when the confirm closes.
  const propose = (action: "run.rerun_failed" | "run.cancel", r: Run) => {
    if (busyFor(action, r.id)) return;
    void plan.propose({ action, targets: [{ repo: nwo, kind: "run", id: r.id }] });
  };

  const columns: Column<Run>[] = [
    {
      key: "w",
      header: "Workflow",
      sort: (r) => r.name ?? "",
      render: (r) => (
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="font-medium text-sm">{r.name ?? r.path ?? `workflow ${r.workflow_id}`}</span>
          <span className="line-clamp-1 text-ink-2 text-xs">{r.display_title}</span>
        </div>
      ),
    },
    { key: "e", header: "Event", sort: (r) => r.event, render: (r) => <span className="text-sm">{r.event}</span> },
    { key: "b", header: "Branch", sort: (r) => r.branch ?? "", render: (r) => <Mono dim>{r.branch ?? ""}</Mono> },
    {
      key: "s",
      header: "Result",
      sort: (r) => (r.status === "completed" ? (r.conclusion ?? "") : (r.status ?? "")),
      render: (r) => <RunState status={r.status} conclusion={r.conclusion} />,
    },
    { key: "a", header: "Attempt", num: true, sort: (r) => r.run_attempt, render: (r) => r.run_attempt, width: 70 },
    {
      key: "t",
      header: "Started",
      sort: (r) => r.created_at,
      render: (r) => <span className="text-ink-2 text-xs">{when(r.created_at)}</span>,
    },
    {
      key: "x",
      header: "",
      title: "Run controls",
      render: (r) => (
        <div className="flex flex-nowrap gap-1">
          {rerunnable(r) ? (
            <Button
              size="xs"
              variant="outline"
              disabled={!writable}
              aria-disabled={busyFor("run.rerun_failed", r.id) || undefined}
              onClick={() => propose("run.rerun_failed", r)}
              aria-label={`Re-run failed: run ${r.run_number} (${r.name ?? r.id})`}
              data-rerun={r.id}
            >
              <RotateCcw aria-hidden="true" />
              Re-run failed
            </Button>
          ) : null}
          {r.status !== "completed" ? (
            <Button
              size="xs"
              variant="outline"
              disabled={!writable}
              aria-disabled={busyFor("run.cancel", r.id) || undefined}
              onClick={() => propose("run.cancel", r)}
              aria-label={`Cancel run ${r.run_number} (${r.name ?? r.id})`}
              data-cancel={r.id}
            >
              <Square aria-hidden="true" />
              Cancel
            </Button>
          ) : null}
        </div>
      ),
    },
  ];

  return (
    <Load q={runs} rows={6}>
      {(list) => {
        const rows = list.items.filter((r) =>
          filter === "all"
            ? true
            : filter === "failed"
              ? r.conclusion === "failure" || r.conclusion === "timed_out"
              : r.status !== "completed",
        );
        const open = selected ? list.items.find((r) => r.id === selected) : undefined;
        return (
          <>
            <Truncated list={list} what="run" />
            {!writable ? (
              <Banner tone="info" title="Read only here">
                You have {repo.permission} access to {nwo}. Re-run and cancel need push access, so they are off.
              </Banner>
            ) : null}
            <Segmented
              label="Which runs"
              value={filter}
              options={[
                { value: "all", label: `Latest ${list.items.length}` },
                { value: "failed", label: "Failed" },
                { value: "active", label: "In progress" },
              ]}
              onChange={(v) => set("runs", v === "all" ? null : v)}
              className="mb-3"
            />
            <DataTable<Run>
              label={`Workflow runs in ${nwo}`}
              rows={rows}
              columns={columns}
              keys
              rowKey={(r) => String(r.id)}
              rowLabel={(r) => `run ${r.run_number} ${r.name ?? ""}`}
              onActivate={(r) => set("run", String(r.id))}
              open={(r) => r.html_url}
              copy={(r) => r.html_url}
              tone={(r) => (r.conclusion === "failure" || r.conclusion === "timed_out" ? "crit" : undefined)}
              initialSort={{ key: "t", desc: true }}
              empty="No runs match."
              minWidth={960}
            />
            <p className="mt-2 text-ink-2 text-xs">Select a run (Enter) to see its jobs and steps.</p>
            {open ? <RunJobs nwo={nwo} run={open} onClose={() => set("run", null)} /> : null}
            {plan.dialog}
          </>
        );
      }}
    </Load>
  );
}

function WorkflowsTab({ nwo }: { nwo: string }) {
  const workflows = useWorkflows(nwo);
  const columns: Column<Workflow>[] = [
    {
      key: "n",
      header: "Workflow",
      sort: (w) => w.name,
      render: (w) => (
        <External href={w.html_url} className="text-sm">
          {w.name}
        </External>
      ),
    },
    {
      key: "p",
      header: "File",
      sort: (w) => w.path,
      render: (w) => <Mono dim>{w.path.replace(".github/workflows/", "")}</Mono>,
    },
    {
      key: "s",
      header: "State",
      sort: (w) => w.state,
      render: (w) =>
        w.state === "active" ? (
          <Status tone="good">active</Status>
        ) : (
          <Status tone="warn">{w.state.replace(/_/g, " ")}</Status>
        ),
    },
  ];
  return (
    <Load q={workflows} rows={4}>
      {(list) => (
        <>
          <Truncated list={list} what="workflow" />
          <DataTable<Workflow>
            label={`Workflows in ${nwo}`}
            rows={list.items}
            columns={columns}
            keys
            rowKey={(w) => String(w.id)}
            open={(w) => w.html_url}
            copy={(w) => w.html_url}
            tone={(w) => (w.state !== "active" ? "muted" : undefined)}
            initialSort={{ key: "n" }}
            empty="No workflows."
            minWidth={560}
          />
        </>
      )}
    </Load>
  );
}

function Detail({ repo }: { repo: RepoDetail }) {
  const [sp, setSp] = useSearchParams();
  const tab = asTab(sp.get("tab"));
  const setTab = (v: string) => {
    const next = new URLSearchParams(sp);
    if (v && v !== "issues") next.set("tab", v);
    else next.delete("tab");
    next.delete("run");
    next.delete("runs");
    setSp(next, { replace: true });
  };
  const nwo = repo.full_name;
  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-2 text-sm">
        <PermissionBadge level={repo.permission} />
        <Badge variant="outline">{repo.visibility}</Badge>
        {repo.archived ? <Badge variant="warn">archived</Badge> : null}
        {repo.fork ? <Badge variant="outline">fork</Badge> : null}
        {repo.language ? <span className="text-ink-2">{repo.language}</span> : null}
        <span className="text-ink-2">
          {fmt(repo.stars)} stars · {fmt(repo.forks)} forks · default branch <Mono>{repo.default_branch}</Mono>
        </span>
        <External href={repo.html_url}>{nwo} on GitHub</External>
        {repo.homepage ? <External href={repo.homepage}>homepage</External> : null}
      </div>
      {repo.description ? <p className="mb-4 max-w-[900px] text-sm">{repo.description}</p> : null}
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList aria-label="Repository views">
          <TabsTrigger value="issues">Issues</TabsTrigger>
          <TabsTrigger value="pulls">Pull requests</TabsTrigger>
          <TabsTrigger value="runs">Runs</TabsTrigger>
          <TabsTrigger value="workflows">Workflows</TabsTrigger>
        </TabsList>
        <TabsContent value="issues">{tab === "issues" ? <IssuesTab nwo={nwo} /> : null}</TabsContent>
        <TabsContent value="pulls">{tab === "pulls" ? <PullsTab nwo={nwo} /> : null}</TabsContent>
        <TabsContent value="runs">{tab === "runs" ? <RunsTab repo={repo} /> : null}</TabsContent>
        <TabsContent value="workflows">{tab === "workflows" ? <WorkflowsTab nwo={nwo} /> : null}</TabsContent>
      </Tabs>
    </>
  );
}

export function Repo() {
  const { owner = "", repo = "" } = useParams();
  const nwo = `${owner}/${repo}`;
  const detail = useRepo(nwo);
  return (
    <>
      <PageHeader crumbs={[{ label: "Repositories", to: to.repos() }, { label: nwo }]} title={nwo} />
      <Load q={detail} rows={6}>
        {(d) => <Detail repo={d} />}
      </Load>
    </>
  );
}
