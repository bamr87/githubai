// Repositories: every repository in the workspace the signed-in person can see, with their permission on each read
// live from GitHub (FR4), filtered and sorted in the page. A row opens the repository. Ported from the hub's
// pages/GithubPage.tsx Repos list, de-fleeted: the permission badge replaces the fleet's "managed" mark.

import { Search } from "lucide-react";
import { useId, useState } from "react";
import { useRepos } from "../api/hooks";
import type { PermissionLevel, Repo } from "../api/types";
import { to } from "../app/links";
import { useWorkspace } from "../app/workspace";
import { type Column, DataTable } from "../components/DataTable";
import { Banner, Load, PageHeader, Truncated } from "../components/page";
import { Badge } from "../components/ui/badge";
import { Input } from "../components/ui/input";
import { NativeSelect } from "../components/ui/native-select";
import { fmt, includesText, when } from "../lib/format";

export const PERMISSION_RANK: Record<PermissionLevel, number> = {
  admin: 0,
  maintain: 1,
  push: 2,
  triage: 3,
  read: 4,
  none: 5,
};

/** A permission as a badge: who can write is stated, not implied by colour. */
export function PermissionBadge({ level }: { level: PermissionLevel }) {
  const variant = level === "admin" ? "highlight" : level === "maintain" || level === "push" ? "good" : "outline";
  return (
    <Badge
      variant={variant}
      title={level === "push" || level === "maintain" || level === "admin" ? "You can write here" : "Read only for you"}
    >
      {level}
    </Badge>
  );
}

/** Whether a permission may re-run or cancel a run (GitHub's rule: write access). */
export const canWrite = (level: PermissionLevel | undefined): boolean =>
  level === "admin" || level === "maintain" || level === "push";

export function Repos() {
  const { workspace } = useWorkspace();
  const repos = useRepos(workspace);
  const [q, setQ] = useState("");
  const [archived, setArchived] = useState(false);
  const [level, setLevel] = useState("");
  const archivedId = useId();

  const columns: Column<Repo>[] = [
    {
      key: "name",
      header: "Repository",
      sort: (r) => r.full_name,
      render: (r) => (
        <div className="flex min-w-0 flex-col gap-0.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="font-mono font-semibold text-[13px]">{r.full_name}</span>
            {r.private ? <Badge variant="outline">private</Badge> : null}
            {r.fork ? <Badge variant="outline">fork</Badge> : null}
            {r.archived ? <Badge variant="outline">archived</Badge> : null}
          </div>
          {r.description ? <span className="line-clamp-1 text-ink-2 text-xs">{r.description}</span> : null}
        </div>
      ),
    },
    {
      key: "perm",
      header: "You",
      sort: (r) => PERMISSION_RANK[r.permission],
      render: (r) => <PermissionBadge level={r.permission} />,
      width: 90,
    },
    {
      key: "lang",
      header: "Language",
      sort: (r) => r.language ?? "",
      render: (r) => <span className="text-sm">{r.language ?? ""}</span>,
    },
    {
      key: "issues",
      header: "Open issues + PRs",
      num: true,
      sort: (r) => r.open_issues,
      render: (r) => fmt(r.open_issues),
    },
    { key: "stars", header: "Stars", num: true, sort: (r) => r.stars, render: (r) => fmt(r.stars) },
    {
      key: "pushed",
      header: "Pushed",
      sort: (r) => r.pushed_at ?? "",
      render: (r) => <span className="text-ink-2 text-xs">{when(r.pushed_at)}</span>,
    },
  ];

  return (
    <>
      <PageHeader
        title="Repositories"
        description={`Every repository in ${workspace ?? "the workspace"} that you can see, newest push first, with your permission on each as GitHub states it. Open one for its issues, pull requests, runs and workflows.`}
      />
      {!workspace ? (
        <Banner tone="info" title="No workspace yet">
          Connect to GitHub on Home, then choose a workspace in the header.
        </Banner>
      ) : (
        <Load q={repos} rows={8}>
          {(list) => {
            const rows = list.items.filter(
              (r) =>
                (archived || !r.archived) &&
                (!level || r.permission === level) &&
                includesText([r.full_name, r.description, r.language], q),
            );
            return (
              <>
                <Truncated list={list} what="repository" />
                <div className="mb-3 flex flex-wrap items-center gap-3">
                  <div className="relative w-full max-w-72">
                    <Search
                      className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-ink-2"
                      aria-hidden="true"
                    />
                    <Input
                      data-page-search
                      aria-label="Filter repositories"
                      placeholder="Filter repositories…  ( / )"
                      value={q}
                      onChange={(e) => setQ(e.currentTarget.value)}
                      className="h-8 pl-8"
                    />
                  </div>
                  <NativeSelect
                    aria-label="Your permission"
                    value={level}
                    onChange={(e) => setLevel(e.currentTarget.value)}
                  >
                    <option value="">Any permission</option>
                    {(["admin", "maintain", "push", "triage", "read"] as const).map((p) => (
                      <option key={p} value={p}>
                        {p}
                      </option>
                    ))}
                  </NativeSelect>
                  <label htmlFor={archivedId} className="inline-flex items-center gap-2 text-sm">
                    <input
                      id={archivedId}
                      type="checkbox"
                      checked={archived}
                      onChange={(e) => setArchived(e.currentTarget.checked)}
                      className="size-4 accent-[var(--accent)]"
                    />
                    Include archived
                  </label>
                  <span className="text-ink-2 text-sm" data-shown-count>
                    {rows.length} of {list.items.length}
                  </span>
                </div>
                <DataTable<Repo>
                  label={`Repositories in ${workspace}`}
                  rows={rows}
                  columns={columns}
                  keys
                  rowKey={(r) => r.full_name}
                  rowLabel={(r) => r.full_name}
                  href={(r) => to.repo(r.full_name)}
                  open={(r) => r.html_url}
                  copy={(r) => r.html_url}
                  tone={(r) => (r.archived ? "muted" : undefined)}
                  initialSort={{ key: "pushed", desc: true }}
                  empty="No repository matches."
                  minWidth={820}
                />
              </>
            );
          }}
        </Load>
      )}
    </>
  );
}
