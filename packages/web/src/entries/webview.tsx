// The VS Code webview entry: the same app over the postMessage transport. The webview has no network (CSP
// connect-src 'none') and no token: every request goes to the extension host, which runs the core in-process
// (packages/vscode/src/bridge.ts). The roles follow the editor's theme (styles/webview.css), the router is in memory,
// and the page the panel shows survives the panel being hidden through VS Code's webview state.
import "../styles/app.css";
import "../styles/webview.css";
import { StrictMode, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter, useLocation } from "react-router";
import { setTransport } from "../api/client";
import { makeQueryClient } from "../api/hooks";
import { httpTransport, postMessageTransport, vscodePort } from "../api/transport";
import { App } from "../app/App";
import { initTheme } from "../app/theme";
import { browserPlatform, setPlatform } from "../platform";

interface VsCodeApi {
  postMessage(message: unknown): void;
  getState(): unknown;
  setState(state: unknown): void;
}

declare global {
  interface Window {
    acquireVsCodeApi?: () => VsCodeApi;
  }
}

document.documentElement.dataset.host = "vscode";
const vscode = typeof window.acquireVsCodeApi === "function" ? window.acquireVsCodeApi() : null;
const client = makeQueryClient();

if (vscode) {
  const transport = postMessageTransport(vscodePort(vscode));
  setTransport(transport);
  setPlatform(transport.platform);
  transport.onEvent(() => void client.invalidateQueries());
} else {
  // Opened outside VS Code (a preview of the webview build): talk to the core over http instead.
  setTransport(httpTransport());
  setPlatform(browserPlatform());
}
initTheme(vscode ? "vscode" : "browser");

/** Where the panel was, and where the host asked it to open (data-route on #root, set by the extension). */
function startPath(root: HTMLElement): string {
  const saved = (vscode?.getState() as { path?: unknown } | undefined)?.path;
  if (typeof saved === "string" && saved.startsWith("/")) return saved;
  const asked = root.dataset.route;
  return asked?.startsWith("/") ? asked : "/";
}

function RememberPath() {
  const { pathname, search } = useLocation();
  useEffect(() => {
    vscode?.setState({ path: `${pathname}${search}` });
  }, [pathname, search]);
  return null;
}

const root = document.getElementById("root");
if (!root) throw new Error("githubai: the webview has no #root element");
createRoot(root).render(
  <StrictMode>
    <App
      client={client}
      router={(children) => (
        <MemoryRouter initialEntries={[startPath(root)]}>
          <RememberPath />
          {children}
        </MemoryRouter>
      )}
    />
  </StrictMode>,
);
