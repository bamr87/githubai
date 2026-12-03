/**
 * The `githubai` command (FR42): `serve`, `doctor`, `version` in P0, parsed with `node:util` parseArgs (strict, so
 * a typo is refused rather than ignored). Every command takes its environment and output through `MainIo`, so the
 * tests run the same code the bundle does.
 *
 * Exit codes, after the hub's tools/console/ops_cli.py: 0 done; 1 failed (a check, a doctor that is not connected,
 * a server that could not start); 2 a usage error or a configuration `serve` refuses.
 */
import { parseArgs } from "node:util";
import { redact } from "@bamr87/githubai-core";
import { DEFAULT_HOST, DEFAULT_PORT } from "./bind";
import { apiUrlOf } from "./deps";
import { doctorCommand } from "./doctor";
import { type ServeIo, serveCommand } from "./serve";
import { VERSION } from "./version";

export type MainIo = ServeIo;

export const USAGE = `githubai ${VERSION}: GitHub and AI across the SDLC, for any repository or organization.

Usage:
  githubai serve [--demo] [--host ADDR] [--port N] [--mode local|byot|demo] [--data DIR] [--open] [--check]
                 [--api-url URL] [--allowed-host HOST[:PORT]]... [--verbose]
  githubai doctor [--demo] [--json]
  githubai version [--json]

serve      the core and the web UI. On 127.0.0.1 (the default) it acts with your own GitHub token (GH_TOKEN,
           GITHUB_TOKEN or \`gh auth token\`) and prints an address carrying a one-time key. On a network address
           it runs in bring-your-own-token mode, or in local mode only behind GITHUBAI_ACCESS_KEY, and answers only
           the Host names it prints: add a server's or a proxy's name with --allowed-host.
             --demo            the fictional acme organization: no token, no network
             --host ADDR       the address to listen on (default ${DEFAULT_HOST})
             --port N          the port (default ${DEFAULT_PORT}; 0 for any free port)
             --mode MODE       local, byot or demo (default: local on loopback, byot on a network address)
             --data DIR        keep the audit log and server.json in DIR (0600, no credential); default memory only
             --open            open the address in the browser
             --check           start, read /health, the API and the page, stop; exit 0 or 1
             --api-url URL     a GitHub Enterprise Server, https (or GITHUBAI_API_URL); its token comes from
                               GH_ENTERPRISE_TOKEN, GITHUB_ENTERPRISE_TOKEN or \`gh auth token --hostname\`
             --allowed-host H  another Host name to answer, host or host:port (repeatable; or
                               GITHUBAI_ALLOWED_HOSTS, comma-separated)
             --verbose         log every request (JSON lines on stderr)
doctor     the runtime, mode, token source and kind, scopes, rate limit and data dir; never the token
version    the version

Environment: GH_TOKEN, GITHUB_TOKEN (github.com only), GH_ENTERPRISE_TOKEN, GITHUB_ENTERPRISE_TOKEN (--api-url),
GITHUBAI_ACCESS_KEY, GITHUBAI_API_URL, GITHUBAI_ALLOWED_HOSTS.
`;

class UsageError extends Error {}

function portOf(raw: string | undefined): number {
  if (raw === undefined) return DEFAULT_PORT;
  if (!/^\d{1,5}$/.test(raw.trim()) || Number(raw) > 65535) {
    throw new UsageError(`--port must be a number from 0 to 65535, not "${raw.slice(0, 16)}"`);
  }
  return Number(raw);
}

function apiUrl(flag: string | undefined, io: MainIo): string | undefined {
  try {
    return apiUrlOf(flag, io.env);
  } catch (error) {
    throw new UsageError(`--api-url: ${(error as Error).message}`);
  }
}

async function serve(args: string[], io: MainIo): Promise<number> {
  const { values } = parseArgs({
    args,
    strict: true,
    allowPositionals: false,
    options: {
      host: { type: "string" },
      port: { type: "string" },
      mode: { type: "string" },
      demo: { type: "boolean" },
      open: { type: "boolean" },
      data: { type: "string" },
      check: { type: "boolean" },
      "api-url": { type: "string" },
      "allowed-host": { type: "string", multiple: true },
      // The earlier spelling, kept so a script written against it still starts.
      "allow-host": { type: "string", multiple: true },
      verbose: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) {
    io.stdout(USAGE);
    return 0;
  }
  return serveCommand(
    {
      host: values.host,
      port: portOf(values.port),
      mode: values.mode,
      demo: values.demo,
      open: values.open,
      data: values.data,
      check: values.check,
      apiUrl: apiUrl(values["api-url"], io),
      allowHosts: [...(values["allowed-host"] ?? []), ...(values["allow-host"] ?? [])],
      verbose: values.verbose,
    },
    io,
  );
}

async function doctor(args: string[], io: MainIo): Promise<number> {
  const { values } = parseArgs({
    args,
    strict: true,
    allowPositionals: false,
    options: {
      demo: { type: "boolean" },
      json: { type: "boolean" },
      data: { type: "string" },
      "api-url": { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) {
    io.stdout(USAGE);
    return 0;
  }
  return doctorCommand(
    { demo: values.demo, json: values.json, data: values.data, apiUrl: apiUrl(values["api-url"], io) },
    io,
  );
}

function version(args: string[], io: MainIo): number {
  const { values } = parseArgs({ args, strict: true, allowPositionals: false, options: { json: { type: "boolean" } } });
  if (values.json) {
    io.stdout(
      `${JSON.stringify({ name: "githubai", version: VERSION, node: process.versions.node, platform: process.platform, arch: process.arch })}\n`,
    );
  } else {
    io.stdout(`githubai ${VERSION}\n`);
  }
  return 0;
}

/** The process's own environment and output. */
export function processIo(): MainIo {
  return {
    env: process.env,
    stdout: (text) => void process.stdout.write(text),
    stderr: (text) => void process.stderr.write(text),
  };
}

/** Run one command line; resolves to the exit code. */
export async function main(argv: readonly string[], io: MainIo = processIo()): Promise<number> {
  const [command, ...rest] = argv;
  try {
    switch (command) {
      case "serve":
        return await serve(rest, io);
      case "doctor":
        return await doctor(rest, io);
      case "version":
        return version(rest, io);
      case "--version":
      case "-v":
        return version([], io);
      case undefined:
      case "help":
      case "--help":
      case "-h":
        io.stdout(USAGE);
        return command === undefined ? 2 : 0;
      default:
        throw new UsageError(`unknown command "${command.slice(0, 32)}"`);
    }
  } catch (error) {
    const code = String((error as { code?: unknown } | null)?.code ?? "");
    if (!(error instanceof UsageError) && !code.startsWith("ERR_PARSE_ARGS")) throw error;
    // parseArgs quotes what was typed: a token pasted as an argument is redacted, never echoed.
    io.stderr(`githubai: ${redact((error as Error).message)}\nRun \`githubai --help\` for the commands and flags.\n`);
    return 2;
  }
}
