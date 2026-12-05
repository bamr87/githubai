// ConfirmPlan is the confirm before a write (constitution I2, FR26): it shows the server's preview (each target, the
// state it observed, the server's description, the plan id), sends `confirm: true` only when the person presses its
// apply button, shows a 409 field by field with a way to plan again, says why a plan cannot apply, and in VS Code
// says the editor will ask natively.

import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setTransport } from "../api/client";
import { makeQueryClient } from "../api/hooks";
import type { PlanView } from "../api/types";
import { setPlatform } from "../platform";
import { type Answer, fakeCore, planView, SESSION } from "../test/fakeCore";
import { applyLabel, ConfirmPlan, refusalTitle, runNumberOf, showValue, usePlanConfirm } from "./ConfirmPlan";
import { Button } from "./ui/button";

function wrap(children: ReactNode) {
  return (
    <QueryClientProvider client={makeQueryClient()}>
      <MemoryRouter>{children}</MemoryRouter>
    </QueryClientProvider>
  );
}

const APPLIED = {
  plan_id: "p_1234abcd",
  state: "applied",
  applied_at: "2026-12-02T10:01:00Z",
  applied_by: "octo",
  via: "key",
  results: [{ key: "acme/web/runs/42", ok: true, status: 201 }],
  counts: { ok: 1, failed: 0, skipped: 0 },
};

function core(apply: () => Answer = () => APPLIED, session = SESSION) {
  const c = fakeCore({
    "GET /api/v1/session": () => session,
    "POST /api/v1/plans/p_1234abcd/apply": apply,
    "POST /api/v1/plans": () => planView(),
  });
  setTransport(c);
  return c;
}

function show(plan: PlanView = planView(), more: Partial<React.ComponentProps<typeof ConfirmPlan>> = {}) {
  const onClose = vi.fn();
  const onReplan = vi.fn();
  const onApplied = vi.fn();
  render(wrap(<ConfirmPlan plan={plan} onClose={onClose} onReplan={onReplan} onApplied={onApplied} {...more} />));
  return { onClose, onReplan, onApplied, dialog: screen.getByRole("alertdialog") };
}

afterEach(() => {
  setTransport(null);
  setPlatform(null);
});

