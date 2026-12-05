/**
 * `githubai doctor` (FR2, NFR12): what `serve` would act as, read through the same core in-process with no port:
 * the runtime, the mode, the token's source and kind, its scopes, the rate limit and the data directory. The token
 * itself is never printed: the core's session document has no field that could hold it.
 *
 * Ported from the hub's tools/console/github_link.py `status` :372 (a refused token is said, not thrown).
 */
import { resolve } from "node:path";
import { createApp } from "@bamr87/githubai-core";
import { type Session, SessionSchema } from "@bamr87/githubai-engine";
import type { Env, ServeMode } from "./bind";
import { buildHost, type GithubFactory, jsonLogger } from "./deps";
import type { RunGh } from "./tokens";
import { VERSION } from "./version";

export interface DoctorOptions {
  demo?: boolean | undefined;
  apiUrl?: string | undefined;
  data?: string | null | undefined;
  json?: boolean | undefined;
}

export interface DoctorIo {
  env: Env;
  stdout(text: string): void;
  stderr(text: string): void;
  github?: GithubFactory | undefined;
  runGh?: RunGh | undefined;
}

const HOST = "doctor.githubai";

export interface DoctorReport {
  name: "githubai";
  version: string;
  runtime: { node: string; platform: string; arch: string };
  mode: ServeMode;
  session: Session;
}

/** The report, read through the core. */
export async function doctorReport(opts: DoctorOptions, io: DoctorIo): Promise<DoctorReport> {
  const mode: ServeMode = opts.demo ? "demo" : "local";
  // `doctor` reads and writes nothing: the data directory is reported, not created.
  const host = await buildHost({
    mode,
    env: io.env,
    guards: { allowedHosts: [HOST] },
    log: jsonLogger(io.stderr, "silent"),
    apiUrl: opts.apiUrl,
    github: io.github,
    runGh: io.runGh,
    dataDir: opts.data ? resolve(opts.data) : null,
  });
  const app = createApp(host.deps);
  const res = await app.request(`http://${HOST}/api/v1/session`);
  const session = SessionSchema.parse(await res.json());
  return {
    name: "githubai",
    version: VERSION,
    runtime: { node: process.versions.node, platform: process.platform, arch: process.arch },
    mode,
    session,
  };
}

function rateLine(s: Session): string {
  if (!s.rate) return "unknown";
  const reset = new Date(s.rate.reset * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");
  return `${s.rate.remaining} of ${s.rate.limit} left (${s.rate.resource}), resets ${reset}`;
}

/** The report as the lines a person reads. */
export function formatDoctor(r: DoctorReport): string {
  const s = r.session;
  const source = s.token.source === "gh" ? "gh auth token" : s.token.source;
  const rows: [string, string][] = [
    ["runtime", `node ${r.runtime.node} on ${r.runtime.platform} ${r.runtime.arch}`],
    ["mode", r.mode],
    ["github", s.github.api_url],
    ["token", source ? `from ${source}${s.token.kind ? ` (${s.token.kind})` : ""}` : "none"],
    ["login", s.login ? `${s.login}${s.name ? ` (${s.name})` : ""}` : "-"],
    ["scopes", s.token.scopes.length ? s.token.scopes.join(", ") : "-"],
    ["rate", rateLine(s)],
    ["data dir", s.data_dir ?? "none (memory only)"],
    ["status", s.connected ? "ok" : `not connected${s.error ? `: ${s.error}` : ""}`],
  ];
  const width = Math.max(...rows.map(([k]) => k.length));
  return [`githubai ${r.version} doctor`, ...rows.map(([k, v]) => `  ${k.padEnd(width)}  ${v}`), ""].join("\n");
}

/** `githubai doctor`: 0 when connected to GitHub (or the demo), 1 otherwise. */
export async function doctorCommand(opts: DoctorOptions, io: DoctorIo): Promise<number> {
  const report = await doctorReport(opts, io);
  io.stdout(opts.json ? `${JSON.stringify(report, null, 2)}\n` : formatDoctor(report));
  return report.session.connected ? 0 : 1;
}
