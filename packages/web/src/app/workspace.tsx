// The workspace every list, queue and plan is scoped to (FR3): the signed-in account or one of its organizations.
// The header's switcher sets it; ?workspace= in the address deep-links one; the choice is remembered per browser
// (githubai.workspace). Nothing here decides what the person may see: the core reads GitHub as them.

import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router";
import { useSession, useWorkspaces } from "../api/hooks";
import type { Workspace } from "../api/types";
import { PREFS, readPref, writePref } from "../lib/prefs";

export interface WorkspaceState {
  /** The workspace in use, or null before the session and the list have answered. */
  workspace: string | null;
  list: Workspace[];
  /** Why the list may hold less than the account can reach (the core's words), or null. */
  note: string | null;
  loading: boolean;
  setWorkspace: (id: string) => void;
}

const Ctx = createContext<WorkspaceState>({
  workspace: null,
  list: [],
  note: null,
  loading: false,
  setWorkspace: () => undefined,
});

/**
 * Which workspace to use: the address's, else the remembered one if it is still listed, else (in demo mode) the
 * first organization, else the signed-in account, else the first listed.
 */
export function pickWorkspace(input: {
  fromUrl: string | null;
  saved: string | null;
  list: readonly Workspace[];
  login: string | null | undefined;
  demo: boolean;
}): string | null {
  const { fromUrl, saved, list, login, demo } = input;
  if (fromUrl) return fromUrl;
  const listed = (id: string | null | undefined) => Boolean(id && list.some((w) => w.id === id));
  if (listed(saved)) return saved;
  if (demo) {
    const org = list.find((w) => w.kind === "org");
    if (org) return org.id;
  }
  if (listed(login)) return login ?? null;
  return list[0]?.id ?? login ?? null;
}

export function WorkspaceProvider({ children }: { children: ReactNode }) {
  const session = useSession();
  const connected = Boolean(session.data?.connected);
  const workspaces = useWorkspaces(connected);
  const [sp, setSp] = useSearchParams();
  const fromUrl = sp.get("workspace");
  const [saved, setSaved] = useState<string | null>(() => readPref<string | null>(PREFS.workspace, null));
  const list = useMemo(() => workspaces.data?.items ?? [], [workspaces.data]);
  const note = workspaces.data?.warnings?.join(" ") || null;

  // A deep link is a choice: remember it.
  useEffect(() => {
    if (fromUrl && fromUrl !== saved) {
      writePref(PREFS.workspace, fromUrl);
      setSaved(fromUrl);
    }
  }, [fromUrl, saved]);

  const workspace = connected
    ? pickWorkspace({ fromUrl, saved, list, login: session.data?.login, demo: session.data?.mode === "demo" })
    : null;

  const setWorkspace = useCallback(
    (id: string) => {
      writePref(PREFS.workspace, id);
      setSaved(id);
      if (sp.has("workspace")) {
        const next = new URLSearchParams(sp);
        next.set("workspace", id);
        setSp(next, { replace: true });
      }
    },
    [sp, setSp],
  );

  const value = useMemo<WorkspaceState>(
    () => ({ workspace, list, note, loading: session.isPending || (connected && workspaces.isPending), setWorkspace }),
    [workspace, list, note, session.isPending, connected, workspaces.isPending, setWorkspace],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export const useWorkspace = (): WorkspaceState => useContext(Ctx);
