/**
 * Reading a run for a plan, and telling GitHub's refusals apart: a run read live with GitHub's own clock on the answer
 * (its `Date` header, which GitHub's 30-day re-run window is judged by, never the host's clock), and whether a refused
 * write was GitHub refusing that one target or something that stops the rest.
 */
import { type Run, splitNwo } from "@bamr87/githubai-engine";
import { type GithubClient, type GithubError, ghPath, isGithubError } from "@bamr87/githubai-github";
import { CoreError } from "./errors";
import { runOf } from "./map";

/**
 * GitHub's own clock from an answer's `Date` header, or null when it sent none (a recorded world, or a browser that
 * may not read the header). GitHub's time windows (a run re-runs only within 30 days) are judged by it, never by the
 * host's clock, so a recorded world never ages out and a skewed host clock refuses nothing GitHub would do.
 */
export function githubDate(headers: Record<string, string>): Date | null {
  const at = headers.date ? Date.parse(headers.date) : Number.NaN;
  return Number.isNaN(at) ? null : new Date(at);
}

/** One run, read live, and GitHub's clock when it answered; `fresh` skips the ETag cache. 404 is `not_found`. */
export async function readRunAt(
  gh: GithubClient,
  repo: string,
  runId: number,
  fresh = false,
): Promise<{ run: Run; at: Date | null }> {
  const [owner, name] = splitNwo(repo) ?? [];
  if (!owner || !name) throw new CoreError("bad_request", "a target's repo must be owner/name");
  try {
    const res = await gh.rest("GET", ghPath`/repos/${owner}/${name}/actions/runs/${runId}`, { etag: !fresh });
    const run = runOf(res.data);
    if (!run) throw new CoreError("github_error", `GitHub's answer for run ${runId} in ${repo} was not a run`);
    return { run, at: githubDate(res.headers) };
  } catch (error) {
    if (isGithubError(error) && error.notFound) {
      throw new CoreError("not_found", `run ${runId} in ${repo} was not found, or this account cannot see it`);
    }
    throw error;
  }
}

/** One run, read live; `fresh` skips the ETag cache (the apply's re-read). 404 is the core's `not_found`. */
export async function readRun(gh: GithubClient, repo: string, runId: number, fresh = false): Promise<Run> {
  return (await readRunAt(gh, repo, runId, fresh)).run;
}

/** GitHub refusing one operation on its own target (403 that is not a rate limit, or 422), not the whole token. */
export function isTargetRefusal(error: GithubError): boolean {
  return (error.kind === "forbidden" && error.status === 403) || (error.kind === "validation" && error.status === 422);
}
