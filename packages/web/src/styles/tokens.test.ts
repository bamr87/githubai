// tokens.css carries the console's role names and values (the hub's tools/fleetcore/theme.py TOKENS and CSS_ROLES at
// hub commit 597934f9, written out below) for light, the OS dark preference and an explicit data-theme, so a page
// reads the same in githubai as in the console; app.css maps each role into Tailwind and webview.css remaps each onto
// VS Code's theme.
import { describe, expect, it } from "vitest";
import app from "./app.css?raw";
import tokens from "./tokens.css?raw";
import webview from "./webview.css?raw";

/** theme.py CSS_ROLES: console variable → token role. */
const CSS_ROLES: Record<string, string> = {
  "--page": "background",
  "--surface": "surface",
  "--ink": "foreground",
  "--ink-2": "ink2",
  "--muted": "muted",
  "--grid": "grid",
  "--border": "border",
  "--accent": "primary",
  "--good": "success",
  "--good-text": "success",
  "--warning": "warning",
  "--serious": "warning",
  "--critical": "error",
  "--panel": "panel",
  "--secondary": "secondary",
  "--highlight": "accent",
};

/** theme.py TOKENS. */
const TOKENS: Record<"light" | "dark", Record<string, string>> = {
  dark: {
    primary: "#00b7c3",
    secondary: "#4ec9b0",
    accent: "#c586c0",
    foreground: "#d4d8de",
    background: "#101418",
    surface: "#151a20",
    panel: "#1d242e",
    success: "#4ec9b0",
    warning: "#d7ba7d",
    error: "#f14c4c",
    ink2: "#a9b1bb",
    muted: "#7b8591",
    grid: "#2a323c",
    border: "rgba(212,216,222,0.12)",
  },
  light: {
    primary: "#008a94",
    secondary: "#1f7a68",
    accent: "#8f4d8a",
    foreground: "#20262c",
    background: "#f4f6f8",
    surface: "#ffffff",
    panel: "#e8ecf0",
    success: "#1f7a68",
    warning: "#8a6d1f",
    error: "#c23434",
    ink2: "#4a545e",
    muted: "#6b7580",
    grid: "#d9dee3",
    border: "rgba(32,38,44,0.12)",
  },
};

/** The declarations of the first rule whose selector matches. */
function block(css: string, selector: RegExp): Record<string, string> {
  const m = css.match(new RegExp(`${selector.source}\\s*\\{([^}]*)\\}`));
  const out: Record<string, string> = {};
  for (const decl of (m?.[1] ?? "").split(";")) {
    const [k, ...v] = decl.split(":");
    if (k?.trim()) out[k.trim()] = v.join(":").trim();
  }
  return out;
}

describe("tokens.css", () => {
  it.each([
    ["light", /:root/],
    ["dark (the OS preference)", /:root:not\(\[data-theme="light"\]\)/],
    ["dark (chosen)", /:root\[data-theme="dark"\]/],
  ])("states every role for %s", (name, selector) => {
    const mode = name.startsWith("light") ? "light" : "dark";
    const decls = block(tokens, selector);
    expect(decls["color-scheme"]).toBe(mode);
    for (const [variable, role] of Object.entries(CSS_ROLES)) {
      expect(decls[variable]?.replace(/\s/g, ""), `${variable} in ${name}`).toBe(
        TOKENS[mode][role]?.replace(/\s/g, ""),
      );
    }
  });

  it("is stamped with where it was generated from", () => {
    expect(tokens).toMatch(/generated from tools\/fleetcore\/theme\.py/);
    expect(tokens).toMatch(/597934f9/);
  });
});

describe("the role mappings", () => {
  it("map every role into Tailwind, so a class names a role and never a hex", () => {
    for (const variable of Object.keys(CSS_ROLES)) {
      expect(app, variable).toContain(`--color-${variable.slice(2)}: var(${variable});`);
    }
  });

  it("point every role at VS Code's theme inside the webview", () => {
    for (const variable of Object.keys(CSS_ROLES))
      expect(webview, variable).toMatch(new RegExp(`${variable}: var\\(--vscode-`));
  });
});
