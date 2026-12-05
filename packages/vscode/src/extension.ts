/**
 * The githubai extension (`bamr87.githubai`; FR40, plan P0 acceptance 9): three commands and one panel.
 *
 * - `githubai.open` opens (or reveals) the panel: the web UI's webview build, talking to the core in this extension
 *   host over postMessage (bridge.ts). It opens no port.
 * - `githubai.signIn` asks VS Code for a GitHub session with `repo` and `read:org`.
 * - `githubai.refresh` tells the panel to read everything again.
 *
 * The core is made on first use, not at activation, and a change to the editor's GitHub sessions tells the panel.
 */
import * as vscode from "vscode";
import { Bridge } from "./bridge";
import { channelLogger, createHost, type ExtensionHost, type HostOverrides } from "./host";
import { newNonce, panelHtml } from "./webview";

export const VIEW_TYPE = "githubai";
const WEBVIEW_DIR = ["dist", "webview"] as const;

export interface GithubaiApi {
  /** Open or reveal the panel, optionally at an app path. */
  open(route?: string): Promise<vscode.WebviewPanel>;
  /** The open panel, if any. */
  panel(): vscode.WebviewPanel | undefined;
  /** The core, made on first use. */
  host(): Promise<ExtensionHost>;
}

let api: GithubaiApi | undefined;

export function activate(context: vscode.ExtensionContext): GithubaiApi {
  api = activateWith(context);
  return api;
}

export function deactivate(): void {
  api = undefined;
}

/** Activation with the core's GitHub client replaceable (the tests give it the demo recordings). */
export function activateWith(context: vscode.ExtensionContext, overrides: HostOverrides = {}): GithubaiApi {
  const channel = vscode.window.createOutputChannel("githubai", { log: true });
  context.subscriptions.push(channel);
  const log = channelLogger(channel);
  let hostPromise: Promise<ExtensionHost> | undefined;
  const host = () => {
    hostPromise ??= createHost(context, log, overrides);
    return hostPromise;
  };
  let current: { panel: vscode.WebviewPanel; bridge: Bridge } | undefined;

  async function open(route?: string): Promise<vscode.WebviewPanel> {
    if (current) {
      current.panel.reveal();
      return current.panel;
    }
    const core = await host();
    const root = vscode.Uri.joinPath(context.extensionUri, ...WEBVIEW_DIR);
    const panel = vscode.window.createWebviewPanel(VIEW_TYPE, "githubai", vscode.ViewColumn.Active, {
      enableScripts: true,
      enableCommandUris: false,
      enableForms: false,
      localResourceRoots: [root],
      retainContextWhenHidden: false,
    });
    const bridge = new Bridge({
      fetch: (request) => core.fetch(request),
      post: (message) => panel.webview.postMessage(message),
      confirm: async (message, detail) => {
        const yes = "Apply";
        return (await vscode.window.showWarningMessage(message, { modal: true, detail }, yes)) === yes;
      },
      openExternal: async (url) => vscode.env.openExternal(vscode.Uri.parse(url, true)),
      copy: async (text) => {
        await vscode.env.clipboard.writeText(text);
        return true;
      },
      log,
    });
    current = { panel, bridge };
    panel.webview.html = panelHtml({
      cspSource: panel.webview.cspSource,
      nonce: newNonce(),
      base: panel.webview.asWebviewUri(root).toString(),
      route,
    });
    panel.webview.onDidReceiveMessage(
      (message: unknown) => void bridge.receive(message),
      undefined,
      context.subscriptions,
    );
    panel.onDidDispose(
      () => {
        if (current?.panel === panel) current = undefined;
      },
      undefined,
      context.subscriptions,
    );
    if (!(await core.hasSession())) {
      void vscode.window
        .showInformationMessage("githubai reads GitHub with your VS Code GitHub session.", "Sign in to GitHub")
        .then((choice) => (choice ? vscode.commands.executeCommand("githubai.signIn") : undefined));
    }
    return panel;
  }

  context.subscriptions.push(
    vscode.commands.registerCommand("githubai.open", (route?: unknown) =>
      open(typeof route === "string" ? route : undefined),
    ),
    vscode.commands.registerCommand("githubai.signIn", async () => {
      const ok = await (await host()).signIn();
      if (ok) current?.bridge.event("session-changed");
      return ok;
    }),
    vscode.commands.registerCommand("githubai.refresh", () => current?.bridge.event("refresh")),
    vscode.authentication.onDidChangeSessions((e) => {
      if (e.provider.id === "github") current?.bridge.event("session-changed");
    }),
  );

  return { open, panel: () => current?.panel, host };
}
