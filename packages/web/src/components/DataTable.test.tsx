// DataTable is every list: a sortable header is a button whose sort aria-sort reports, a row with an href carries a
// real link, a row that only acts takes focus and answers Enter and Space, a severity puts an edge on the row, and
// with `keys` the j/k/g/G/enter/o/y keys of keys v1 reach the table through keyscope.
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { handlerFor } from "../app/keyscope";
import { type Platform, setPlatform } from "../platform";
import { type Column, compare, DataTable } from "./DataTable";

interface Row {
  name: string;
  stars: number | null;
  url: string;
}

const ROWS: Row[] = [
  { name: "beta", stars: 5, url: "https://github.com/acme/beta" },
  { name: "alpha", stars: 12, url: "https://github.com/acme/alpha" },
  { name: "gamma10", stars: null, url: "https://github.com/acme/gamma10" },
  { name: "gamma9", stars: 1, url: "https://github.com/acme/gamma9" },
];

const COLUMNS: Column<Row>[] = [
  { key: "name", header: "Name", sort: (r) => r.name, render: (r) => r.name },
  { key: "stars", header: "Stars", num: true, sort: (r) => r.stars, render: (r) => r.stars ?? "—" },
  { key: "plain", header: "", title: "Notes", render: () => "x" },
];

function Where() {
  const { pathname } = useLocation();
  return <output data-testid="where">{pathname}</output>;
}

function renderTable(props: Partial<React.ComponentProps<typeof DataTable<Row>>> = {}) {
  return render(
    <MemoryRouter initialEntries={["/"]}>
      <Routes>
        <Route
          path="*"
          element={
            <>
              <DataTable<Row> label="Repositories" rows={ROWS} columns={COLUMNS} rowKey={(r) => r.name} {...props} />
              <Where />
            </>
          }
        />
      </Routes>
    </MemoryRouter>,
  );
}

const names = () =>
  screen
    .getAllByRole("row")
    .slice(1)
    .map((r) =>
      within(r)
        .getAllByRole("cell")[0]
        ?.textContent?.replace(/^Open \S+/, ""),
    );

afterEach(() => setPlatform(null));

describe("compare", () => {
  it("puts empty values last, numbers by value and text in natural order", () => {
    expect([3, null, 1, "", 2].sort(compare)).toEqual([1, 2, 3, null, ""]);
    expect(["gamma10", "gamma9", "Alpha"].sort(compare)).toEqual(["Alpha", "gamma9", "gamma10"]);
  });
});

describe("sorting", () => {
  it("starts unsorted, and a header click sorts and says so through aria-sort", async () => {
    renderTable();
    expect(names()).toEqual(["beta", "alpha", "gamma10", "gamma9"]);
    const nameHeader = screen.getByRole("columnheader", { name: "Name" });
    expect(nameHeader).toHaveAttribute("aria-sort", "none");
    await userEvent.click(within(nameHeader).getByRole("button"));
    expect(nameHeader).toHaveAttribute("aria-sort", "ascending");
    expect(names()).toEqual(["alpha", "beta", "gamma9", "gamma10"]);
    await userEvent.click(within(nameHeader).getByRole("button"));
    expect(nameHeader).toHaveAttribute("aria-sort", "descending");
    expect(names()).toEqual(["gamma10", "gamma9", "beta", "alpha"]);
  });

  it("sorts a number column largest first on its first click, the empty value last", async () => {
    renderTable();
    await userEvent.click(within(screen.getByRole("columnheader", { name: "Stars" })).getByRole("button"));
    expect(screen.getByRole("columnheader", { name: "Stars" })).toHaveAttribute("aria-sort", "descending");
    expect(names()[0]).toBe("alpha");
  });

  it("honours an initial sort, and gives a header with no text a name", () => {
    renderTable({ initialSort: { key: "name" } });
    expect(names()).toEqual(["alpha", "beta", "gamma9", "gamma10"]);
    expect(screen.getByRole("columnheader", { name: "Notes" })).not.toHaveAttribute("aria-sort");
  });
});

describe("rows", () => {
  it("carry a real link when they have an href, and a click on the row follows it", async () => {
    renderTable({ href: (r) => `/repos/acme/${r.name}`, rowLabel: (r) => `acme/${r.name}` });
    const link = screen.getByRole("link", { name: "Open acme/alpha" });
    expect(link).toHaveAttribute("href", "/repos/acme/alpha");
    await userEvent.click(screen.getByRole("cell", { name: "12" }));
    expect(screen.getByTestId("where")).toHaveTextContent("/repos/acme/alpha");
  });

  it("take focus and answer Enter and Space when they only act", () => {
    const onActivate = vi.fn();
    renderTable({ onActivate });
    const row = screen.getAllByRole("row")[2] as HTMLElement;
    expect(row).toHaveAttribute("tabindex", "0");
    fireEvent.keyDown(row, { key: "Enter" });
    fireEvent.keyDown(row, { key: " " });
    expect(onActivate).toHaveBeenCalledTimes(2);
    expect(onActivate).toHaveBeenLastCalledWith(ROWS[1]);
  });

  it("mark a severity on the row and say when there is nothing", () => {
    const { unmount } = renderTable({ tone: (r) => (r.stars === null ? "crit" : undefined) });
    expect(screen.getAllByRole("row").filter((r) => r.getAttribute("data-tone") === "crit")).toHaveLength(1);
    unmount();
    renderTable({ rows: [], empty: "No repository matches." });
    expect(screen.getByText("No repository matches.")).toBeInTheDocument();
  });

  it("sit in a named region that scrolls by keyboard, so the page never scrolls sideways", () => {
    renderTable();
    const region = screen.getByRole("region", { name: "Repositories" });
    expect(region).toHaveAttribute("tabindex", "0");
  });
});

describe("keys v1", () => {
  it("move the selection, open the selected row, and open, copy it outside", async () => {
    const opened: string[] = [];
    const copied: string[] = [];
    const fake: Platform = {
      kind: "browser",
      confirm: "dialog",
      openExternal: async (u) => {
        opened.push(u);
        return true;
      },
      copy: async (t) => {
        copied.push(t);
        return true;
      },
    };
    setPlatform(fake);
    renderTable({ keys: true, href: (r) => `/repos/acme/${r.name}`, open: (r) => r.url, copy: (r) => r.url });
    const selected = () => screen.getAllByRole("row").findIndex((r) => r.hasAttribute("data-selected")) - 1;
    expect(selected()).toBe(0);
    act(() => handlerFor("move")?.(1));
    act(() => handlerFor("move")?.(1));
    expect(selected()).toBe(2);
    act(() => handlerFor("edge")?.(1));
    expect(selected()).toBe(3);
    act(() => handlerFor("move")?.(1));
    expect(selected()).toBe(3);
    act(() => handlerFor("edge")?.(0));
    act(() => handlerFor("open")?.());
    act(() => handlerFor("copy")?.());
    expect(opened).toEqual(["https://github.com/acme/beta"]);
    expect(copied).toEqual(["https://github.com/acme/beta"]);
    act(() => handlerFor("activate")?.());
    expect(screen.getByTestId("where")).toHaveTextContent("/repos/acme/beta");
  });

  it("are not taken by a table without them", () => {
    renderTable();
    expect(handlerFor("move")).toBeUndefined();
  });
});
