// What the page can ask of the place it runs in. In a browser tab it opens a URL itself and writes the clipboard
// itself; in the VS Code webview neither works (no window.open, no clipboard permission), so both go to the
// extension host over the bridge, which uses vscode.env.openExternal and vscode.env.clipboard.
//
// `confirm` says who asks the person before a plan is applied (constitution I2): the web dialog
// (components/ConfirmPlan.tsx) in a tab, or the host's native modal in VS Code, where the dialog only previews and
// the host strips any `confirm` the webview sends and asks itself. Nothing here shows a confirm of its own.

export interface Platform {
  readonly kind: "browser" | "vscode";
  /** Who confirms an apply: the web dialog, or the host's native modal at apply time. */
  readonly confirm: "dialog" | "host";
  /** Open an http(s) URL outside the page. Resolves false when it was refused or blocked. */
  openExternal(url: string): Promise<boolean>;
  /** Put text on the clipboard. Resolves false when that was refused. */
  copy(text: string): Promise<boolean>;
}

/** Only web links leave the page: never javascript:, data: or a file. */
export function isWebUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === "https:" || u.protocol === "http:";
  } catch {
    return false;
  }
}

export function browserPlatform(): Platform {
  return {
    kind: "browser",
    confirm: "dialog",
    async openExternal(url) {
      if (!isWebUrl(url)) return false;
      // With noopener the browser returns no handle, so a blocked pop-up cannot be told from an opened one.
      window.open(url, "_blank", "noopener,noreferrer");
      return true;
    },
    async copy(text) {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch {
        return false;
      }
    },
  };
}

let current: Platform | null = null;

/** The platform the entry chose; a browser tab when none was set (tests, the dev server). */
export function platform(): Platform {
  current ??= browserPlatform();
  return current;
}

export function setPlatform(next: Platform | null): void {
  current = next;
}
