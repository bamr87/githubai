// Home: who githubai acts as on GitHub, and with what (FR2): the account, where the token came from and what kind it
// is, its scopes, the rate limit left, the mode, and where state is kept; never the token itself. In
// bring-your-own-token mode it is also where a tab connects: the token is typed here, kept in this tab's
// sessionStorage only, and sent to this core as a bearer with each request (FR1). Ported from the hub's
// pages/Connect.tsx GitHub card and github/ConnectPanel.tsx status, without the OAuth App (P1's device flow).

import { useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useId, useState } from "react";
import { getTransport } from "../api/client";
import { useSession } from "../api/hooks";
import type { HttpTransport } from "../api/transport";
import type { Session } from "../api/types";
import { rateTone } from "../app/HeaderParts";
import { to } from "../app/links";
import { useWorkspace } from "../app/workspace";
import { Banner, External, Load, Mono, PageHeader, Section } from "../components/page";
import { StatTile, Status } from "../components/Status";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { fmt, when } from "../lib/format";

const SOURCE: Record<string, string> = {
  GH_TOKEN: "GH_TOKEN in githubai's environment",
  GITHUB_TOKEN: "GITHUB_TOKEN in githubai's environment",
  gh: "the gh CLI's stored login",
  vscode: "VS Code's GitHub sign-in",
  request: "the token this tab gave it",
  demo: "none: demo fixtures",
};

const MODE: Record<Session["mode"], { label: string; says: string }> = {
  local: { label: "Local", says: "On this machine, with your own token; the page needs the key from the launch link." },
  byot: { label: "Bring your own token", says: "Each tab brings its own GitHub token; the server keeps none." },
  demo: { label: "Demo", says: "A fictional organization from recorded fixtures: no token and no network." },
  vscode: { label: "VS Code", says: "Inside the editor, on its GitHub session; confirms are VS Code's own modal." },
};

const KIND: Record<string, string> = {
  classic: "classic personal access token",
  "fine-grained": "fine-grained personal access token",
  oauth: "OAuth token",
  "app-user": "GitHub App user token",
  installation: "GitHub App installation token",
  unknown: "a token of a kind githubai does not recognize",
};

function ConnectForm({ session }: { session: Session }) {
  const id = useId();
  const help = useId();
  const qc = useQueryClient();
  const [value, setValue] = useState("");
  const transport = getTransport();
  if (transport.kind !== "http") return null;
  const http = transport as HttpTransport;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!value.trim()) return;
    http.setGithubToken(value);
    setValue("");
    void qc.invalidateQueries();
  };
  return (
    <section className="max-w-2xl rounded-lg border border-grid bg-surface p-4" aria-labelledby={`${id}-h`}>
      <h2 id={`${id}-h`} className="mb-1 font-semibold text-[15px]">
        Connect this tab to GitHub
      </h2>
      <p className="mb-3 text-ink-2 text-sm" id={help}>
        Paste a GitHub token. A fine-grained token limited to the repositories you want is best: githubai can do only
        what it allows. The token stays in this tab (sessionStorage), goes to this server with each request, and is
        never stored there; closing the tab forgets it.
      </p>
      {session.error ? (
        <Banner tone="crit" title="GitHub refused the token">
          {session.error}
        </Banner>
      ) : null}
      <form onSubmit={submit} className="flex flex-wrap items-end gap-2">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <label htmlFor={id} className="font-medium text-sm">
            GitHub token
          </label>
          <Input
            id={id}
            type="password"
            autoComplete="off"
            spellCheck={false}
            aria-describedby={help}
            value={value}
            onChange={(e) => setValue(e.currentTarget.value)}
            placeholder="github_pat_…"
          />
        </div>
        <Button type="submit" disabled={!value.trim()}>
          Connect
        </Button>
      </form>
      <p className="mt-2 text-ink-2 text-xs">
        Make one at{" "}
        <External href={`${session.github.web_url}/settings/personal-access-tokens/new`}>
          GitHub's token settings
        </External>
        .
      </p>
    </section>
  );
}

function NotConnected({ session }: { session: Session }) {
  if (session.capabilities.connect) return <ConnectForm session={session} />;
  if (session.mode === "vscode") {
    return (
      <Banner tone="info" title="Sign in to GitHub in VS Code">
        Run <b>githubai: Sign in to GitHub</b> from the command palette. githubai uses the editor's own GitHub session.
      </Banner>
    );
  }
  return (
    <Banner
      tone={session.error ? "crit" : "info"}
      title={session.error ? "GitHub refused the token" : "githubai has no GitHub token"}
    >
      <p className="mb-1">
        {session.error ?? "githubai looks for GH_TOKEN, then GITHUB_TOKEN, then the gh CLI's login."}
      </p>
      <p>
        Sign in with <Mono>gh auth login</Mono> or set <Mono>GH_TOKEN</Mono>, then start <Mono>githubai serve</Mono>{" "}
        again. Check what it finds with <Mono>githubai doctor</Mono>.
      </p>
    </Banner>
  );
}

