// Every /api/v1 document as a TanStack Query hook: one cache for the page, so the header, a page and the palette
// read the same session and workspace list without fetching them twice. Ported from the hub's
// tools/console/web/src/api/hooks.ts (the GitHub subset), keyed by workspace (FR3).
import { QueryClient, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError, api } from "./client";

const minute = 60_000;

/** The cache keys, in one place, so an apply can say exactly what it changed. */
export const qk = {
  session: ["session"] as const,
  workspaces: ["workspaces"] as const,
  repos: (workspace: string) => ["repos", workspace] as const,
  repo: (nwo: string) => ["repo", nwo] as const,
  issues: (nwo: string) => ["repo", nwo, "issues"] as const,
  pulls: (nwo: string) => ["repo", nwo, "pulls"] as const,
  runs: (nwo: string) => ["repo", nwo, "runs"] as const,
  runJobs: (nwo: string, runId: number) => ["repo", nwo, "runs", runId, "jobs"] as const,
  workflows: (nwo: string) => ["repo", nwo, "workflows"] as const,
  prs: (workspace: string) => ["prs", workspace] as const,
  plans: (workspace: string | null) => ["plans", workspace] as const,
  plan: (planId: string) => ["plan", planId] as const,
  audit: (workspace: string | null) => ["audit", workspace] as const,
};

/** A 4xx is the answer, not a hiccup: asking again only delays saying so (the hub's rule). */
export function makeQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: (failures, error) =>
          failures < 1 && !(error instanceof ApiError && error.status >= 400 && error.status < 500),
        refetchOnWindowFocus: true,
      },
    },
  });
}

export const useSession = () =>
  useQuery({ queryKey: qk.session, queryFn: api.session, staleTime: 30_000, refetchInterval: minute });

export const useWorkspaces = (enabled = true) =>
  useQuery({ queryKey: qk.workspaces, queryFn: api.workspaces, staleTime: 5 * minute, enabled });

/** `enabled` false keeps it from fetching (the palette reads the list only while it is open). */
export const useRepos = (workspace: string | null, enabled = true) =>
  useQuery({
    queryKey: qk.repos(workspace ?? ""),
    queryFn: () => api.repos(workspace ?? ""),
    enabled: enabled && Boolean(workspace),
    staleTime: minute,
  });

export const useRepo = (nwo: string) =>
  useQuery({ queryKey: qk.repo(nwo), queryFn: () => api.repo(nwo), staleTime: minute });
export const useIssues = (nwo: string, enabled = true) =>
  useQuery({ queryKey: qk.issues(nwo), queryFn: () => api.issues(nwo), staleTime: minute, enabled });
export const usePulls = (nwo: string, enabled = true) =>
  useQuery({ queryKey: qk.pulls(nwo), queryFn: () => api.pulls(nwo), staleTime: minute, enabled });
export const useRuns = (nwo: string, enabled = true) =>
  useQuery({ queryKey: qk.runs(nwo), queryFn: () => api.runs(nwo), staleTime: 30_000, enabled });
export const useRunJobs = (nwo: string, runId: number | null) =>
  useQuery({
    queryKey: qk.runJobs(nwo, runId ?? 0),
    queryFn: () => api.runJobs(nwo, runId ?? 0),
    enabled: runId !== null,
    staleTime: 30_000,
  });
export const useWorkflows = (nwo: string, enabled = true) =>
  useQuery({ queryKey: qk.workflows(nwo), queryFn: () => api.workflows(nwo), staleTime: 5 * minute, enabled });

export const usePrQueue = (workspace: string | null) =>
  useQuery({
    queryKey: qk.prs(workspace ?? ""),
    queryFn: () => api.prs(workspace ?? ""),
    enabled: Boolean(workspace),
    staleTime: minute,
  });

export const usePlans = (workspace: string | null) =>
  useQuery({ queryKey: qk.plans(workspace), queryFn: () => api.plans(workspace), staleTime: 15_000 });

export const useAudit = (workspace: string | null) =>
  useQuery({ queryKey: qk.audit(workspace), queryFn: () => api.audit(workspace), staleTime: 15_000 });

/** Make a plan: a preview from live GitHub that writes nothing (constitution I2). */
export const useCreatePlan = () => useMutation({ mutationFn: api.createPlan });

/** After an apply: what it can have changed, re-read. */
export function useAfterApply() {
  const qc = useQueryClient();
  return (repos: string[], workspace: string | null) =>
    Promise.all([
      ...repos.map((nwo) => qc.invalidateQueries({ queryKey: qk.repo(nwo) })),
      qc.invalidateQueries({ queryKey: ["audit"] }),
      qc.invalidateQueries({ queryKey: ["plans"] }),
      qc.invalidateQueries({ queryKey: qk.session }),
      ...(workspace ? [qc.invalidateQueries({ queryKey: qk.prs(workspace) })] : []),
    ]);
}
