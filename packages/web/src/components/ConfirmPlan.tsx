// The one place the page asks a person before GitHub is written (constitution I2, FR26). A write is a plan: the
// server reads the targets live and answers with a preview (each target, the state it observed, its own description
// of the effect, the plan id); this dialog shows that preview and, only when the person confirms here, sends the
// apply with `confirm: true`. The server reads GitHub again and refuses with 409 naming what moved, 403 for another
// login or a missing push permission, 410 for an expired plan; each refusal is shown here, the 409 field by field.
//
// In VS Code the host confirms natively: the webview's `confirm` is stripped and the extension asks with a modal
// before it sets its own (packages/vscode/src/bridge.ts), so this dialog previews and says so.
//
// src/confirm-source.test.ts holds the rule that no other file sends a confirm or opens a confirm dialog.
// Ported from the hub's github/useGhAction.tsx and the confirm modal of jobs/JobRunner.tsx.

import { useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useCallback, useState } from "react";
import { toast } from "sonner";
import { ApiError, api } from "../api/client";
import { qk, useAfterApply, useSession } from "../api/hooks";
import type {
  ObservedValue,
  PlanAction,
  PlanApplyResult,
  PlanCreateRequest,
  PlanItemView,
  PlanTarget,
  PlanView,
  RunList,
} from "../api/types";
import { useWorkspace } from "../app/workspace";
import { when } from "../lib/format";
import { platform } from "../platform";
import { Banner, External, Mono } from "./page";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "./ui/alert-dialog";
import { Button } from "./ui/button";

/** What the apply button says for each action, and how a target is called. */
const VERB: Record<PlanAction, string> = { "run.rerun_failed": "Re-run failed jobs", "run.cancel": "Cancel" };
const NOUN: Record<PlanTarget["kind"], [string, string]> = {
  run: ["run", "runs"],
  issue: ["issue", "issues"],
  pull: ["pull request", "pull requests"],
  workflow: ["workflow", "workflows"],
};
/** Actions that stop something already running. */
const DESTRUCTIVE: ReadonlySet<PlanAction> = new Set(["run.cancel"]);

export function applyLabel(plan: Pick<PlanView, "action" | "items" | "counts">): string {
  const n = plan.counts.do;
  const kind = plan.items[0]?.target.kind ?? "run";
  const [one, many] = NOUN[kind];
  return `${VERB[plan.action]} on ${n} ${n === 1 ? one : many}`;
}

export function showValue(v: ObservedValue): string {
  if (v === null) return "none";
  if (Array.isArray(v)) return v.length ? v.join(", ") : "none";
  return String(v);
}

