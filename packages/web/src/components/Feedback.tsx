// "Improve this page": a prefilled issue on bamr87/githubai, which is public. It names the page by its route pattern
// (/repos/:owner/:repo) and the source file it is rendered from, and nothing else about where the person is: never
// the address, its query, the page's title, a repository or an organization, the referrer or the console log. A
// workspace can hold private repositories and an issue there is readable by anyone, so the person always sees what
// is attached and presses "Open a public issue on GitHub" first; when the workspace has private repositories (or
// githubai cannot tell), the dialog says so before they write.
//
// The fleet's feedback widget (public/fleet-feedback.js, vendored byte-identical from the hub's templates/feedback
// kit) is not mounted: it attaches location.href and the console log, which name private repositories. The issue
// keeps the kit's marker line, so the issue pipeline still recognises it. In VS Code the link opens through the
// extension host (platform().openExternal).
import { MessageSquare } from "lucide-react";
import { useState } from "react";
import { useLocation } from "react-router";
import { useRepos, useSession } from "../api/hooks";
import type { RepoList } from "../api/types";
import { feedback, useToggle } from "../app/overlays";
import { routeOf } from "../app/routes";
import { useWorkspace } from "../app/workspace";
import { platform } from "../platform";
import { Banner, Mono } from "./page";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "./ui/dialog";
import { NativeSelect } from "./ui/native-select";

/** The repository the issue is filed on. */
export const FEEDBACK_REPO = "bamr87/githubai";
const ISSUES = `https://github.com/${FEEDBACK_REPO}/issues/new`;
/** The plain issue form, with nothing about the page. */
export const FEEDBACK_URL = `${ISSUES}?labels=page-feedback`;
/** A description longer than this is cut, so the prefilled URL stays under GitHub's limit. */
const MAX_TEXT = 4000;

/** The kinds of report, by the fleet feedback kit's type ids (its marker carries the id). */
export const FEEDBACK_TYPES = [
  { id: "fix-page", label: "Report a problem", labels: ["bug"] },
  { id: "ui-ux", label: "Suggest an improvement", labels: ["feature"] },
  { id: "accessibility", label: "Accessibility issue", labels: ["bug", "area:a11y"] },
  { id: "feature", label: "Feature request", labels: ["feature"] },
  { id: "question", label: "Ask a question", labels: ["question"] },
] as const;
export type FeedbackType = (typeof FEEDBACK_TYPES)[number]["id"];

export interface FeedbackPage {
  /** The page's name in the route registry ("Repository"), never its title ("acme/web"). */
  label: string;
  /** The route pattern ("/repos/:owner/:repo"), never the path it matched. */
  route: string;
  /** The file the page is rendered from. */
  source: string;
}

/** What the issue says about a path: its route's name, pattern and source, and none of the path's own values. */
export function feedbackPage(pathname: string): FeedbackPage {
  const r = routeOf(pathname);
  return r
    ? { label: r.label, route: r.path, source: r.source }
    : { label: "Not found", route: "(no route)", source: "" };
}

const cell = (v: string) => v.replace(/\\/g, "\\\\").replace(/\|/g, "\\|").replace(/\r?\n/g, " ");

/** The prefilled issue form for a report about a page: its URL, which carries only what `page` names. */
export function feedbackIssue(input: {
  page: FeedbackPage;
  type: FeedbackType;
  text: string;
  version?: string | null;
  surface: "browser" | "vscode";
}): { title: string; body: string; labels: string[]; url: string } {
  const type = FEEDBACK_TYPES.find((t) => t.id === input.type) ?? FEEDBACK_TYPES[0];
  const { page } = input;
  const text = input.text.trim().slice(0, MAX_TEXT);
  const source = `[\`${cell(page.source)}\`](https://github.com/${FEEDBACK_REPO}/blob/main/${page.source})`;
  const where = input.surface === "vscode" ? "VS Code" : "browser";
  const rows: [string, string][] = [
    ["Page", cell(page.label)],
    ["Route", `\`${cell(page.route)}\``],
    ["Source", page.source ? source : ""],
    ["githubai", `${cell(input.version ?? "unknown version")} (${where})`],
  ];
  const body = [
    "## Description",
    "",
    text || "_(describe what should change)_",
    "",
    "## Page context",
    "",
    "| Field | Value |",
    "|---|---|",
    ...rows.filter(([, v]) => v).map(([k, v]) => `| **${k}** | ${v} |`),
    "",
    "---",
    "_Filed from githubai's \"Improve this page\". It names the page by its route pattern only: never the address, its query, the page's title, a repository or an organization._",
    `<!-- fleet-feedback v1 type=${type.id} -->`,
  ].join("\n");
  const title = `[${type.label}] ${page.label}`;
  const labels = ["page-feedback", ...type.labels];
  const params = new URLSearchParams({ title, labels: labels.join(","), body });
  return { title, body, labels, url: `${ISSUES}?${params.toString()}` };
}

