// The whole app over a core in memory: the shell names the page and the account, keys v1 move between sections,
// ⌘K opens the palette that goes anywhere, each page reads its document for the workspace, a person without push
// sees the run controls off, and a re-run is a plan that opens the confirm (constitution I2).
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setTransport } from "../api/client";
import { makeQueryClient } from "../api/hooks";
import type { PrQueue, Repo, Run } from "../api/types";
import { browserPlatform, setPlatform } from "../platform";
import { type Answer, type Call, fakeCore, planView, SESSION } from "../test/fakeCore";
import { AUDIT, PRQ, RUNS, repo, repoDetail, WORKSPACES } from "../test/fixtures";
import { App } from "./App";
import { feedback, keySheet, palette } from "./overlays";

function boot(
  path = "/",
  permission: "push" | "read" = "push",
  more: { repos?: Repo[]; prs?: () => PrQueue } = {},
  routes: Record<string, (call: Call) => Answer> = {},
) {
  const core = fakeCore({
    "GET /api/v1/session": () => SESSION,
    "GET /api/v1/workspaces": () => WORKSPACES,
    "GET /api/v1/repos": () => ({
      items: more.repos ?? [repo("web", { permission }), repo("api")],
      truncated: false,
    }),
    "GET /api/v1/repos/acme/web": () => repoDetail("web", { permission }),
    "GET /api/v1/repos/acme/web/issues": () => ({ items: [], truncated: false }),
    "GET /api/v1/repos/acme/web/runs": () => RUNS,
    "GET /api/v1/prs": more.prs ?? (() => PRQ),
    "GET /api/v1/plans": () => ({ items: [], truncated: false }),
    "GET /api/v1/audit": () => AUDIT,
    "POST /api/v1/plans": () => planView(),
    ...routes,
  });
  setTransport(core);
  render(
    <App
      client={makeQueryClient()}
      router={(children) => <MemoryRouter initialEntries={[path]}>{children}</MemoryRouter>}
    />,
  );
  return core;
}

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(() => {
  setTransport(null);
  setPlatform(null);
  palette.set(false);
  keySheet.set(false);
  feedback.set(false);
});

const heading = (name: string) => screen.findByRole("heading", { level: 1, name });

describe("the shell", () => {
  it("names the page and the account, and lists the sections", async () => {
    boot();
    await heading("Home");
    expect(await screen.findByText(/Acting on GitHub as/)).toBeInTheDocument();
    const nav = screen.getByRole("navigation", { name: "githubai" });
    for (const label of ["Home", "Repositories", "PR queue", "Audit"]) {
      expect(within(nav).getByRole("link", { name: new RegExp(label) })).toBeInTheDocument();
    }
    expect(within(nav).getByRole("link", { name: /Home/ })).toHaveAttribute("aria-current", "page");
  });

  it("moves between sections with the number keys and between pages with ] and [", async () => {
    boot();
    await heading("Home");
    fireEvent.keyDown(document.body, { key: "2" });
    await heading("Repositories");
    fireEvent.keyDown(document.body, { key: "]" });
    await heading("PR queue");
    fireEvent.keyDown(document.body, { key: "3" });
    await heading("Audit");
    fireEvent.keyDown(document.body, { key: "[" });
    await heading("PR queue");
  });

  it("opens the palette with ⌘K and goes where it is told", async () => {
    boot();
    await heading("Home");
    fireEvent.keyDown(document.body, { key: "k", metaKey: true });
    const dialog = await screen.findByRole("dialog", { name: "Command palette" });
    await userEvent.type(within(dialog).getByRole("combobox"), "audit");
    await userEvent.keyboard("{Enter}");
    await heading("Audit");
    expect(screen.queryByRole("dialog", { name: "Command palette" })).toBeNull();
  });

  it("shows the key sheet with ?", async () => {
    boot();
    await heading("Home");
    act(() => {
      fireEvent.keyDown(document.body, { key: "?" });
    });
    const sheet = await screen.findByRole("dialog", { name: "Keys" });
    expect(sheet).toHaveTextContent("Down");
    expect(sheet).toHaveTextContent("⌘K");
    expect(sheet).not.toHaveTextContent("Run loop locally");
  });

  it("switches the workspace from the header", async () => {
    const core = boot("/repos");
    await heading("Repositories");
    const select = await screen.findByRole("combobox", { name: "Workspace" });
    await waitFor(() => expect(select).toHaveValue("octo"));
    await userEvent.selectOptions(select, "acme");
    await waitFor(() => expect(core.calls.some((c) => c.path === "/api/v1/repos?workspace=acme")).toBe(true));
  });
});

