// keys v1: one keymap for the terminal and the browser. The table is the hub's tools/fleetcore/keys.py KEYS,
// copied as data (keys.test.ts holds it equal), so a person's fingers work the same in the hub's terminal dash, its
// console and githubai. `resolveKey` is the hub's GlobalKeys.tsx decision order as a pure function: what a
// keydown means given where the focus is; GlobalKeys.tsx maps each action onto a handler.

export type Surface = "tui" | "web";

export interface KeyDef {
  /** Textual's key name (the terminal). */
  key: string;
  /** KeyboardEvent.key in the browser. */
  dom: string;
  /** The semantic action each surface maps. */
  action: string;
  label: string;
  group: "universal" | "dash";
  /** In the terminal footer, and first in the help sheet. */
  show: boolean;
  surfaces: readonly Surface[];
}

const BOTH: readonly Surface[] = ["tui", "web"];
const k = (
  key: string,
  dom: string,
  action: string,
  label: string,
  more: Partial<Pick<KeyDef, "group" | "show" | "surfaces">> = {},
): KeyDef => ({ key, dom, action, label, group: "universal", show: true, surfaces: BOTH, ...more });

/** keys.py KEYS, in its order. */
export const KEYS: readonly KeyDef[] = [
  // universal — the same in every bashOS app
  k("q", "q", "quit", "Quit", { surfaces: ["tui"] }),
  k("question_mark", "?", "help", "Keys"),
  k("colon", ":", "palette", "Commands"),
  k("slash", "/", "search", "Search"),
  k("escape", "Escape", "back", "Back / clear", { show: false }),
  k("j", "j", "down", "Down", { show: false }),
  k("k", "k", "up", "Up", { show: false }),
  k("g", "g", "top", "Top", { show: false }),
  k("G", "G", "bottom", "Bottom", { show: false }),
  k("right_square_bracket", "]", "next_tab", "Next tab", { show: false }),
  k("left_square_bracket", "[", "prev_tab", "Previous tab", { show: false }),
  ...Array.from({ length: 9 }, (_, i) =>
    k(String(i + 1), String(i + 1), `tab:${i + 1}`, `Tab ${i + 1}`, { show: false }),
  ),
  k("r", "r", "refresh", "Refresh"),
  k("R", "R", "refresh_full", "Full refresh"),
  k("y", "y", "copy", "Copy link"),
  k("o", "o", "open", "Open"),
  // dash — the views both surfaces share
  k("l", "l", "open_live", "Live site", { group: "dash" }),
  k("s", "s", "sort", "Sort", { group: "dash" }),
  // the hub's loop runner; githubai has no loops, so the key is kept (one keymap) and does nothing here
  k("L", "L", "loop_run", "Run loop locally", { group: "dash" }),
];

/** keys.py bindings_for("web"). */
export const WEB_KEYS: readonly KeyDef[] = KEYS.filter((x) => x.surfaces.includes("web"));

/** Actions githubai binds to nothing, left off its key sheet. */
export const UNBOUND: ReadonlySet<string> = new Set(["loop_run"]);

/** The rows of the key sheet: every web key that does something here; the number keys are listed per section. */
export function sheetKeys(): KeyDef[] {
  return WEB_KEYS.filter((x) => !x.action.startsWith("tab:") && !UNBOUND.has(x.action));
}

/** What the page knows about the keydown's target. */
export interface KeyContext {
  /** The focus is in a text field, a select or a contenteditable. */
  typing: boolean;
  /** A dialog (the palette, the confirm, the key sheet) is open: it owns the keyboard. */
  inDialog: boolean;
  /** The focus is inside an open menu or listbox, which owns its arrows and Escape. */
  inMenu: boolean;
  /** The focus is on a link, a button or another control that answers Enter itself. */
  onInteractive: boolean;
}

export interface KeyLike {
  key: string;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
}

/**
 * The action a keydown means, or null to leave it to the browser. `palette:toggle` is ⌘K / ctrl+K (the one chord,
 * the browser-native way to open what `:` opens); `blur` is Escape in a field; `activate` is Enter with nothing
 * interactive focused (open the selected row).
 */
export function resolveKey(e: KeyLike, ctx: KeyContext): string | null {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") return "palette:toggle";
  if (e.ctrlKey || e.metaKey || e.altKey) return null;
  if (ctx.inDialog) return null;
  if (ctx.inMenu) return null;
  if (ctx.typing) return e.key === "Escape" ? "blur" : null;
  if (e.key === "Enter") return ctx.onInteractive ? null : "activate";
  const hit = WEB_KEYS.find((x) => x.dom === e.key);
  if (!hit || UNBOUND.has(hit.action)) return null;
  return hit.action;
}

const INTERACTIVE =
  'a[href],button,summary,select,input,textarea,[role="button"],[role="tab"],[role="menuitem"],[role="option"],[role="checkbox"],[tabindex]:not([tabindex="-1"])';

/** A dialog that is open: one closing (Radix's data-state="closed" while it animates out) no longer counts. */
const OPEN_DIALOG =
  '[role="dialog"]:not([data-state="closed"]),[role="alertdialog"]:not([data-state="closed"]),dialog[open]';

/**
 * The KeyContext of a real keydown, read from the DOM. `target` is the event's composed target (composedPath()[0]),
 * so a field inside a shadow root (the feedback widget's dialog) is still a field, and anything inside that widget
 * belongs to its dialog.
 */
export function contextOf(target: EventTarget | null, doc: Document = document): KeyContext {
  const el = target instanceof Element ? (target as HTMLElement) : null;
  const typing = Boolean(el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)));
  const host = el?.getRootNode() instanceof ShadowRoot ? (el.getRootNode() as ShadowRoot).host : null;
  return {
    typing,
    inDialog:
      Boolean(doc.querySelector(OPEN_DIALOG)) ||
      Boolean(host?.closest("fleet-feedback") || el?.closest("fleet-feedback")),
    inMenu: Boolean(el?.closest('[role="menu"],[role="listbox"]')),
    onInteractive: Boolean(el?.closest(INTERACTIVE)),
  };
}
