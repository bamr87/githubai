// One table for every list: sortable headers, a row that is a link to its drill-down, a severity edge, and — with
// `keys` — keys v1's j/k/g/G/enter/o/l/y/s navigation. Everything the mouse can do has a keyboard and
// screen-reader path too: a header is a button that reports its sort through aria-sort, a row with an href carries
// a real link, and a row that only acts takes focus and answers Enter and Space.
// Ported from the hub's tools/console/web/src/components/DataTable.tsx; the sort model is TanStack Table v9's.
import {
  type AccessorFnColumnDef,
  createSortedRowModel,
  type RowData,
  rowSortingFeature,
  type SortingState,
  tableFeatures,
  useTable,
} from "@tanstack/react-table";
import { ChevronDown, ChevronUp } from "lucide-react";
import { type KeyboardEvent, type ReactNode, useEffect, useId, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router";
import { useKeyScope } from "../app/keyscope";
import { cn } from "../lib/utils";
import { platform } from "../platform";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "./ui/table";

export interface Column<T> {
  key: string;
  header: ReactNode;
  render: (row: T) => ReactNode;
  sort?: (row: T) => string | number | null | undefined;
  num?: boolean;
  width?: number | string;
  /** A header's tooltip, and its accessible name when the header shows nothing. */
  title?: string;
  className?: string;
}

export type RowTone = "crit" | "warn" | "muted" | undefined | null | false;

export interface DataTableProps<T> {
  rows: T[];
  columns: Column<T>[];
  rowKey: (row: T, i: number) => string;
  /** What the table is, for a screen reader and the scroll region's name. */
  label: string;
  /** What a row is called to a screen reader; rowKey when absent. */
  rowLabel?: (row: T) => string;
  href?: (row: T) => string | null | undefined;
  onActivate?: (row: T) => void;
  tone?: (row: T) => RowTone;
  empty?: ReactNode;
  initialSort?: { key: string; desc?: boolean };
  keys?: boolean;
  open?: (row: T) => string | null | undefined;
  openLive?: (row: T) => string | null | undefined;
  copy?: (row: T) => string | null | undefined;
  onSortKey?: () => void;
  maxHeight?: number;
  minWidth?: number;
  dense?: boolean;
}

/** Empty values last, numbers by value, text in natural order (the hub's compare; in a table the sort model keeps
 * an empty value last when the order is reversed too, where the hub's reversed it to the top). */
export function compare(a: unknown, b: unknown): number {
  const na = a === null || a === undefined || a === "";
  const nb = b === null || b === undefined || b === "";
  if (na && nb) return 0;
  if (na) return 1;
  if (nb) return -1;
  if (typeof a === "number" && typeof b === "number") return a - b;
  return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: "base" });
}

const features = tableFeatures({ rowSortingFeature, sortedRowModel: createSortedRowModel() });

const TONE_EDGE: Record<string, string> = {
  crit: "shadow-[inset_3px_0_0_var(--critical)]",
  warn: "shadow-[inset_3px_0_0_var(--warning)]",
};

