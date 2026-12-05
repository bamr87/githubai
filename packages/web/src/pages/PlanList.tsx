// The plans of a workspace: what waits for a person's confirm (made here, or proposed by an agent through MCP), and
// what was applied, refused or let expire. A pending plan opens in the confirm dialog, which reads it again first.
// Used by the PR queue's Plans view and the Audit page.

import { usePlans } from "../api/hooks";
import type { Plan } from "../api/types";
import { usePlanConfirm } from "../components/ConfirmPlan";
import { type Column, DataTable } from "../components/DataTable";
import { Load, Mono, Truncated } from "../components/page";
import { Status, type Tone } from "../components/Status";
import { Button } from "../components/ui/button";
import { viaText, when } from "../lib/format";

const STATE_TONE: Record<Plan["state"], Tone> = {
  pending: "info",
  applying: "info",
  applied: "good",
  partial: "warn",
  failed: "crit",
  stale: "warn",
  expired: "warn",
};

export function PlanList({ workspace, pendingOnly = false }: { workspace: string | null; pendingOnly?: boolean }) {
  const plans = usePlans(workspace);
  const confirm = usePlanConfirm();
  return (
    <Load q={plans}>
      {(list) => {
        const rows = pendingOnly ? list.items.filter((p) => p.state === "pending") : list.items;
        const columns: Column<Plan>[] = [
          {
            key: "state",
            header: "State",
            sort: (p) => p.state,
            render: (p) => <Status tone={STATE_TONE[p.state]}>{p.state}</Status>,
          },
          {
            key: "title",
            header: "Plan",
            sort: (p) => p.title,
            render: (p) => <span className="text-sm">{p.title}</span>,
          },
          {
            key: "targets",
            header: "Targets",
            num: true,
            sort: (p) => p.counts.do,
            render: (p) => `${p.counts.do}${p.counts.skip ? ` (+${p.counts.skip} skipped)` : ""}`,
          },
          {
            key: "by",
            header: "Made by",
            sort: (p) => p.created_by,
            render: (p) => (
              <span className="text-sm">
                {p.created_by}
                {p.proposed_by ? <span className="text-ink-2 text-xs"> · proposed by {p.proposed_by}</span> : null}
              </span>
            ),
          },
          { key: "via", header: "Via", sort: (p) => p.via, render: (p) => viaText(p.via) },
          {
            key: "made",
            header: "Made",
            sort: (p) => p.created_at,
            render: (p) => <span className="text-ink-2 text-xs">{when(p.created_at)}</span>,
          },
          { key: "id", header: "Plan id", render: (p) => <Mono dim>{p.plan_id}</Mono> },
          {
            key: "open",
            header: "",
            title: "Review",
            render: (p) =>
              p.state === "pending" ? (
                <Button
                  size="xs"
                  variant="outline"
                  aria-disabled={confirm.busy === `review:${p.plan_id}` || undefined}
                  onClick={() => {
                    if (confirm.busy !== `review:${p.plan_id}`) void confirm.review(p.plan_id);
                  }}
                >
                  Review
                </Button>
              ) : null,
          },
        ];
        return (
          <>
            <Truncated list={list} what="plan" />
            <DataTable<Plan>
              label="Plans"
              rows={rows}
              columns={columns}
              rowKey={(p) => p.plan_id}
              initialSort={{ key: "made", desc: true }}
              tone={(p) =>
                p.state === "failed" ? "crit" : p.state === "expired" || p.state === "stale" ? "muted" : undefined
              }
              empty={pendingOnly ? "Nothing waits for a confirm." : "No plans in this workspace yet."}
              minWidth={760}
              dense
            />
            {confirm.dialog}
          </>
        );
      }}
    </Load>
  );
}
