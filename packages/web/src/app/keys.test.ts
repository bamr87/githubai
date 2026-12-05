// keys v1 is one keymap for the hub's terminal dash, its console and githubai: the table here is held equal to the
// hub's tools/fleetcore/keys.py (its KEYS at hub commit 597934f9, written out below), and resolveKey keeps the hub's
// GlobalKeys.tsx order: ⌘K first, then chords to the browser, then dialogs, menus and fields, then Enter, then the
// table.
import { describe, expect, it } from "vitest";
import { contextOf, KEYS, type KeyContext, resolveKey, sheetKeys, UNBOUND, WEB_KEYS } from "./keys";

/** keys.py KEYS as (key, dom, action, label, group, show, surfaces). */
const KEYS_PY: [string, string, string, string, string, boolean, string[]][] = [
  ["q", "q", "quit", "Quit", "universal", true, ["tui"]],
  ["question_mark", "?", "help", "Keys", "universal", true, ["tui", "web"]],
  ["colon", ":", "palette", "Commands", "universal", true, ["tui", "web"]],
  ["slash", "/", "search", "Search", "universal", true, ["tui", "web"]],
  ["escape", "Escape", "back", "Back / clear", "universal", false, ["tui", "web"]],
  ["j", "j", "down", "Down", "universal", false, ["tui", "web"]],
  ["k", "k", "up", "Up", "universal", false, ["tui", "web"]],
  ["g", "g", "top", "Top", "universal", false, ["tui", "web"]],
  ["G", "G", "bottom", "Bottom", "universal", false, ["tui", "web"]],
  ["right_square_bracket", "]", "next_tab", "Next tab", "universal", false, ["tui", "web"]],
  ["left_square_bracket", "[", "prev_tab", "Previous tab", "universal", false, ["tui", "web"]],
  ...Array.from({ length: 9 }, (_, i): [string, string, string, string, string, boolean, string[]] => [
    String(i + 1),
    String(i + 1),
    `tab:${i + 1}`,
    `Tab ${i + 1}`,
    "universal",
    false,
    ["tui", "web"],
  ]),
  ["r", "r", "refresh", "Refresh", "universal", true, ["tui", "web"]],
  ["R", "R", "refresh_full", "Full refresh", "universal", true, ["tui", "web"]],
  ["y", "y", "copy", "Copy link", "universal", true, ["tui", "web"]],
  ["o", "o", "open", "Open", "universal", true, ["tui", "web"]],
  ["l", "l", "open_live", "Live site", "dash", true, ["tui", "web"]],
  ["s", "s", "sort", "Sort", "dash", true, ["tui", "web"]],
  ["L", "L", "loop_run", "Run loop locally", "dash", true, ["tui", "web"]],
];

const idle: KeyContext = { typing: false, inDialog: false, inMenu: false, onInteractive: false };

describe("the keymap", () => {
  it("is the hub's keys.py table, key for key and in its order", () => {
    expect(KEYS.map((k) => [k.key, k.dom, k.action, k.label, k.group, k.show, [...k.surfaces]])).toEqual(KEYS_PY);
  });

  it("binds every key but quit in the browser, as keys.py bindings_for('web') does", () => {
    expect(WEB_KEYS.map((k) => k.dom)).toEqual(KEYS_PY.filter((k) => k[6].includes("web")).map((k) => k[1]));
    expect(WEB_KEYS.some((k) => k.action === "quit")).toBe(false);
  });

  it("gives every key one action and every action one key", () => {
    expect(new Set(WEB_KEYS.map((k) => k.dom)).size).toBe(WEB_KEYS.length);
    expect(new Set(WEB_KEYS.map((k) => k.action)).size).toBe(WEB_KEYS.length);
  });

  it("keeps the plan's keys: j k g G enter o y ? and ⌘K", () => {
    const actions = Object.fromEntries(WEB_KEYS.map((k) => [k.dom, k.action]));
    expect(actions).toMatchObject({
      j: "down",
      k: "up",
      g: "top",
      G: "bottom",
      o: "open",
      y: "copy",
      "?": "help",
      ":": "palette",
    });
    expect(resolveKey({ key: "Enter" }, idle)).toBe("activate");
    expect(resolveKey({ key: "k", metaKey: true }, idle)).toBe("palette:toggle");
  });

  it("leaves the loop runner off the sheet and unbound, and the number keys out of its table (listed per section)", () => {
    expect(UNBOUND.has("loop_run")).toBe(true);
    const sheet = sheetKeys().map((k) => k.action);
    expect(sheet).not.toContain("loop_run");
    expect(sheet.some((a) => a.startsWith("tab:"))).toBe(false);
    expect(sheet).toContain("help");
    expect(resolveKey({ key: "L" }, idle)).toBeNull();
  });
});