describe("the preview", () => {
  it("shows the targets, the state observed, the server's description and the plan id", () => {
    core();
    const { dialog } = show();
    expect(
      within(dialog).getByRole("heading", { name: "This writes to GitHub: Re-run failed jobs" }),
    ).toBeInTheDocument();
    expect(dialog).toHaveTextContent("Re-runs the failed jobs of 1 run. Jobs that passed are not run again.");
    expect(dialog).toHaveTextContent("acme/web/runs/42");
    expect(dialog).toHaveTextContent("CI on main");
    const observed = within(dialog).getByRole("table");
    expect(observed).toHaveTextContent("status");
    expect(observed).toHaveTextContent("completed");
    expect(observed).toHaveTextContent("failure");
    expect(observed).toHaveTextContent("Re-run the failed jobs of run 42 (CI)");
    expect(dialog).toHaveTextContent("p_1234abcd");
    expect(within(dialog).getByRole("button", { name: "Re-run failed jobs on 1 run" })).toBeEnabled();
  });

  it("names a run by its number, as its button did, with its id beside it", () => {
    core();
    const item = planView().items[0];
    if (!item) throw new Error("the fixture plan has an item");
    const { dialog } = show(planView({ items: [{ ...item, number: 411 }] }));
    const target = within(dialog).getByRole("table");
    expect(target).toHaveTextContent("acme/web run #411");
    expect(target).toHaveTextContent("id 42");
  });

  it("finds a run's number on the plan item, else in the runs already read, else not at all", () => {
    const item = planView().items[0];
    if (!item) throw new Error("the fixture plan has an item");
    const runs = { items: [{ id: 42, run_number: 12 }], truncated: false } as unknown as Parameters<
      typeof runNumberOf
    >[1];
    expect(runNumberOf({ ...item, number: 411 }, runs)).toBe(411);
    expect(runNumberOf(item, runs)).toBe(12);
    expect(runNumberOf(item, undefined)).toBeNull();
    expect(runNumberOf({ ...item, target: { ...item.target, kind: "issue" } }, runs)).toBeNull();
  });

  it("starts on Cancel, so Enter alone never applies", () => {
    core();
    const { dialog } = show();
    expect(within(dialog).getByRole("button", { name: "Cancel" })).toHaveFocus();
  });

  it("names what each action does, and shows a value as text", () => {
    expect(applyLabel(planView({ action: "run.cancel", counts: { do: 2, skip: 0 } }))).toBe("Cancel on 2 runs");
    expect([showValue(null), showValue(["a", "b"]), showValue([]), showValue(3), showValue(true)]).toEqual([
      "none",
      "a, b",
      "none",
      "3",
      "true",
    ]);
  });

  it("says why a plan cannot apply, and keeps its apply off", () => {
    core();
    const { dialog } = show(planView({ can_apply: { ok: false, why: "you have read access to acme/web" } }));
    expect(dialog).toHaveTextContent("you have read access to acme/web");
    expect(within(dialog).getByRole("button", { name: "Re-run failed jobs on 1 run" })).toBeDisabled();
  });

  it("says VS Code will ask, when the host confirms natively", async () => {
    core(undefined, { ...SESSION, mode: "vscode", capabilities: { ...SESSION.capabilities, native_confirm: true } });
    const { dialog } = show();
    await waitFor(() => expect(dialog).toHaveTextContent("VS Code asks you to confirm before anything is written."));
  });
});

