// The sidebar: the registry's sections, which fold, so the page you are on is always in view however long the list
// of pages grows. The section holding the current page opens itself; the rest stay as you left them. A section of
// one page is that page. A number beside a page is always a live count (what waits there), and a folded section
// sums its own; the digit key that goes to a section is not drawn beside it, where it read as a count, but named in
// its tooltip, in aria-keyshortcuts and on the key sheet (?).
// Ported from the hub's tools/console/web/src/components/ShellNav.tsx.
import { useQuery } from "@tanstack/react-query";
import { ChevronRight } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { Link } from "react-router";
import { api } from "../api/client";
import { qk } from "../api/hooks";
import { PREFS, readPref, writePref } from "../lib/prefs";
import { cn } from "../lib/utils";
import { FLAT, NAV, type NavSection, type RouteDef } from "./routes";
import { useWorkspace } from "./workspace";

interface Count {
  n: number;
  says: string;
}

/** What waits, per page, from documents already in the cache (the sidebar never fetches a queue to count it). */
function useCounts(): Record<string, Count> {
  const { workspace } = useWorkspace();
  const prs = useQuery({ queryKey: qk.prs(workspace ?? ""), queryFn: () => api.prs(workspace ?? ""), enabled: false });
  const out: Record<string, Count> = {};
  const waiting = prs.data?.counts.who.maintainer ?? 0;
  if (waiting > 0) out.prs = { n: waiting, says: "pull requests wait on the maintainer" };
  return out;
}

function CountBadge({ count }: { count: Count }) {
  return (
    <span className="rounded-full border border-warning px-1.5 font-medium text-[11px] text-ink tabular-nums">
      {count.n}
      <span className="sr-only"> {count.says}</span>
    </span>
  );
}

/** The tooltip for a page or a section reached by a digit key. */
export const keyTitle = (hint: string, key?: number): string => (key ? `${hint} (key ${key})` : hint);

function Item({ item, active, count, keyHint }: { item: RouteDef; active: boolean; count?: Count; keyHint?: number }) {
  const Icon = item.icon;
  return (
    <Link
      to={item.path}
      aria-current={active ? "page" : undefined}
      aria-keyshortcuts={keyHint ? String(keyHint) : undefined}
      title={keyTitle(item.hint, keyHint)}
      className={cn(
        "flex min-w-0 items-center gap-2.5 rounded-md px-2.5 py-1.5 text-ink text-sm hover:bg-panel",
        active && "bg-panel font-semibold shadow-[inset_3px_0_0_var(--accent)]",
      )}
    >
      <Icon className="size-4 shrink-0" aria-hidden="true" />
      <span className="min-w-0 flex-1 truncate">{item.label}</span>
      {count ? <CountBadge count={count} /> : null}
    </Link>
  );
}

function Section({
  section,
  index,
  open,
  onToggle,
  activeItem,
  counts,
}: {
  section: NavSection;
  index: number;
  open: boolean;
  onToggle: () => void;
  activeItem?: RouteDef;
  counts: Record<string, Count>;
}) {
  const id = useId();
  const inside = section.items.map((it) => counts[it.id]).filter((c): c is Count => Boolean(c));
  const sum = inside.reduce((n, c) => n + c.n, 0);
  return (
    <div className="mb-0.5">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        aria-controls={id}
        title={keyTitle(`${open ? "Fold" : "Unfold"} ${section.label}`, index + 1)}
        className="flex w-full items-center gap-1.5 rounded-md px-2.5 py-1.5 text-ink-2 hover:bg-panel hover:text-ink"
      >
        <ChevronRight
          className={cn("size-3.5 shrink-0 transition-transform", open && "rotate-90")}
          aria-hidden="true"
        />
        <span className="font-bold text-xs uppercase tracking-wide">{section.label}</span>
        <span className="flex-1" />
        {!open && sum ? <CountBadge count={{ n: sum, says: `in ${section.label}` }} /> : null}
      </button>
      <div id={id} hidden={!open} className="mt-0.5 flex flex-col gap-0.5 pl-1">
        {section.items.map((item) => (
          <Item key={item.id} item={item} active={item === activeItem} count={counts[item.id]} />
        ))}
      </div>
    </div>
  );
}

export function Sidebar({ active }: { active: number }) {
  const counts = useCounts();
  const activeItem = FLAT[active];
  const home = NAV.find((s) => activeItem && s.items.includes(activeItem))?.label;
  const [open, setOpen] = useState<string[]>(() => {
    const saved = readPref<string[]>(
      PREFS.navOpen,
      NAV.map((s) => s.label),
    );
    const list = Array.isArray(saved) ? saved : [];
    return home && !list.includes(home) ? [...list, home] : list;
  });
  const save = (next: string[]) => {
    setOpen(next);
    writePref(PREFS.navOpen, next);
  };
  // Arriving in a folded section opens it. Folding the current section by hand stays folded: this runs when the
  // section changes, not when `open` does.
  useEffect(() => {
    if (!home) return;
    setOpen((now) => {
      if (now.includes(home)) return now;
      const next = [...now, home];
      writePref(PREFS.navOpen, next);
      return next;
    });
  }, [home]);

  return (
    <div className="flex flex-col gap-0.5">
      {NAV.map((section, si) => {
        const only = section.items.length === 1 ? section.items[0] : undefined;
        // A section of one page is that page: there is nothing to fold.
        return only ? (
          <Item key={section.id} item={only} active={only === activeItem} count={counts[only.id]} keyHint={si + 1} />
        ) : (
          <Section
            key={section.id}
            section={section}
            index={si}
            open={open.includes(section.label)}
            activeItem={activeItem}
            counts={counts}
            onToggle={() =>
              save(open.includes(section.label) ? open.filter((l) => l !== section.label) : [...open, section.label])
            }
          />
        );
      })}
    </div>
  );
}