describe("the pages", () => {
  it("list a workspace's repositories with your permission, each a link to its page", async () => {
    boot("/repos?workspace=acme");
    await heading("Repositories");
    expect(await screen.findByRole("link", { name: "Open acme/web" })).toHaveAttribute("href", "/repos/acme/web");
    expect(screen.getAllByText("push").length).toBeGreaterThan(0);
  });

  it("show the PR queue by decision, who moves next, and a row's readiness", async () => {
    boot("/prs?workspace=acme");
    await heading("PR queue");
    const group = await screen.findByRole("region", { name: "Ready for the maintainer's merge" });
    expect(group).toHaveTextContent("You");
    await userEvent.click(within(group).getByRole("button", { name: /Open acme\/web#12/ }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("held for the maintainer");
    expect(dialog).toHaveTextContent("it changes .github/workflows/ci.yml");
  });

  it("plan a re-run from a repository's runs and open it for the confirm", async () => {
    const core = boot("/repos/acme/web?tab=runs&workspace=acme");
    await heading("acme/web");
    const rerun = await screen.findByRole("button", { name: /Re-run failed: run 12/ });
    expect(screen.getByRole("button", { name: /Cancel run 5/ })).toBeEnabled();
    await userEvent.click(rerun);
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("p_1234abcd");
    // The preview names the run as its button did: by its number, its id beside it.
    expect(dialog).toHaveTextContent("acme/web run #12");
    expect(dialog).toHaveTextContent("id 42");
    expect(core.calls.find((c) => c.method === "POST")?.body).toMatchObject({
      action: "run.rerun_failed",
      workspace: "acme",
      targets: [{ repo: "acme/web", kind: "run", id: 42 }],
    });
  });

  it("plan a run in its repository owner's workspace when another workspace is selected", async () => {
    const core = boot("/repos/acme/web?tab=runs&workspace=octo");
    await heading("acme/web");
    await userEvent.click(await screen.findByRole("button", { name: /Re-run failed: run 12/ }));
    await screen.findByRole("alertdialog");
    expect(core.calls.find((c) => c.method === "POST")?.body).toMatchObject({ workspace: "acme" });
  });

  it("offer Re-run failed only where GitHub re-runs: never a startup failure, nor past 30 days by GitHub's clock", async () => {
    const at = (id: number, run_number: number, conclusion: string, created_at: string) => ({
      ...(RUNS.items[0] as Run),
      id,
      run_number,
      conclusion,
      created_at,
    });
    const items = [
      at(42, 12, "failure", "2026-12-01T09:00:00Z"),
      at(44, 6, "startup_failure", "2026-12-01T09:00:00Z"),
      at(45, 7, "timed_out", "2026-10-01T09:00:00Z"),
    ];
    const list = { items, truncated: false, as_of: "2026-12-02T10:00:00Z" };
    boot("/repos/acme/web?tab=runs&workspace=acme", "push", {}, { "GET /api/v1/repos/acme/web/runs": () => list });
    await heading("acme/web");
    expect(await screen.findByRole("button", { name: /Re-run failed: run 12/ })).toBeEnabled();
    expect(screen.queryByRole("button", { name: /Re-run failed: run 6/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Re-run failed: run 7/ })).toBeNull();
  });

  it("leave the age to GitHub when its answer carried no clock", async () => {
    const old = {
      ...(RUNS.items[0] as Run),
      id: 45,
      run_number: 7,
      conclusion: "cancelled",
      created_at: "2020-01-01T00:00:00Z",
    };
    boot(
      "/repos/acme/web?tab=runs&workspace=acme",
      "push",
      {},
      {
        "GET /api/v1/repos/acme/web/runs": () => ({ items: [old], truncated: false }),
      },
    );
    await heading("acme/web");
    expect(await screen.findByRole("button", { name: /Re-run failed: run 7/ })).toBeEnabled();
  });

  it("turn the run controls off for a person without push", async () => {
    boot("/repos/acme/web?tab=runs&workspace=acme", "read");
    await heading("acme/web");
    expect(await screen.findByRole("button", { name: /Re-run failed: run 12/ })).toBeDisabled();
    expect(screen.getByRole("button", { name: /Cancel run 5/ })).toBeDisabled();
    expect(screen.getByText(/Re-run and cancel need push access/)).toBeInTheDocument();
  });

  it("say when the audit log is empty", async () => {
    boot("/audit?workspace=acme");
    await heading("Audit");
    expect(await screen.findByText(/No writes yet/)).toBeInTheDocument();
    expect(await screen.findByText("Nothing waits for a confirm.")).toBeInTheDocument();
  });

  it("say plainly when a path is not a page", async () => {
    boot("/nowhere");
    await heading("Not found");
  });
});

describe("the keyboard comes back to where it was", () => {
  it("after the confirm closes, on the run control that opened it", async () => {
    boot("/repos/acme/web?tab=runs&workspace=acme");
    await heading("acme/web");
    const rerun = await screen.findByRole("button", { name: /Re-run failed: run 12/ });
    await userEvent.click(rerun);
    const dialog = await screen.findByRole("alertdialog");
    await waitFor(() => expect(within(dialog).getByRole("button", { name: "Cancel" })).toHaveFocus());
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    await waitFor(() => expect(screen.getByRole("button", { name: /Re-run failed: run 12/ })).toHaveFocus());
  });

  it("after the readiness dialog closes, on the pull request that opened it", async () => {
    boot("/prs?workspace=acme");
    await heading("PR queue");
    const open = await screen.findByRole("button", { name: /Open acme\/web#12/ });
    await userEvent.click(open);
    await screen.findByRole("dialog");
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(screen.getByRole("button", { name: /Open acme\/web#12/ })).toHaveFocus());
  });

  it("after a readiness dialog opened from the address bar closes, on that pull request's row", async () => {
    boot("/prs?workspace=acme&pr=acme/web%2312");
    await heading("PR queue");
    await screen.findByRole("dialog");
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(screen.getByRole("button", { name: /Open acme\/web#12/ })).toHaveFocus());
  });

  it("after Escape closes the phone's menu from inside it, on the Menu button", async () => {
    boot();
    await heading("Home");
    const menu = screen.getByRole("button", { name: "Menu" });
    await userEvent.click(menu);
    expect(menu).toHaveAttribute("aria-expanded", "true");
    const nav = screen.getByRole("navigation", { name: "githubai" });
    within(nav).getByRole("link", { name: /Audit/ }).focus();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    await waitFor(() => expect(menu).toHaveAttribute("aria-expanded", "false"));
    expect(menu).toHaveFocus();
  });
});

describe("refusals GitHub gives for single sign-on, and lists it cut short", () => {
  it("say which organization to authorize the token for, with GitHub's own link", async () => {
    const link = "https://github.com/orgs/octo-sso/sso?authorization_request=AB12";
    boot(
      "/repos?workspace=octo-sso",
      "push",
      {},
      {
        "GET /api/v1/repos": () => ({
          status: 403,
          body: {
            error: {
              code: "sso_required",
              status: 403,
              message: "GitHub needs this token authorized for octo-sso's SAML single sign-on before it answers",
              sso: { url: link, organization: "octo-sso" },
            },
          },
        }),
      },
    );
    expect(await screen.findByText("Authorize this token for octo-sso")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Authorize on GitHub/ })).toHaveAttribute("href", link);
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
  });

  it("say why the workspace switcher lists only your own account", async () => {
    const note = "Organizations are not listed: GitHub refused to list them for this token.";
    boot(
      "/?workspace=octo",
      "push",
      {},
      {
        "GET /api/v1/workspaces": () => ({ items: [WORKSPACES.items[0]], truncated: false, warnings: [note] }),
      },
    );
    await heading("Home");
    const select = await screen.findByRole("combobox", { name: "Workspace" });
    await waitFor(() => expect(select.getAttribute("title")).toContain(note));
    expect(select).toHaveAccessibleDescription(note);
  });
});

describe("the PR queue when it could not be read", () => {
  const failed = (): PrQueue => ({
    ...PRQ,
    rows: [],
    groups: [],
    counts: { ...PRQ.counts, total: 0, who: { maintainer: 0, agent: 0, author: 0, ci: 0 } },
    status: "error",
    complete: false,
    detail: { ...PRQ.detail, wanted: 0, read: 0 },
    errors: [{ stage: "search", kind: "graphql", message: "GitHub's GraphQL answer carried errors and no data" }],
  });

  it("shows the error and a retry, never the sentence that says there is nothing to review", async () => {
    const core = boot("/prs?workspace=zzz", "push", { prs: failed });
    await heading("PR queue");
    expect(await screen.findByText("The queue could not be read")).toBeInTheDocument();
    expect(screen.getByText(/GitHub's GraphQL answer carried errors/)).toBeInTheDocument();
    expect(screen.queryByText(/No open pull request in this workspace/)).toBeNull();
    expect(screen.getByText(/No pull request could be read/)).toBeInTheDocument();
    const reads = () => core.calls.filter((c) => c.path.startsWith("/api/v1/prs")).length;
    const before = reads();
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(reads()).toBeGreaterThan(before));
  });

  it("says so in the All view too", async () => {
    boot("/prs?workspace=zzz&view=all", "push", { prs: failed });
    await heading("PR queue");
    expect(await screen.findByText(/No pull request could be read/)).toBeInTheDocument();
    expect(screen.queryByText(/No open pull request in this workspace/)).toBeNull();
  });

  it("says how many it read when the time budget left the rest for the next request, and offers it", async () => {
    const unread =
      "365 of 812 pull request(s) have not been read yet (the most recently updated are read first): ask again to read more";
    const core = boot("/prs?workspace=acme", "push", {
      prs: () => ({
        ...PRQ,
        status: "partial",
        complete: false,
        counts: { ...PRQ.counts, total: 812, unread: 365 },
        detail: { ...PRQ.detail, wanted: 400, read: 35, stale: 365 },
        warnings: [unread],
      }),
    });
    await heading("PR queue");
    expect(
      await screen.findByText("Read 447 of 812 pull requests: the rest are not shown as passing"),
    ).toBeInTheDocument();
    expect(screen.getByText(unread)).toBeInTheDocument();
    const reads = () => core.calls.filter((c) => c.path.startsWith("/api/v1/prs")).length;
    const before = reads();
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(reads()).toBeGreaterThan(before));
  });

  it("still says there is nothing to review when it was read in full and is empty", async () => {
    boot("/prs?workspace=acme", "push", {
      prs: () => ({ ...failed(), status: "ok", complete: true, errors: [] }),
    });
    await heading("PR queue");
    expect(await screen.findByText("No open pull request in this workspace.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });
});

describe("the palette", () => {
  it("finds a repository without the Repositories page having been opened", async () => {
    const core = boot("/?workspace=acme");
    await heading("Home");
    expect(core.calls.some((c) => c.path.startsWith("/api/v1/repos?"))).toBe(false);
    fireEvent.keyDown(document.body, { key: "k", metaKey: true });
    const dialog = await screen.findByRole("dialog", { name: "Command palette" });
    await userEvent.type(within(dialog).getByRole("combobox"), "web");
    expect(await within(dialog).findByRole("option", { name: /acme\/web/ })).toBeInTheDocument();
    expect(core.calls.some((c) => c.path === "/api/v1/repos?workspace=acme")).toBe(true);
  });
});

describe("the sidebar's numbers", () => {
  it("are counts only: the digit keys are in each tooltip, aria-keyshortcuts and the key sheet", async () => {
    boot("/prs?workspace=acme");
    await heading("PR queue");
    const nav = screen.getByRole("navigation", { name: "githubai" });
    // The PR queue's one pull request waiting on the maintainer is the only number drawn.
    const prs = within(nav).getByRole("link", { name: /PR queue/ });
    await waitFor(() => expect(prs).toHaveTextContent("1 pull requests wait on the maintainer"));
    // Every number a sighted person sees in the sidebar (the screen-reader-only words set aside).
    const seen = nav.cloneNode(true) as HTMLElement;
    for (const sr of seen.querySelectorAll(".sr-only")) sr.remove();
    const digits = [...seen.querySelectorAll("span")]
      .filter((x) => !x.children.length)
      .map((x) => x.textContent?.trim() ?? "")
      .filter((t) => /^\d+$/.test(t));
    expect(digits).toEqual(["1"]);
    const home = within(nav).getByRole("link", { name: /Home/ });
    expect(home).toHaveAttribute("aria-keyshortcuts", "1");
    expect(home.getAttribute("title")).toMatch(/\(key 1\)$/);
    expect(
      within(nav)
        .getByRole("button", { name: /GitHub/ })
        .getAttribute("title"),
    ).toMatch(/\(key 2\)$/);
    act(() => {
      fireEvent.keyDown(document.body, { key: "?" });
    });
    const sheet = await screen.findByRole("dialog", { name: "Keys" });
    expect(sheet.querySelector('[data-section-key="2"]')).toHaveTextContent("2 Go to GitHub");
    expect(sheet).not.toHaveTextContent("keys v1");
  });

  it("show no version of the keymap in the footer", async () => {
    boot();
    await heading("Home");
    const nav = screen.getByRole("navigation", { name: "githubai" });
    await waitFor(() => expect(nav).toHaveTextContent("githubai 0.8.0"));
    expect(nav).not.toHaveTextContent("keys v1");
  });
});

describe("Improve this page", () => {
  const opened = () => {
    const open = vi.fn(async (_url: string) => true);
    setPlatform({ ...browserPlatform(), openExternal: open });
    return open;
  };

  it("files the route pattern only, and warns first when the workspace has private repositories", async () => {
    const open = opened();
    boot("/repos/acme/web?tab=runs&workspace=acme", "push", {
      repos: [repo("web"), repo("mobile", { private: true })],
    });
    await heading("acme/web");
    await userEvent.click(screen.getByRole("button", { name: "Improve this page" }));
    const dialog = await screen.findByRole("dialog", { name: "Improve this page" });
    expect(await within(dialog).findByText("This workspace has private repositories")).toBeInTheDocument();
    await userEvent.type(within(dialog).getByLabelText("What should change?"), "the runs table is too wide");
    await userEvent.click(within(dialog).getByRole("button", { name: "Open a public issue on GitHub" }));
    expect(open).toHaveBeenCalledTimes(1);
    const url = new URL(open.mock.calls[0]?.[0] ?? "");
    expect(`${url.origin}${url.pathname}`).toBe("https://github.com/bamr87/githubai/issues/new");
    const sent = [...url.searchParams.values()].join("\n");
    expect(sent).toContain("/repos/:owner/:repo");
    expect(sent).toContain("packages/web/src/pages/Repo.tsx");
    expect(sent).toContain("the runs table is too wide");
    // Nothing about where the person is: no owner, repository, query, address or page title.
    expect(sent).not.toMatch(/acme|\bweb\b(?!\/src)|tab=runs|localhost|http:\/\//);
    expect(document.title).toContain("acme/web");
    expect(sent).not.toContain(document.title);
    expect(url.searchParams.get("title")).toBe("[Report a problem] Repository");
  });

  it("does not warn when every repository in the workspace is public", async () => {
    opened();
    boot("/repos?workspace=acme");
    await heading("Repositories");
    await userEvent.click(screen.getByRole("button", { name: "Improve this page" }));
    const dialog = await screen.findByRole("dialog", { name: "Improve this page" });
    await waitFor(() => expect(within(dialog).queryByText(/private repositories/)).toBeNull());
    expect(dialog).toHaveTextContent("/repos");
  });
});
