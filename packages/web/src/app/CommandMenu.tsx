// One palette for going anywhere and running anything: ':' or ⌘K. The registry's pages, the workspaces, the
// workspace's repositories (read when the palette opens, the same cached document the Repositories page shows, so
// a repository is found without visiting that page first) and the commands. Opened empty, it leads with the pages
// this browser visited last. Ported from the hub's tools/console/web/src/components/CommandCenter.tsx on cmdk.

import { useQueryClient } from "@tanstack/react-query";
import {
  Building2,
  Clock,
  FolderGit2,
  Keyboard,
  LoaderCircle,
  MessageSquare,
  Moon,
  RefreshCw,
  UserRound,
} from "lucide-react";
import { useState } from "react";
import { useNavigate } from "react-router";
import { useRepos } from "../api/hooks";
import { openFeedback } from "../components/Feedback";
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandShortcut,
} from "../components/ui/command";
import { type RecentPage, recentPages } from "../lib/prefs";
import { to } from "./links";
import { keySheet, palette, useToggle } from "./overlays";
import { FLAT } from "./routes";
import { themeHost, toggleTheme } from "./theme";
import { useWorkspace } from "./workspace";

export function CommandMenu() {
  const [open, setOpen] = useToggle(palette);
  const [query, setQuery] = useState("");
  const [recent, setRecent] = useState<RecentPage[]>([]);
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { workspace, list, setWorkspace } = useWorkspace();
  const repoList = useRepos(workspace, open);
  const repos = repoList.data?.items ?? [];

  const onOpenChange = (next: boolean) => {
    if (next) setRecent(recentPages());
    else setQuery("");
    setOpen(next);
  };
  const run = (fn: () => void) => () => {
    onOpenChange(false);
    fn();
  };

  return (
    <CommandDialog open={open} onOpenChange={onOpenChange}>
      <CommandInput
        placeholder="Go to a page, a repository or a workspace, or run a command…"
        value={query}
        onValueChange={setQuery}
        aria-label="Search pages, repositories, workspaces and commands"
      />
      <CommandList>
        <CommandEmpty>Nothing matches.</CommandEmpty>
        {/* Only with nothing typed: a query finds these pages under their own groups. */}
        {!query.trim() && recent.length ? (
          <CommandGroup heading="Recent">
            {recent.map((r) => (
              <CommandItem
                key={`recent:${r.path}`}
                value={`recent ${r.label} ${r.path}`}
                onSelect={run(() => navigate(r.path))}
              >
                <Clock aria-hidden="true" />
                <span className="truncate">{r.label}</span>
                <span className="ml-auto truncate text-ink-2 text-xs">{r.path}</span>
              </CommandItem>
            ))}
          </CommandGroup>
        ) : null}
        <CommandGroup heading="Go to">
          {FLAT.map((r) => (
            <CommandItem
              key={`page:${r.id}`}
              value={`page ${r.label} ${r.hint}`}
              onSelect={run(() => navigate(r.path))}
            >
              <r.icon aria-hidden="true" />
              <span>{r.label}</span>
              <span className="hidden truncate text-ink-2 text-xs sm:inline">{r.hint}</span>
            </CommandItem>
          ))}
        </CommandGroup>
        {list.length ? (
          <CommandGroup heading="Workspaces">
            {list.map((w) => (
              <CommandItem
                key={`ws:${w.id}`}
                value={`workspace ${w.login} ${w.name ?? ""}`}
                onSelect={run(() => setWorkspace(w.id))}
              >
                {w.kind === "org" ? <Building2 aria-hidden="true" /> : <UserRound aria-hidden="true" />}
                <span>Switch to {w.login}</span>
                {w.id === workspace ? <span className="ml-auto text-ink-2 text-xs">current</span> : null}
              </CommandItem>
            ))}
          </CommandGroup>
        ) : null}
        {workspace && repoList.isFetching && !repos.length ? (
          <CommandGroup heading="Repositories">
            <CommandItem forceMount disabled value="loading repositories">
              <LoaderCircle className="animate-spin" aria-hidden="true" />
              <span>Reading the repositories…</span>
            </CommandItem>
          </CommandGroup>
        ) : null}
        {repos.length ? (
          <CommandGroup heading="Repositories">
            {repos.map((r) => (
              <CommandItem
                key={`repo:${r.full_name}`}
                value={`repo ${r.full_name} ${r.description ?? ""} ${r.language ?? ""}`}
                onSelect={run(() => navigate(to.repo(r.full_name)))}
              >
                <FolderGit2 aria-hidden="true" />
                <span className="truncate font-mono text-[13px]">{r.full_name}</span>
              </CommandItem>
            ))}
          </CommandGroup>
        ) : null}
        <CommandGroup heading="Commands">
          <CommandItem value="command refresh re-read every document" onSelect={run(() => void qc.invalidateQueries())}>
            <RefreshCw aria-hidden="true" />
            <span>Refresh: re-read every document</span>
            <CommandShortcut>r</CommandShortcut>
          </CommandItem>
          <CommandItem value="command keys keyboard shortcuts help" onSelect={run(() => keySheet.set(true))}>
            <Keyboard aria-hidden="true" />
            <span>Show the keys</span>
            <CommandShortcut>?</CommandShortcut>
          </CommandItem>
          {themeHost() === "browser" ? (
            <CommandItem value="command theme light dark toggle" onSelect={run(toggleTheme)}>
              <Moon aria-hidden="true" />
              <span>Toggle light and dark</span>
            </CommandItem>
          ) : null}
          <CommandItem value="command feedback improve this page issue" onSelect={run(openFeedback)}>
            <MessageSquare aria-hidden="true" />
            <span>Improve this page</span>
          </CommandItem>
        </CommandGroup>
      </CommandList>
    </CommandDialog>
  );
}