/** Whether the workspace holds a private repository: yes, no, or not known (not read yet, failed or cut short). */
export function privateRepos(list: RepoList | undefined): "yes" | "no" | "unknown" {
  if (!list) return "unknown";
  if (list.items.some((r) => r.private)) return "yes";
  return list.truncated ? "unknown" : "no";
}

/** Open the dialog (the palette's "Improve this page"). */
export function openFeedback(): void {
  feedback.set(true);
}

/** The dialog, mounted once by the app; the sidebar button and the palette open it. */
export function FeedbackDialog() {
  const [open, setOpen] = useToggle(feedback);
  const { pathname } = useLocation();
  const { workspace } = useWorkspace();
  const session = useSession();
  // Read when the dialog opens: the warning below depends on it.
  const repos = useRepos(workspace, open);
  const [type, setType] = useState<FeedbackType>("fix-page");
  const [text, setText] = useState("");
  const page = feedbackPage(pathname);
  const priv = workspace ? privateRepos(repos.data) : "unknown";
  const surface = platform().kind;

  const onOpenChange = (next: boolean) => {
    if (!next) setText("");
    setOpen(next);
  };
  const file = () => {
    const issue = feedbackIssue({ page, type, text, version: session.data?.version, surface });
    void platform().openExternal(issue.url);
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent data-feedback-dialog>
        <DialogHeader>
          <DialogTitle>Improve this page</DialogTitle>
          <DialogDescription>
            This opens a new issue on <Mono>github.com/{FEEDBACK_REPO}</Mono>, a public repository anyone can read. You
            see it on GitHub before it is filed.
          </DialogDescription>
        </DialogHeader>
        {priv !== "no" ? (
          <Banner
            tone="warn"
            title={
              priv === "yes"
                ? "This workspace has private repositories"
                : "githubai could not check this workspace for private repositories"
            }
          >
            Nothing from your repositories is attached. Do not name them, or anything in them, in what you write: the
            issue is public.
          </Banner>
        ) : null}
        <div className="flex flex-col gap-1.5">
          <label htmlFor="feedback-type" className="font-medium text-sm">
            Kind
          </label>
          <NativeSelect
            id="feedback-type"
            value={type}
            onChange={(e) => setType(e.currentTarget.value as FeedbackType)}
            className="w-full sm:w-64"
          >
            {FEEDBACK_TYPES.map((t) => (
              <option key={t.id} value={t.id}>
                {t.label}
              </option>
            ))}
          </NativeSelect>
        </div>
        <div className="flex flex-col gap-1.5">
          <label htmlFor="feedback-text" className="font-medium text-sm">
            What should change?
          </label>
          <textarea
            id="feedback-text"
            value={text}
            onChange={(e) => setText(e.currentTarget.value)}
            rows={4}
            maxLength={MAX_TEXT}
            className="w-full min-w-0 rounded-md border border-grid bg-surface px-3 py-2 text-ink text-sm placeholder:text-ink-2 focus-visible:border-accent focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-accent"
            placeholder="What is wrong or missing on this page, and what did you expect?"
          />
        </div>
        <div className="text-sm" data-feedback-attached>
          <p className="mb-1 font-medium">Attached</p>
          <ul className="flex flex-col gap-0.5 text-ink-2">
            <li>
              Page: {page.label}, route <Mono>{page.route}</Mono>
            </li>
            {page.source ? (
              <li>
                Source: <Mono>{page.source}</Mono>
              </li>
            ) : null}
            <li>githubai {session.data?.version ?? ""}</li>
          </ul>
          <p className="mt-1 text-ink-2 text-xs">
            Not attached: the address and its query, the page's title, repository and organization names, and the
            console log.
          </p>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={file} data-feedback-file>
            Open a public issue on GitHub
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** The sidebar's button. */
export function Feedback() {
  return (
    <Button variant="outline" size="xs" onClick={openFeedback}>
      <MessageSquare aria-hidden="true" />
      Improve this page
    </Button>
  );
}