describe("resolveKey", () => {
  it("maps a plain key to its action", () => {
    expect(resolveKey({ key: "j" }, idle)).toBe("down");
    expect(resolveKey({ key: "G" }, idle)).toBe("bottom");
    expect(resolveKey({ key: "3" }, idle)).toBe("tab:3");
    expect(resolveKey({ key: "?" }, idle)).toBe("help");
    expect(resolveKey({ key: "x" }, idle)).toBeNull();
  });

  it("opens the palette with ⌘K or ctrl+K anywhere, a field or a dialog included", () => {
    for (const ctx of [idle, { ...idle, typing: true }, { ...idle, inDialog: true }]) {
      expect(resolveKey({ key: "k", metaKey: true }, ctx)).toBe("palette:toggle");
      expect(resolveKey({ key: "K", ctrlKey: true }, ctx)).toBe("palette:toggle");
    }
  });

  it("leaves every other chord to the browser", () => {
    expect(resolveKey({ key: "r", metaKey: true }, idle)).toBeNull();
    expect(resolveKey({ key: "j", ctrlKey: true }, idle)).toBeNull();
    expect(resolveKey({ key: "j", altKey: true }, idle)).toBeNull();
  });

  it("gives the keyboard to an open dialog and an open menu", () => {
    expect(resolveKey({ key: "j" }, { ...idle, inDialog: true })).toBeNull();
    expect(resolveKey({ key: "Escape" }, { ...idle, inDialog: true })).toBeNull();
    expect(resolveKey({ key: "j" }, { ...idle, inMenu: true })).toBeNull();
  });

  it("lets a field keep its keys, and Escape leave it", () => {
    expect(resolveKey({ key: "j" }, { ...idle, typing: true })).toBeNull();
    expect(resolveKey({ key: "/" }, { ...idle, typing: true })).toBeNull();
    expect(resolveKey({ key: "Escape" }, { ...idle, typing: true })).toBe("blur");
  });

  it("leaves Enter to a focused link or button, and opens the selected row otherwise", () => {
    expect(resolveKey({ key: "Enter" }, { ...idle, onInteractive: true })).toBeNull();
    expect(resolveKey({ key: "Enter" }, idle)).toBe("activate");
  });
});

describe("contextOf", () => {
  it("reads a field, a link, a menu and an open dialog from the DOM", () => {
    document.body.innerHTML = `
      <input id="f" /><a id="a" href="/x">x</a><div role="menu"><span id="m">m</span></div><p id="p">text</p>`;
    expect(contextOf(document.getElementById("f"))).toMatchObject({ typing: true });
    expect(contextOf(document.getElementById("a"))).toMatchObject({ typing: false, onInteractive: true });
    expect(contextOf(document.getElementById("m"))).toMatchObject({ inMenu: true });
    expect(contextOf(document.getElementById("p"))).toEqual(idle);
    document.body.insertAdjacentHTML("beforeend", '<div role="dialog" data-state="closed"></div>');
    expect(contextOf(document.getElementById("p")).inDialog).toBe(false);
    document.body.insertAdjacentHTML("beforeend", '<div role="dialog" data-state="open"></div>');
    expect(contextOf(document.getElementById("p")).inDialog).toBe(true);
    document.body.innerHTML = "";
  });

  it("reads a field inside a shadow root as a field, and the feedback widget as a dialog", () => {
    document.body.innerHTML = "<fleet-feedback></fleet-feedback>";
    const host = document.querySelector("fleet-feedback") as HTMLElement;
    const root = host.attachShadow({ mode: "open" });
    root.innerHTML = '<textarea id="desc"></textarea><button id="b">x</button>';
    expect(contextOf(root.getElementById("desc"))).toMatchObject({ typing: true, inDialog: true });
    expect(contextOf(root.getElementById("b")).inDialog).toBe(true);
    expect(resolveKey({ key: "j" }, contextOf(root.getElementById("b")))).toBeNull();
    document.body.innerHTML = "";
  });
});
