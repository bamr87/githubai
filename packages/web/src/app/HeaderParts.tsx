// The facts the header states about where you are working, each a link to the page that acts on it (the hub's
// Shell.tsx chips): the workspace, the account githubai acts as, the GitHub rate limit, the mode; plus the theme
// toggle and the refresh. On a phone the same pieces sit stacked at the foot of the sidebar.

import { useQueryClient } from "@tanstack/react-query";
import { Moon, RefreshCw, Sun, UserRound } from "lucide-react";
import { useId } from "react";
import { Link } from "react-router";
import { useSession } from "../api/hooks";
import type { Session } from "../api/types";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { NativeSelect } from "../components/ui/native-select";
import { fmt } from "../lib/format";
import { cn } from "../lib/utils";
import { to } from "./links";
import { themeHost, toggleTheme, useResolvedTheme } from "./theme";
import { useWorkspace } from "./workspace";

/** The tone of what is left of a rate limit: critical under a tenth, a warning under a quarter. */
export function rateTone(rate: Session["rate"]): "good" | "warn" | "crit" | null {
  if (!rate?.limit) return null;
  const left = rate.remaining / rate.limit;
  return left < 0.1 ? "crit" : left < 0.25 ? "warn" : "good";
}

export function WorkspaceSwitcher({ className }: { className?: string }) {
  const { workspace, list, note, setWorkspace } = useWorkspace();
  const id = useId();
  if (!list.length && !workspace) return null;
  return (
    <div className={cn("flex min-w-0 items-center gap-1.5", className)}>
      <label htmlFor={id} className="sr-only">
        Workspace
      </label>
      <NativeSelect
        id={id}
        value={workspace ?? ""}
        onChange={(e) => setWorkspace(e.currentTarget.value)}
        className="w-full sm:w-auto sm:max-w-56"
        title={`The account or organization every list, queue and plan is scoped to${note ? `. ${note}` : ""}`}
        aria-describedby={note ? `${id}-note` : undefined}
      >
        {/* A deep-linked workspace the list does not name is still shown as the one in use. */}
        {workspace && !list.some((w) => w.id === workspace) ? <option value={workspace}>{workspace}</option> : null}
        {list.map((w) => (
          <option key={w.id} value={w.id}>
            {w.kind === "user" ? `${w.login} (you)` : w.name && w.name !== w.login ? `${w.login} · ${w.name}` : w.login}
          </option>
        ))}
      </NativeSelect>
      {note ? (
        <span id={`${id}-note`} className="sr-only">
          {note}
        </span>
      ) : null}
    </div>
  );
}

export function LoginChip({ compact }: { compact?: boolean }) {
  const session = useSession();
  const s = session.data;
  if (!s) return null;
  if (!s.connected) {
    return (
      <Button asChild size="sm" variant="outline">
        <Link to={to.home()}>{s.capabilities.connect ? "Connect" : "Not signed in"}</Link>
      </Button>
    );
  }
  return (
    <Link
      to={to.home()}
      className="inline-flex min-w-0 items-center gap-2 rounded-md px-1.5 py-1 text-sm hover:bg-panel"
      title={`Acting on GitHub as ${s.login}${s.token.source ? `, with the token from ${s.token.source}` : ""}`}
    >
      {s.avatar_url ? (
        <img src={s.avatar_url} alt="" width={24} height={24} className="size-6 shrink-0 rounded-full" />
      ) : (
        <UserRound className="size-5 shrink-0" aria-hidden="true" />
      )}
      <span className={cn("truncate", compact && "sr-only")}>{s.login}</span>
    </Link>
  );
}

export function RateChip() {
  const s = useSession().data;
  const rate = s?.rate;
  if (!rate) return null;
  const tone = rateTone(rate);
  const reset = new Date(rate.reset * 1000);
  const at = Number.isNaN(reset.getTime())
    ? ""
    : reset.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  return (
    <Link
      to={to.home()}
      className="inline-flex"
      title={`GitHub ${rate.resource} rate limit: ${fmt(rate.remaining)} of ${fmt(rate.limit)} left${at ? `, resets at ${at}` : ""}`}
    >
      <Badge variant={tone === "crit" ? "crit" : tone === "warn" ? "warn" : "outline"}>
        <span className="sr-only">GitHub rate limit:</span>
        {fmt(rate.remaining)}/{fmt(rate.limit)}
      </Badge>
    </Link>
  );
}

export function ModeChip() {
  const s = useSession().data;
  if (!s || s.mode === "local") return null;
  const label = s.mode === "demo" ? "demo data" : s.mode === "byot" ? "your token" : "VS Code";
  const title =
    s.mode === "demo"
      ? "Demo mode: a fictional organization from recorded fixtures, no token and no network"
      : s.mode === "byot"
        ? "Bring-your-own-token mode: this tab acts with the token you gave it, kept in this tab only"
        : "Running inside VS Code on the editor's GitHub session";
  return (
    <Badge variant="info" title={title}>
      {label}
    </Badge>
  );
}

export function ThemeToggle() {
  const theme = useResolvedTheme();
  if (themeHost() === "vscode") return null;
  const next = theme === "dark" ? "light" : "dark";
  return (
    <Button
      variant="ghost"
      size="icon"
      onClick={toggleTheme}
      aria-label={`Use the ${next} theme`}
      title={`Use the ${next} theme`}
    >
      {theme === "dark" ? <Sun aria-hidden="true" /> : <Moon aria-hidden="true" />}
    </Button>
  );
}

export function RefreshButton() {
  const qc = useQueryClient();
  return (
    <Button
      variant="ghost"
      size="icon"
      onClick={() => void qc.invalidateQueries()}
      aria-label="Re-read every document (r)"
      title="Re-read every document (r)"
    >
      <RefreshCw aria-hidden="true" />
    </Button>
  );
}