function Observed({ observed }: { observed: Record<string, ObservedValue> }) {
  const entries = Object.entries(observed);
  if (!entries.length) return <span className="text-ink-2">—</span>;
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-2 gap-y-0.5">
      {entries.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="text-ink-2">{k}</dt>
          <dd>
            <Mono>{showValue(v)}</Mono>
          </dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * A run's number (the #411 the Runs tab and its buttons show), so the preview names the run the way the button did,
 * beside its id (90008, what the plan key and GitHub's API use), as the engine's description does. From the plan
 * item when the core carried it, else from the runs list already on the page; null when neither knows it.
 */
export function runNumberOf(item: PlanItemView, runs: RunList | undefined): number | null {
  if (item.target.kind !== "run") return null;
  if (item.number) return item.number;
  return runs?.items.find((r) => r.id === item.target.id)?.run_number ?? null;
}

function Target({ item }: { item: PlanItemView }) {
  const qc = useQueryClient();
  const n = runNumberOf(item, qc.getQueryData<RunList>(qk.runs(item.target.repo)));
  return (
    <>
      <External href={item.display?.url}>
        {n === null ? (
          <Mono>{item.key}</Mono>
        ) : (
          <span data-run-number={n}>
            <Mono>{item.target.repo}</Mono> run #{n}
          </span>
        )}
      </External>
      {n === null ? null : (
        <div className="text-ink-2 text-xs">
          <Mono dim>{`id ${item.target.id}`}</Mono>
        </div>
      )}
      {item.display?.title ? <div className="text-ink-2 text-xs">{item.display.title}</div> : null}
    </>
  );
}

function Items({ items }: { items: PlanItemView[] }) {
  return (
    <div className="max-h-[40dvh] overflow-auto rounded-md border border-grid">
      {/* A floor on the width: at a phone's width the box scrolls sideways instead of folding the observed values
          one character to a line. */}
      <table className="w-full min-w-[34rem] border-collapse text-sm" data-plan-items>
        <thead>
          <tr className="border-grid border-b text-left text-ink-2 text-xs uppercase">
            <th className="px-2 py-1.5 font-semibold">Target</th>
            <th className="px-2 py-1.5 font-semibold">Observed now</th>
            <th className="px-2 py-1.5 font-semibold">Does</th>
          </tr>
        </thead>
        <tbody>
          {[...items]
            .sort((a, b) => Number(b.do) - Number(a.do))
            .map((i) => (
              <tr key={i.key} data-do={i.do || undefined} className="border-grid border-b align-top last:border-0">
                <td className="px-2 py-1.5">
                  <Target item={i} />
                </td>
                <td className="px-2 py-1.5">
                  <Observed observed={i.observed} />
                </td>
                <td className="px-2 py-1.5">
                  {i.do ? (
                    <span>{i.description}</span>
                  ) : (
                    <span className="text-ink-2">skip: {i.skip ?? "nothing to do"}</span>
                  )}
                </td>
              </tr>
            ))}
        </tbody>
      </table>
    </div>
  );
}

function MovedTable({ error }: { error: ApiError }) {
  return (
    <div data-moved>
      <Banner tone="warn" title="Something moved since this plan was made">
        GitHub no longer matches the preview, so nothing was written. Make a new plan to see what it would do now.
      </Banner>
      <div className="overflow-auto rounded-md border border-grid">
        <table className="w-full min-w-[30rem] border-collapse text-sm">
          <caption className="sr-only">What moved</caption>
          <thead>
            <tr className="border-grid border-b text-left text-ink-2 text-xs uppercase">
              <th className="px-2 py-1.5 font-semibold">Target</th>
              <th className="px-2 py-1.5 font-semibold">Field</th>
              <th className="px-2 py-1.5 font-semibold">When planned</th>
              <th className="px-2 py-1.5 font-semibold">Now</th>
            </tr>
          </thead>
          <tbody>
            {error.moved.map((m) => (
              <tr key={`${m.key}:${m.field}`} className="border-grid border-b last:border-0">
                <td className="px-2 py-1.5">
                  <Mono>{m.key}</Mono>
                </td>
                <td className="px-2 py-1.5">{m.field}</td>
                <td className="px-2 py-1.5">
                  <Mono>{showValue(m.planned)}</Mono>
                </td>
                <td className="px-2 py-1.5">
                  <Mono>{showValue(m.observed)}</Mono>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** What a refusal means to the person, by the core's code. */
export function refusalTitle(e: ApiError): string {
  switch (e.code) {
    case "plan_moved":
      return "Something moved since this plan was made";
    case "plan_expired":
      return "This plan expired";
    case "plan_not_yours":
      return "This plan was made by someone else";
    case "no_permission":
      return "You cannot write to this repository";
    case "plan_not_pending":
      return "This plan was already applied or refused";
    case "write_slot_busy":
      return "Another write is running in this workspace";
    case "cap_exceeded":
    case "rate_limited":
      return "Over the limit for now";
    case "lane_refused":
      return "githubai does not dispatch this workflow";
    case "sso_required":
      return e.sso?.organization
        ? `Authorize this token for ${e.sso.organization}`
        : "Authorize this token for the organization's single sign-on";
    default:
      return "GitHub was not written";
  }
}

/** What one operation's error code means to the person, where the code alone does not say it. */
const ITEM_ERRORS: Record<string, string> = {
  github_refused:
    "GitHub refused this one (a run more than 30 days old, or with nothing to re-run); the rest were tried",
  rate_limited: "GitHub's rate limit was spent, so this one was not tried",
  sso_required: "the token is not authorized for the organization's single sign-on",
};

function Results({ result }: { result: PlanApplyResult }) {
  const failed = result.results.filter((r) => !r.ok);
  if (!failed.length) return null;
  return (
    <Banner tone="crit" title={`${failed.length} of ${result.results.length} did not go through`}>
      <ul className="list-disc pl-5">
        {failed.map((r) => (
          <li key={r.key}>
            <Mono>{r.key}</Mono>: {(r.error && ITEM_ERRORS[r.error]) ?? r.error ?? "failed"}
            {r.status ? ` (GitHub ${r.status})` : ""}
          </li>
        ))}
      </ul>
    </Banner>
  );
}

export interface ConfirmPlanProps {
  plan: PlanView | null;
  onClose: () => void;
  /** Make the same plan again from live GitHub (offered after a 409 or an expiry). */
  onReplan?: () => void;
  onApplied?: (result: PlanApplyResult) => void;
  /** Free text the apply must resend; the plan holds only its digest. */
  texts?: Record<string, string>;
}

export function ConfirmPlan({ plan, onClose, onReplan, onApplied, texts }: ConfirmPlanProps) {
  const session = useSession();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [result, setResult] = useState<PlanApplyResult | null>(null);
  // The host's native confirm was dismissed: nothing was written, and the person may still apply from here.
  const [declined, setDeclined] = useState(false);
  const native = platform().confirm === "host" || Boolean(session.data?.capabilities.native_confirm);

  const close = () => {
    setError(null);
    setResult(null);
    setDeclined(false);
    onClose();
  };

  if (!plan) return null;
  const repos = [...new Set(plan.items.map((i) => i.target.repo))];
  const blocked = !plan.can_apply.ok || plan.counts.do === 0;

  const apply = async () => {
    setBusy(true);
    setError(null);
    setDeclined(false);
    try {
      // The person's yes, given in this dialog (or, in VS Code, in the host's modal that follows).
      const r = await api.applyPlan(plan.plan_id, { confirm: true, ...(texts ? { texts } : {}) });
      setResult(r);
      onApplied?.(r);
      if (r.counts.failed === 0) {
        toast.success(`${plan.title}: done`, {
          description: `${r.counts.ok} applied${r.counts.skipped ? `, ${r.counts.skipped} skipped` : ""}. Recorded in the audit log.`,
        });
        close();
      }
    } catch (e) {
      // In VS Code a dismissed modal answers confirm_required: a cancellation, not a failure.
      if (native && e instanceof ApiError && e.code === "confirm_required") setDeclined(true);
      else setError(e instanceof ApiError ? e : new ApiError(0, (e as Error).message));
    } finally {
      setBusy(false);
    }
  };

  const replannable =
    error && (error.code === "plan_moved" || error.code === "plan_expired" || error.code === "plan_not_pending");

  return (
    <AlertDialog open onOpenChange={(open) => (open ? undefined : close())}>
      <AlertDialogContent data-confirm-plan={plan.plan_id}>
        <AlertDialogHeader>
          <AlertDialogTitle>This writes to GitHub: {plan.title}</AlertDialogTitle>
          <AlertDialogDescription>{plan.description}</AlertDialogDescription>
        </AlertDialogHeader>
        <p className="text-sm">
          {plan.counts.do} to do{plan.counts.skip ? `, ${plan.counts.skip} skipped` : ""}, on{" "}
          {repos.map((r, i) => (
            <span key={r}>
              {i ? ", " : ""}
              <Mono>{r}</Mono>
            </span>
          ))}
          , as <b>{plan.created_by}</b>.
        </p>
        <Items items={plan.items} />
        <p className="text-ink-2 text-xs">
          Plan <Mono>{plan.plan_id}</Mono> in {plan.workspace}, expires {when(plan.expires_at)}. Applying reads GitHub
          again first and refuses the plan if anything moved since this preview; each operation is recorded in the audit
          log. Nothing here merges, closes or deletes.
        </p>
        {plan.warnings.map((w) => (
          <Banner key={w} tone="warn">
            {w}
          </Banner>
        ))}
        {!plan.can_apply.ok ? (
          <Banner tone="warn" title="This plan cannot be applied as it stands">
            {plan.can_apply.why}
          </Banner>
        ) : null}
        {native && !error && !declined ? (
          <Banner tone="info">VS Code asks you to confirm before anything is written.</Banner>
        ) : null}
        {declined ? (
          <Banner tone="info" title="Not applied">
            You did not confirm in VS Code, so nothing was written to GitHub. Apply again to be asked again.
          </Banner>
        ) : null}
        {error?.code === "plan_moved" && error.moved.length ? (
          <MovedTable error={error} />
        ) : error ? (
          <Banner tone="crit" title={refusalTitle(error)}>
            {error.message}
            {error.retryAfterS ? ` Try again in ${error.retryAfterS} s.` : ""}
          </Banner>
        ) : null}
        {result ? <Results result={result} /> : null}
        <AlertDialogFooter>
          <AlertDialogCancel>{error || result ? "Close" : "Cancel"}</AlertDialogCancel>
          {replannable && onReplan ? (
            <Button variant="outline" onClick={onReplan} data-replan>
              Make a new plan
            </Button>
          ) : null}
          {!error && !result ? (
            <Button
              variant={DESTRUCTIVE.has(plan.action) ? "destructive" : "default"}
              disabled={blocked || busy}
              onClick={() => void apply()}
              data-apply
            >
              {busy ? "Applying…" : applyLabel(plan)}
            </Button>
          ) : null}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/**
 * How a page writes: `propose` makes a plan (the server's preview, which writes nothing) and opens it here for the
 * person to confirm. The page renders `dialog`. `busy` names the target being planned, for its button.
 */
export function usePlanConfirm(): {
  propose: (req: Omit<PlanCreateRequest, "workspace"> & { workspace?: string }) => Promise<void>;
  /** Open a plan that already exists (a pending one, or one an agent proposed) for the person to confirm. */
  review: (planId: string) => Promise<void>;
  busy: string | null;
  dialog: ReactNode;
} {
  const { workspace } = useWorkspace();
  const afterApply = useAfterApply();
  const [plan, setPlan] = useState<PlanView | null>(null);
  const [last, setLast] = useState<PlanCreateRequest | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const make = useCallback(async (req: PlanCreateRequest) => {
    const first = req.targets[0];
    setBusy(first ? `${req.action}:${first.repo}:${first.id}` : req.action);
    try {
      setPlan(await api.createPlan(req));
      setLast(req);
    } catch (e) {
      toast.error("Could not make the plan", { description: (e as Error).message });
    } finally {
      setBusy(null);
    }
  }, []);

  const propose = useCallback(
    async (req: Omit<PlanCreateRequest, "workspace"> & { workspace?: string }) => {
      // A plan belongs to its targets' owner (the core refuses a target outside the plan's workspace), so a repository
      // opened from another workspace's page, or deep-linked, still plans where it lives.
      const owners = new Set(req.targets.map((t) => t.repo.split("/")[0] ?? ""));
      const owner = owners.size === 1 ? [...owners][0] : undefined;
      const ws = req.workspace ?? owner ?? workspace ?? "";
      await make({ ...req, workspace: ws });
    },
    [make, workspace],
  );

  const review = useCallback(async (planId: string) => {
    setBusy(`review:${planId}`);
    try {
      const view = await api.plan(planId);
      setPlan(view);
      setLast({ action: view.action, workspace: view.workspace, targets: view.items.map((i) => i.target) });
    } catch (e) {
      toast.error("Could not open the plan", { description: (e as Error).message });
    } finally {
      setBusy(null);
    }
  }, []);

  const dialog = (
    <ConfirmPlan
      key={plan?.plan_id ?? "none"}
      plan={plan}
      onClose={() => setPlan(null)}
      onReplan={
        last
          ? () => {
              setPlan(null);
              void make(last);
            }
          : undefined
      }
      onApplied={(r) => {
        const repos = [...new Set((plan?.items ?? []).map((i) => i.target.repo))];
        void afterApply(repos, plan?.workspace ?? workspace);
        if (r.counts.failed) toast.warning(`${plan?.title ?? "The plan"}: ${r.counts.failed} did not go through`);
      }}
    />
  );

  return { propose, review, busy, dialog };
}