function Connected({ session }: { session: Session }) {
  const qc = useQueryClient();
  const { workspace, list, setWorkspace } = useWorkspace();
  const transport = getTransport();
  const byot = session.mode === "byot" && transport.kind === "http" && (transport as HttpTransport).hasGithubToken();
  const rate = session.rate;
  const tone = rateTone(rate);
  const scopes = session.token.scopes;
  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-3 rounded-lg border border-grid bg-surface p-4">
        {session.avatar_url ? (
          <img src={session.avatar_url} alt="" width={48} height={48} className="size-12 rounded-full" />
        ) : null}
        <div className="flex min-w-0 flex-col">
          <span className="font-semibold text-lg">{session.name ?? session.login}</span>
          <span className="text-ink-2 text-sm">
            Acting on GitHub as <Mono>{session.login}</Mono>
          </span>
        </div>
        <span className="flex-1" />
        <Status tone="good">connected</Status>
        {byot ? (
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              (transport as HttpTransport).setGithubToken(null);
              void qc.invalidateQueries();
            }}
          >
            Forget this tab's token
          </Button>
        ) : null}
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatTile label="Mode" value={MODE[session.mode].label} sub={MODE[session.mode].says} />
        <StatTile
          label="Token"
          value={session.token.kind ? (KIND[session.token.kind] ?? session.token.kind) : "—"}
          sub={`From ${session.token.source ? (SOURCE[session.token.source] ?? session.token.source) : "nowhere"}. The value is never shown.`}
        />
        <StatTile
          label="Rate limit left"
          value={rate ? `${fmt(rate.remaining)} / ${fmt(rate.limit)}` : "—"}
          tone={tone === "crit" ? "crit" : undefined}
          sub={rate ? `${rate.resource}; resets ${when(new Date(rate.reset * 1000).toISOString())}` : "Not read yet"}
        />
        <StatTile
          label="State kept in"
          value={session.data_dir ? <Mono>{session.data_dir}</Mono> : "memory only"}
          sub="Plans and the audit log"
        />
      </div>
      <Section
        title="Scopes"
        description="What the token lets githubai do. A fine-grained token states its permissions per repository instead."
      >
        {scopes.length ? (
          <div className="flex flex-wrap gap-1.5">
            {scopes.map((s) => (
              <Badge key={s} variant="outline">
                {s}
              </Badge>
            ))}
          </div>
        ) : (
          <p className="text-ink-2 text-sm">
            No OAuth scopes reported
            {session.token.kind === "fine-grained" ? ": this token's permissions are per repository" : ""}.
          </p>
        )}
      </Section>
      <Section
        title="Workspaces"
        description="Your account and every organization this token can see. Every list, queue and plan is scoped to one."
      >
        <ul className="flex flex-wrap gap-2">
          {list.map((w) => (
            <li key={w.id}>
              <Button
                size="sm"
                variant={w.id === workspace ? "default" : "outline"}
                aria-pressed={w.id === workspace}
                onClick={() => setWorkspace(w.id)}
              >
                {w.login}
                <span className="text-xs opacity-80">{w.kind === "user" ? "you" : (w.role ?? "org")}</span>
              </Button>
            </li>
          ))}
        </ul>
      </Section>
      <Section title="Go to">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <StatTile
            label="Repositories"
            value={workspace ?? "—"}
            sub="with your permission on each"
            href={to.repos()}
          />
          <StatTile label="PR queue" value="Open pull requests" sub="who moves each next" href={to.prs()} />
          <StatTile label="Audit" value="Every write" sub="who confirmed it, and how it went" href={to.audit()} />
        </div>
      </Section>
      <p className="mt-6 text-ink-2 text-xs">
        GitHub at <Mono>{session.github.api_url}</Mono> · githubai {session.version}
      </p>
    </>
  );
}

export function Home() {
  const session = useSession();
  return (
    <>
      <PageHeader
        title="Home"
        description="Who githubai acts as on GitHub, with which token and how much of the rate limit is left. Every write is a plan you see first and confirm."
      />
      <Load q={session}>{(s) => (s.connected ? <Connected session={s} /> : <NotConnected session={s} />)}</Load>
    </>
  );
}