export function DataTable<T extends RowData>(p: DataTableProps<T>) {
  const navigate = useNavigate();
  const tid = useId();
  const [sorting, setSorting] = useState<SortingState>(
    p.initialSort ? [{ id: p.initialSort.key, desc: Boolean(p.initialSort.desc) }] : [],
  );
  const [sel, setSel] = useState(0);

  const columnDefs = useMemo(
    () =>
      p.columns.map(
        (c): AccessorFnColumnDef<typeof features, T, unknown> => ({
          id: c.key,
          // An empty value is undefined to the sort model, which keeps it last in either direction.
          accessorFn: (row: T) => {
            const v = c.sort ? c.sort(row) : undefined;
            return v === null || v === "" ? undefined : v;
          },
          enableSorting: Boolean(c.sort),
          sortUndefined: "last",
          sortFn: (a, b, id) => compare(a.getValue(id), b.getValue(id)),
        }),
      ),
    [p.columns],
  );

  const table = useTable<typeof features, T>({
    features,
    columns: columnDefs,
    data: p.rows,
    state: { sorting },
    onSortingChange: setSorting,
  });
  const sorted = table.getRowModel().rows.map((r) => r.original);
  const active = sorting[0];

  useEffect(() => {
    setSel((s) => Math.min(s, Math.max(0, sorted.length - 1)));
  }, [sorted.length]);

  const activate = (row: T | undefined) => {
    if (!row) return;
    if (p.onActivate) p.onActivate(row);
    else {
      const h = p.href?.(row);
      if (h) navigate(h);
    }
  };
  const openUrl = (u: string | null | undefined) => {
    if (u) void platform().openExternal(u);
  };
  const scrollTo = (i: number) => {
    document.querySelector(`[data-dt="${CSS.escape(tid)}"][data-dt-row="${i}"]`)?.scrollIntoView({ block: "nearest" });
  };
  const at = (i: number) => sorted[i];

  useKeyScope(
    {
      move: (d) =>
        setSel((s) => {
          const n = Math.max(0, Math.min(sorted.length - 1, s + d));
          scrollTo(n);
          return n;
        }),
      edge: (e) => {
        const n = e ? sorted.length - 1 : 0;
        setSel(n);
        scrollTo(n);
      },
      activate: () => activate(at(sel)),
      open: p.open ? () => openUrl(p.open?.(at(sel) as T)) : undefined,
      openLive: p.openLive ? () => openUrl(p.openLive?.(at(sel) as T)) : undefined,
      copy: p.copy
        ? () => {
            const v = p.copy?.(at(sel) as T);
            if (v) void platform().copy(v);
          }
        : undefined,
      sort: p.onSortKey,
    },
    Boolean(p.keys) && sorted.length > 0,
  );

  const clickable = Boolean(p.href || p.onActivate);

  const header = (c: Column<T>) => {
    const on = active?.id === c.key;
    const desc = Boolean(active?.desc);
    const onClick = () => setSorting(on ? [{ id: c.key, desc: !desc }] : [{ id: c.key, desc: Boolean(c.num) }]);
    const chevron = on ? (
      desc ? (
        <ChevronDown className="size-3" aria-hidden="true" />
      ) : (
        <ChevronUp className="size-3" aria-hidden="true" />
      )
    ) : null;
    return (
      <TableHead
        key={c.key}
        style={c.width !== undefined ? { width: c.width } : undefined}
        title={c.title}
        className={cn(c.num && "text-right")}
        aria-sort={c.sort ? (on ? (desc ? "descending" : "ascending") : "none") : undefined}
      >
        {c.sort ? (
          <button
            type="button"
            onClick={onClick}
            className="inline-flex items-center gap-0.5 uppercase tracking-wide hover:text-ink"
            aria-label={c.header ? undefined : (c.title ?? c.key)}
          >
            {c.header}
            {chevron}
          </button>
        ) : (
          c.header || <span className="sr-only">{c.title ?? c.key}</span>
        )}
      </TableHead>
    );
  };

  return (
    // The frame scrolls a wide table inside itself, so the page never scrolls sideways (constitution I13); it
    // takes focus so the keyboard can scroll it too.
    <section
      aria-label={p.label}
      // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrollable region must be reachable by keyboard
      tabIndex={0}
      className="relative w-full min-w-0 overflow-auto rounded-lg border border-grid bg-surface"
      style={p.maxHeight ? { maxHeight: p.maxHeight } : undefined}
    >
      <Table style={p.minWidth ? { minWidth: p.minWidth } : undefined}>
        <TableHeader className={cn(p.maxHeight && "sticky top-0 z-10 bg-surface")}>
          <TableRow className="hover:bg-transparent">{p.columns.map(header)}</TableRow>
        </TableHeader>
        <TableBody>
          {sorted.length ? (
            sorted.map((row, i) => {
              const t = p.tone?.(row);
              const link = p.onActivate ? null : p.href?.(row);
              // A row that only acts has no link to carry, so the row takes focus itself.
              const focusable = Boolean(p.onActivate);
              const onKeyDown = (e: KeyboardEvent<HTMLTableRowElement>) => {
                if (e.target !== e.currentTarget || (e.key !== "Enter" && e.key !== " ")) return;
                e.preventDefault();
                setSel(i);
                activate(row);
              };
              const selected = Boolean(p.keys) && i === sel;
              return (
                <TableRow
                  key={p.rowKey(row, i)}
                  data-dt={tid}
                  data-dt-row={i}
                  data-clickable={clickable || undefined}
                  data-selected={selected || undefined}
                  data-tone={t || undefined}
                  tabIndex={focusable ? 0 : undefined}
                  onKeyDown={focusable ? onKeyDown : undefined}
                  onFocus={() => setSel(i)}
                  onClick={(e) => {
                    if (!clickable) return;
                    // Let real links, buttons and inputs inside the row do their own thing.
                    if ((e.target as HTMLElement).closest("a,button,input,select,textarea,label")) return;
                    setSel(i);
                    activate(row);
                  }}
                  className={cn(
                    clickable && "cursor-pointer",
                    selected && "outline-2 outline-accent -outline-offset-2",
                    t === "muted" && "text-ink-2",
                    "focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-accent focus-visible:-outline-offset-2",
                    // The row's own link is out of sight (.row-link), so the row shows where the keyboard is.
                    "has-[[data-row-link]:focus-visible]:outline-2 has-[[data-row-link]:focus-visible]:outline-solid has-[[data-row-link]:focus-visible]:outline-accent has-[[data-row-link]:focus-visible]:-outline-offset-2",
                  )}
                >
                  {p.columns.map((c, ci) => (
                    <TableCell
                      key={c.key}
                      className={cn(
                        p.dense ? "py-1" : "py-1.5",
                        c.num && "text-right tabular-nums",
                        ci === 0 && t ? TONE_EDGE[t] : undefined,
                        ci === 0 && link ? "relative" : undefined,
                        c.className,
                      )}
                    >
                      {ci === 0 && link ? (
                        <Link to={link} className="row-link" data-row-link>
                          Open {p.rowLabel?.(row) ?? p.rowKey(row, i)}
                        </Link>
                      ) : null}
                      {c.render(row)}
                    </TableCell>
                  ))}
                </TableRow>
              );
            })
          ) : (
            <TableRow className="hover:bg-transparent">
              <TableCell colSpan={p.columns.length} className="py-3 text-ink-2">
                {p.empty ?? "nothing to show"}
              </TableCell>
            </TableRow>
          )}
        </TableBody>
      </Table>
    </section>
  );
}
