// keys v1 in the page: the table in keys.ts (the hub's tools/fleetcore/keys.py), resolved by resolveKey and mapped
// here onto handlers. Typing in a field, or any key with ctrl/⌘/alt held, is left to the browser; the one exception
// is ⌘K / ctrl+K, which opens the same palette ':' opens. Enter belongs to whatever has focus: only with nothing
// interactive focused does it open the selected row. Ported from the hub's components/GlobalKeys.tsx.
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { useLocation, useNavigate } from "react-router";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "../components/ui/dialog";
import { contextOf, resolveKey, sheetKeys } from "./keys";
import { handlerFor } from "./keyscope";
import { keySheet, palette, useToggle } from "./overlays";
import { activeIndex, FLAT, NAV } from "./routes";

const smooth = (): ScrollBehavior =>
  window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";

function Kbd({ children }: { children: string }) {
  return (
    <kbd className="inline-flex min-w-6 justify-center rounded border border-grid bg-panel px-1.5 font-mono text-xs">
      {children}
    </kbd>
  );
}

export function KeySheet() {
  const [open, setOpen] = useToggle(keySheet);
  const label = (dom: string) => (dom === "Escape" ? "esc" : dom);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Keys</DialogTitle>
          <DialogDescription>
            One set of keys for every page and list. While you type in a field, only ⌘K and esc act.
          </DialogDescription>
        </DialogHeader>
        <ul className="grid grid-cols-1 gap-x-6 gap-y-1.5 sm:grid-cols-2">
          {sheetKeys().map((k) => (
            <li key={k.action} className="flex items-center gap-2 text-sm">
              <Kbd>{label(k.dom)}</Kbd>
              <span>
                {k.label}
                {k.group === "dash" ? <span className="text-ink-2 text-xs"> (lists)</span> : null}
              </span>
            </li>
          ))}
          {NAV.map((section, i) => (
            <li key={section.id} className="flex items-center gap-2 text-sm" data-section-key={i + 1}>
              <Kbd>{String(i + 1)}</Kbd> <span>{`Go to ${section.label}`}</span>
            </li>
          ))}
          <li className="flex items-center gap-2 text-sm">
            <Kbd>enter</Kbd> <span>Open the selected row</span>
          </li>
          <li className="flex items-center gap-2 text-sm">
            <Kbd>⌘K</Kbd> <span>Search and commands</span>
          </li>
        </ul>
      </DialogContent>
    </Dialog>
  );
}

export function GlobalKeys() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  // The router's own path (a MemoryRouter in the webview has no window.location of its own).
  const { pathname, key } = useLocation();
  const here = useRef(pathname);
  here.current = pathname;
  // The router's first entry is "default": Back from there would leave githubai, so it goes nowhere.
  const first = useRef(key === "default");
  first.current = key === "default";

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // The composed target: a field inside a shadow root is retargeted to its host by e.target.
      const action = resolveKey(e, contextOf(e.composedPath?.()[0] ?? e.target));
      if (!action) return;
      const nav = (i: number) => {
        const target = FLAT[(i + FLAT.length) % FLAT.length];
        if (target) navigate(target.path);
      };
      const scroll = (y: number) => window.scrollBy({ top: y, behavior: smooth() });
      const map: Record<string, () => void> = {
        "palette:toggle": () => palette.toggle(),
        blur: () => (e.target as HTMLElement | null)?.blur?.(),
        activate: () => handlerFor("activate")?.(),
        help: () => keySheet.set(true),
        palette: () => palette.set(true),
        search: () => {
          const field = document.querySelector<HTMLInputElement>("[data-page-search]");
          if (field) field.focus();
          else palette.set(true);
        },
        back: () => {
          if (handlerFor("back")?.()) return;
          if (!first.current) navigate(-1);
        },
        down: () => (handlerFor("move") ?? (() => scroll(120)))(1),
        up: () => (handlerFor("move") ?? (() => scroll(-120)))(-1),
        top: () => (handlerFor("edge") ?? (() => window.scrollTo({ top: 0 })))(0),
        bottom: () => (handlerFor("edge") ?? (() => window.scrollTo({ top: document.body.scrollHeight })))(1),
        next_tab: () => nav(activeIndex(here.current) + 1),
        prev_tab: () => nav(activeIndex(here.current) - 1),
        refresh: () => void qc.invalidateQueries(),
        refresh_full: () => void qc.resetQueries(),
        open: () => handlerFor("open")?.(),
        open_live: () => handlerFor("openLive")?.(),
        copy: () => handlerFor("copy")?.(),
        sort: () => handlerFor("sort")?.(),
      };
      if (action.startsWith("tab:")) {
        const section = NAV[Number(action.slice(4)) - 1];
        const first = section?.items[0];
        if (first) {
          navigate(first.path);
          e.preventDefault();
        }
        return;
      }
      const fn = map[action];
      if (fn) {
        fn();
        if (action !== "blur") e.preventDefault();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [navigate, qc]);

  return null;
}
