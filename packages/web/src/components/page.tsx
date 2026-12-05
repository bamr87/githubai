// The pieces every page is built from (the hub's components/ui.tsx on the toolkit): a header that names the page,
// a section, a banner, a link that leaves the app, monospace text, the loading and error states of one query, and
// the line that says a list was cut short (a truncated list is never shown as complete, NFR6).
import type { UseQueryResult } from "@tanstack/react-query";
import { ExternalLink, LoaderCircle } from "lucide-react";
import type { MouseEvent, ReactNode } from "react";
import { Link } from "react-router";
import { usePageTitle } from "../app/pageTitle";
import { cn } from "../lib/utils";
import { platform } from "../platform";
import type { Tone } from "./Status";
import { Button } from "./ui/button";

export interface Crumb {
  label: ReactNode;
  to?: string;
}

export function PageHeader({
  title,
  description,
  crumbs,
  actions,
  badges,
}: {
  title: ReactNode;
  description?: ReactNode;
  crumbs?: Crumb[];
  actions?: ReactNode;
  badges?: ReactNode;
}) {
  usePageTitle(typeof title === "string" ? title : undefined);
  return (
    <div className="mb-5 flex flex-col gap-1.5">
      {crumbs?.length ? (
        <nav aria-label="Breadcrumb">
          <ol className="flex flex-wrap items-center gap-1.5 text-ink-2 text-sm">
            {crumbs.map((c, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: crumbs are positional
              <li key={i} className="flex items-center gap-1.5">
                {i > 0 ? <span aria-hidden="true">/</span> : null}
                {c.to ? (
                  <Link to={c.to} className="link">
                    {c.label}
                  </Link>
                ) : (
                  <span aria-current="page">{c.label}</span>
                )}
              </li>
            ))}
          </ol>
        </nav>
      ) : null}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <h1 className="min-w-0 break-words font-semibold text-[22px] leading-tight">{title}</h1>
          {badges}
        </div>
        {actions ? <div className="flex flex-wrap gap-2">{actions}</div> : null}
      </div>
      {description ? <div className="max-w-[900px] text-ink-2 text-sm">{description}</div> : null}
    </div>
  );
}

export function Section({
  title,
  description,
  actions,
  children,
  className,
}: {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={cn("mt-7", className)}>
      <div className="mb-2 flex flex-wrap items-end justify-between gap-2">
        <h2 className="font-semibold text-[15px]">{title}</h2>
        {actions ? <div className="flex flex-wrap gap-2">{actions}</div> : null}
      </div>
      {description ? <div className="mb-3 max-w-[900px] text-ink-2 text-sm">{description}</div> : null}
      {children}
    </section>
  );
}

const BANNER_EDGE: Record<Tone, string> = {
  good: "border-l-good",
  warn: "border-l-warning",
  crit: "border-l-critical",
  info: "border-l-accent",
};

export function Banner({ tone, title, children }: { tone: Tone; title?: ReactNode; children?: ReactNode }) {
  return (
    <div
      role={tone === "crit" ? "alert" : "status"}
      data-tone={tone}
      className={cn("my-3 rounded-md border border-grid border-l-4 bg-surface px-4 py-3 text-sm", BANNER_EDGE[tone])}
    >
      {title ? <div className="mb-0.5 font-semibold">{title}</div> : null}
      {children ? <div className="text-ink">{children}</div> : null}
    </div>
  );
}

/** A link that leaves githubai: a new tab in a browser, the host's openExternal in VS Code. */
export function External({
  href,
  children,
  className,
}: {
  href?: string | null;
  children: ReactNode;
  className?: string;
}) {
  if (!href) return <>{children}</>;
  const onClick = (e: MouseEvent<HTMLAnchorElement>) => {
    if (platform().kind !== "vscode") return;
    e.preventDefault();
    void platform().openExternal(href);
  };
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      onClick={onClick}
      className={cn("link inline-flex items-center gap-1", className)}
    >
      {children}
      <ExternalLink className="size-3 shrink-0" aria-hidden="true" />
      <span className="sr-only">(opens outside githubai)</span>
    </a>
  );
}