describe("the confirm", () => {
  it("reads a dismissed VS Code modal as a cancellation and lets the person apply again", async () => {
    core(
      () => ({
        status: 400,
        body: {
          error: {
            code: "confirm_required",
            message: "Not applied: the plan was not confirmed in VS Code.",
            status: 400,
          },
        },
      }),
      { ...SESSION, mode: "vscode", capabilities: { ...SESSION.capabilities, native_confirm: true } },
    );
    const { dialog, onClose, onApplied } = show();
    await waitFor(() => expect(dialog).toHaveTextContent("VS Code asks you to confirm"));
    await userEvent.click(within(dialog).getByRole("button", { name: "Re-run failed jobs on 1 run" }));
    await waitFor(() => expect(dialog).toHaveTextContent("You did not confirm in VS Code, so nothing was written"));
    expect(dialog).not.toHaveTextContent("GitHub was not written");
    expect(within(dialog).getByRole("button", { name: "Re-run failed jobs on 1 run" })).toBeEnabled();
    expect(onClose).not.toHaveBeenCalled();
    expect(onApplied).not.toHaveBeenCalled();
  });

  it("sends confirm: true only when the person presses apply, then closes", async () => {
    const c = core();
    const { dialog, onApplied, onClose } = show();
    expect(c.calls.some((x) => x.path.endsWith("/apply"))).toBe(false);
    await userEvent.click(within(dialog).getByRole("button", { name: "Re-run failed jobs on 1 run" }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    const apply = c.calls.find((x) => x.path === "/api/v1/plans/p_1234abcd/apply");
    expect(apply).toMatchObject({ method: "POST", body: { confirm: true } });
    expect(onApplied).toHaveBeenCalledWith(expect.objectContaining({ state: "applied" }));
  });

  it("is never sent by Cancel", async () => {
    const c = core();
    const { dialog, onClose } = show();
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(onClose).toHaveBeenCalled();
    expect(c.calls.some((x) => x.path.endsWith("/apply"))).toBe(false);
  });

  it("shows a 409 field by field, writes nothing more, and offers a new plan", async () => {
    core(() => ({
      status: 409,
      body: {
        error: {
          code: "plan_moved",
          message: "The run changed since the plan was made",
          status: 409,
          moved: [{ key: "acme/web/runs/42", field: "status", planned: "completed", observed: "in_progress" }],
        },
      },
    }));
    const { dialog, onReplan, onClose } = show();
    await userEvent.click(within(dialog).getByRole("button", { name: "Re-run failed jobs on 1 run" }));
    await waitFor(() => expect(dialog).toHaveTextContent("Something moved since this plan was made"));
    const moved = within(dialog).getByRole("table", { name: "What moved" });
    expect(moved).toHaveTextContent("status");
    expect(moved).toHaveTextContent("completed");
    expect(moved).toHaveTextContent("in_progress");
    expect(within(dialog).queryByRole("button", { name: /Re-run failed jobs on/ })).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    await userEvent.click(within(dialog).getByRole("button", { name: "Make a new plan" }));
    expect(onReplan).toHaveBeenCalled();
  });

  it.each([
    [403, "plan_not_yours", "This plan was made by someone else"],
    [403, "no_permission", "You cannot write to this repository"],
    [410, "plan_expired", "This plan expired"],
    [409, "write_slot_busy", "Another write is running in this workspace"],
  ])("says what a %i %s means", async (status, code, title) => {
    core(() => ({ status, body: { error: { code, message: `refused: ${code}`, status } } }));
    const { dialog } = show();
    await userEvent.click(within(dialog).getByRole("button", { name: "Re-run failed jobs on 1 run" }));
    await waitFor(() => expect(dialog).toHaveTextContent(title));
    expect(dialog).toHaveTextContent(`refused: ${code}`);
  });

  it("says a run GitHub refused on its own was that run's, and that the rest were tried", async () => {
    core(() => ({
      ...APPLIED,
      state: "partial",
      results: [
        { key: "acme/web/runs/42", ok: false, status: 403, error: "github_refused" },
        { key: "acme/web/runs/41", ok: true, status: 201 },
      ],
      counts: { ok: 1, failed: 1, skipped: 0 },
    }));
    const { dialog } = show();
    await userEvent.click(within(dialog).getByRole("button", { name: "Re-run failed jobs on 1 run" }));
    await waitFor(() => expect(dialog).toHaveTextContent("1 of 2 did not go through"));
    expect(dialog).toHaveTextContent(
      /acme\/web\/runs\/42: GitHub refused this one .*the rest were tried \(GitHub 403\)/,
    );
    expect(dialog).not.toHaveTextContent("You cannot write to this repository");
  });

  it("names every refusal it can get", () => {
    expect(refusalTitle({ code: "sso_required", sso: { url: null, organization: "acme" } } as never)).toBe(
      "Authorize this token for acme",
    );
    expect(refusalTitle({ code: "lane_refused" } as never)).toBe("githubai does not dispatch this workflow");
    expect(refusalTitle({ code: "internal" } as never)).toBe("GitHub was not written");
  });
});

function Proposer() {
  const flow = usePlanConfirm();
  return (
    <>
      <Button
        onClick={() =>
          void flow.propose({ action: "run.rerun_failed", targets: [{ repo: "acme/web", kind: "run", id: 42 }] })
        }
      >
        plan it
      </Button>
      {flow.dialog}
    </>
  );
}

describe("usePlanConfirm", () => {
  it("asks the core for a plan in the target's workspace and opens it for the confirm", async () => {
    const c = core();
    render(wrap(<Proposer />));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "plan it" }));
    expect(await screen.findByRole("alertdialog")).toHaveTextContent("p_1234abcd");
    expect(c.calls.find((x) => x.method === "POST" && x.path === "/api/v1/plans")?.body).toEqual({
      action: "run.rerun_failed",
      targets: [{ repo: "acme/web", kind: "run", id: 42 }],
      workspace: "acme",
    });
  });
});
