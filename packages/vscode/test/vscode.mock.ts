/**
 * A stand-in for the `vscode` module (vitest.config.ts aliases `vscode` here): just the API the extension uses,
 * recording what it is asked, with the answers each test sets in `mock`. The real editor runs these paths in P1's
 * @vscode/test-electron suite.
 */
import { join } from "node:path";

type Listener<T> = (value: T) => unknown;

export class Disposable {
  constructor(private readonly fn: () => void = () => undefined) {}
  static from(...items: { dispose(): unknown }[]): Disposable {
    return new Disposable(() => {
      for (const i of items) i.dispose();
    });
  }
  dispose(): void {
    this.fn();
  }
}

export class Uri {
  private constructor(
    readonly scheme: string,
    readonly authority: string,
    readonly path: string,
    readonly query = "",
    readonly fragment = "",
  ) {}
  static file(path: string): Uri {
    return new Uri("file", "", path.replace(/\\/g, "/"));
  }
  static parse(value: string, _strict?: boolean): Uri {
    const u = new URL(value);
    return new Uri(u.protocol.replace(/:$/, ""), u.host, u.pathname, u.search.replace(/^\?/, ""), u.hash.slice(1));
  }
  static joinPath(base: Uri, ...parts: string[]): Uri {
    return new Uri(base.scheme, base.authority, join(base.path, ...parts).replace(/\\/g, "/"));
  }
  get fsPath(): string {
    return this.path;
  }
  toString(): string {
    const q = this.query ? `?${this.query}` : "";
    const f = this.fragment ? `#${this.fragment}` : "";
    return `${this.scheme}://${this.authority}${this.path}${q}${f}`;
  }
}

export enum ViewColumn {
  Active = -1,
  Beside = -2,
  One = 1,
}

export interface AuthenticationSession {
  id: string;
  accessToken: string;
  account: { id: string; label: string };
  scopes: readonly string[];
}

/** One webview panel, as the tests see it. */
export class MockPanel {
  readonly posted: unknown[] = [];
  readonly receivers: Listener<unknown>[] = [];
  readonly disposers: Listener<void>[] = [];
  revealed = 0;
  disposed = false;
  readonly webview = {
    html: "",
    cspSource: "https://mock.vscode-cdn.net",
    asWebviewUri: (uri: Uri) => Uri.parse(`https://file+.vscode-resource.vscode-cdn.net${uri.path}`),
    postMessage: async (message: unknown) => {
      // What crosses to the webview is structured-cloned: keep a copy, as the webview would get.
      this.posted.push(structuredClone(message));
      return true;
    },
    onDidReceiveMessage: (listener: Listener<unknown>, _this?: unknown, subs?: { dispose(): unknown }[]) => {
      this.receivers.push(listener);
      const d = new Disposable();
      subs?.push(d);
      return d;
    },
  };
  constructor(
    readonly viewType: string,
    public title: string,
    readonly showOptions: unknown,
    readonly options: Record<string, unknown>,
  ) {}
  reveal(): void {
    this.revealed += 1;
  }
  onDidDispose(listener: Listener<void>, _this?: unknown, subs?: { dispose(): unknown }[]): Disposable {
    this.disposers.push(listener);
    const d = new Disposable();
    subs?.push(d);
    return d;
  }
  dispose(): void {
    this.disposed = true;
    for (const l of this.disposers) l();
  }
  /** The webview posts a message to the extension. */
  send(message: unknown): void {
    for (const r of this.receivers) r(structuredClone(message));
  }
}

/** What the tests set and read. */
export const mock = {
  panels: [] as MockPanel[],
  commands: new Map<string, (...args: unknown[]) => unknown>(),
  /** The session getSession answers; null for none. */
  session: null as AuthenticationSession | null,
  sessionCalls: [] as { provider: string; scopes: readonly string[]; options: Record<string, unknown> | undefined }[],
  /** What the modal answers: the button's title, or undefined (dismissed). */
  modalAnswer: undefined as string | undefined,
  warnings: [] as { message: string; options: Record<string, unknown> | undefined; items: string[] }[],
  infos: [] as string[],
  opened: [] as string[],
  clipboard: [] as string[],
  logLines: [] as string[],
  sessionListeners: [] as Listener<{ provider: { id: string } }>[],
  reset(): void {
    this.panels.length = 0;
    this.commands.clear();
    this.session = null;
    this.sessionCalls.length = 0;
    this.modalAnswer = undefined;
    this.warnings.length = 0;
    this.infos.length = 0;
    this.opened.length = 0;
    this.clipboard.length = 0;
    this.logLines.length = 0;
    this.sessionListeners.length = 0;
  },
};

function logChannel(name: string) {
  const at = (level: string) => (message: string) => void mock.logLines.push(`[${level}] ${name}: ${message}`);
  return {
    name,
    trace: at("trace"),
    debug: at("debug"),
    info: at("info"),
    warn: at("warn"),
    error: at("error"),
    appendLine: at("line"),
    show: () => undefined,
    dispose: () => undefined,
  };
}

export const window = {
  createWebviewPanel(viewType: string, title: string, showOptions: unknown, options: Record<string, unknown>) {
    const panel = new MockPanel(viewType, title, showOptions, options);
    mock.panels.push(panel);
    return panel;
  },
  async showWarningMessage(message: string, options?: Record<string, unknown>, ...items: string[]) {
    mock.warnings.push({ message, options, items });
    return mock.modalAnswer;
  },
  async showInformationMessage(message: string, ..._items: string[]) {
    mock.infos.push(message);
    return undefined;
  },
  createOutputChannel(name: string, _options?: unknown) {
    return logChannel(name);
  },
};

export const commands = {
  registerCommand(id: string, fn: (...args: unknown[]) => unknown): Disposable {
    mock.commands.set(id, fn);
    return new Disposable(() => mock.commands.delete(id));
  },
  async executeCommand(id: string, ...args: unknown[]): Promise<unknown> {
    return mock.commands.get(id)?.(...args);
  },
};

export const authentication = {
  async getSession(provider: string, scopes: readonly string[], options?: Record<string, unknown>) {
    mock.sessionCalls.push({ provider, scopes, options });
    if (!mock.session && options?.createIfNone) {
      throw new Error("User did not consent to login.");
    }
    return mock.session ?? undefined;
  },
  onDidChangeSessions(listener: Listener<{ provider: { id: string } }>): Disposable {
    mock.sessionListeners.push(listener);
    return new Disposable();
  },
};

export const env = {
  async openExternal(uri: Uri): Promise<boolean> {
    mock.opened.push(uri.toString());
    return true;
  },
  clipboard: {
    async writeText(text: string): Promise<void> {
      mock.clipboard.push(text);
    },
  },
};