export function Mono({ children, dim, className }: { children: ReactNode; dim?: boolean; className?: string }) {
  return <span className={cn("break-all font-mono text-[12.5px]", dim && "text-ink-2", className)}>{children}</span>;
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="py-2 text-ink-2 text-sm">{children}</p>;
}

export function Spinner({ label }: { label?: string }) {
  return (
    <span className="inline-flex items-center gap-2 text-ink-2 text-sm">
      <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
      {label ?? "loading…"}
    </span>
  );
}

/** Says that a list holds fewer than exist, so it is never read as complete (NFR6), and why, when the core said. */
export function Truncated({
  list,
  what,
}: {
  list: { items: unknown[]; truncated: boolean; total_count?: number; warnings?: string[] };
  what: string;
}) {
  if (!list.truncated) return null;
  const total = list.total_count;
  return (
    <Banner tone="warn" title={`Not every ${what} is shown`}>
      {list.warnings?.length
        ? list.warnings.join(" ")
        : total !== undefined
          ? `${list.items.length} of ${total} were read; the rest were left unread to stay within GitHub's limits.`
          : `The first ${list.items.length} were read; more exist and were left unread to stay within GitHub's limits.`}
    </Banner>
  );
}

/**
 * A refusal because the token is not authorized for an organization's SAML single sign-on: who to authorize it for,
 * and GitHub's own link to do it (the core keeps the link only when it is on the GitHub web host).
 */
export function SsoRefusal({
  error,
}: {
  error: { message: string; sso?: { url: string | null; organization: string | null } | null };
}) {
  const org = error.sso?.organization;
  return (
    <Banner tone="warn" title={org ? `Authorize this token for ${org}` : "Authorize this token for single sign-on"}>
      <div className="flex flex-col gap-1">
        <span>
          {org ?? "This organization"} uses SAML single sign-on, and GitHub answers nothing about it until the token is
          authorized there. Authorize it on GitHub, then try again.
        </span>
        {error.sso?.url ? <External href={error.sso.url}>Authorize on GitHub</External> : null}
      </div>
    </Banner>
  );
}

function Retry({ q }: { q: UseQueryResult<unknown> }) {
  return (
    <Button size="xs" variant="outline" disabled={q.isFetching} onClick={() => void q.refetch()}>
      {q.isFetching ? "Trying…" : "Try again"}
    </Button>
  );
}

/** Loading and error states for one query; renders children whenever there is data. */
export function Load<T>({
  q,
  children,
  rows = 4,
}: {
  q: UseQueryResult<T>;
  children: (data: T) => ReactNode;
  rows?: number;
}) {
  if (q.data === undefined) {
    if (q.isError) {
      const status = (q.error as { status?: number }).status;
      const sso = q.error as {
        code?: string | null;
        message: string;
        sso?: { url: string | null; organization: string | null } | null;
      };
      if (sso.code === "sso_required") {
        return (
          <div className="flex flex-col gap-1">
            <SsoRefusal error={sso} />
            <div>
              <Retry q={q} />
            </div>
          </div>
        );
      }
      const missing = status === 404;
      return (
        <Banner tone={missing ? "warn" : "crit"} title={missing ? "Not found" : "Could not load"}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>{(q.error as Error).message}</span>
            {missing ? null : <Retry q={q} />}
          </div>
        </Banner>
      );
    }
    if (q.isPending && q.fetchStatus === "idle") return null;
    return (
      <div role="status" aria-busy="true" aria-label="Loading" className="flex flex-col gap-2">
        {Array.from({ length: rows }, (_, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: placeholders have no identity
          <div key={i} className="h-7 animate-pulse rounded-md bg-panel" />
        ))}
      </div>
    );
  }
  // A failed refresh does not take away what was already on the page.
  return (
    <>
      {q.isError ? (
        <Banner tone="warn" title="Showing the last answer">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>Refreshing this failed: {(q.error as Error).message}</span>
            <Retry q={q} />
          </div>
        </Banner>
      ) : null}
      {children(q.data)}
    </>
  );
}
