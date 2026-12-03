// The frame every page renders in: a header that says where you are working (the workspace, the account, the rate
// limit, the mode) and a sidebar grouped by what you are doing (the route registry's sections). Ported from the
// hub's tools/console/web/src/components/Shell.tsx on the toolkit; the job indicator and the assistant dock arrive
// with their phases.
import { Command, Keyboard, Menu, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link, Outlet, useLocation, useNavigationType } from "react-router";
import { useSession } from "../api/hooks";
import { Feedback } from "../components/Feedback";
import { Button } from "../components/ui/button";
import { rememberPage } from "../lib/prefs";
import { cn } from "../lib/utils";
import { ErrorBoundary } from "./ErrorBoundary";
import { AccessKeyGate, ConnectionLost } from "./Gates";
import { LoginChip, ModeChip, RateChip, RefreshButton, ThemeToggle, WorkspaceSwitcher } from "./HeaderParts";
import { useKeyScope } from "./keyscope";
import { keySheet, palette } from "./overlays";
import { documentTitle, type PageTitle, PageTitleContext } from "./pageTitle";
import { activeIndex, FLAT, routeOf } from "./routes";
import { Sidebar } from "./Sidebar";

function Mark() {
  return (
    <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" className="shrink-0">
      <rect x="1" y="1" width="22" height="22" rx="5" fill="var(--ink)" />
      <path
        d="M7 8.5 10.5 12 7 15.5M12.5 16h4.5"
        fill="none"
        stroke="var(--accent)"
        strokeWidth="2"
        strokeLinecap="round"
      />
    </svg>
  );
}

function SidebarFoot() {
  const session = useSession();
  return (
    <div className="mt-auto flex flex-col gap-2 border-grid border-t px-2 pt-3 pb-2">
      <div className="flex flex-wrap items-center gap-2 md:hidden">
        <RateChip />
        <ModeChip />
        <ThemeToggle />
        <RefreshButton />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" size="xs" onClick={() => keySheet.set(true)} aria-label="Show the keyboard keys (?)">
          <Keyboard aria-hidden="true" /> keys
        </Button>
        <Feedback />
      </div>
      <p className="px-0.5 text-ink-2 text-xs">githubai{session.data?.version ? ` ${session.data.version}` : ""}</p>
    </div>
  );
}

export function Shell() {
  const { pathname, search } = useLocation();
  const [navOpen, setNavOpen] = useState(false);
  const [named, setNamed] = useState<PageTitle | null>(null);
  const active = activeIndex(pathname);
  const item = FLAT[active];
  // The page's own name once it has said it; the registry's until then.
  const pageTitle = named?.path === pathname ? named.title : (routeOf(pathname)?.label ?? item?.label);
  const atHome = pathname === "/";

  useEffect(() => {
    document.title = documentTitle(pageTitle, atHome);
  }, [pageTitle, atHome]);
  useEffect(() => {
    if (pageTitle && !atHome) rememberPage({ path: `${pathname}${search}`, label: pageTitle });
  }, [pageTitle, atHome, pathname, search]);

  // A route change moves the reader to the new page: back to its top (Back and Forward keep where they were), focus
  // off the link that was just left, and the phone's menu closed.
  const main = useRef<HTMLElement>(null);
  const navigationType = useNavigationType();
  const arrived = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs on a new page, keyed by the path
  useEffect(() => {
    setNavOpen(false);
    if (!arrived.current) {
      arrived.current = true;
      return;
    }
    if (navigationType !== "POP") window.scrollTo(0, 0);
    if (!document.querySelector('[role="dialog"],[role="alertdialog"]')) main.current?.focus({ preventScroll: true });
  }, [pathname]);

  // While the phone's menu is open, Escape (the "back" key) closes it, and goes nowhere else. The menu hides once
  // closed, so focus inside it goes back to the Menu button instead of falling to <body>.
  const menuButton = useRef<HTMLButtonElement>(null);
  const closeNav = () => {
    if (document.getElementById("githubai-nav")?.contains(document.activeElement)) menuButton.current?.focus();
    setNavOpen(false);
  };
  useKeyScope(
    {
      back: () => {
        closeNav();
        return true;
      },
    },
    navOpen,
  );

  return (
    <PageTitleContext.Provider value={setNamed}>
      <a href="#main" className="skip-link">
        Skip to content
      </a>
      <div aria-live="polite" aria-atomic="true" className="sr-only">
        {pageTitle}
      </div>
      <div className="flex min-h-dvh flex-col">
        <header className="sticky top-0 z-30 flex h-14 items-center gap-2 border-grid border-b bg-surface px-2 sm:px-3">
          <Button
            ref={menuButton}
            variant="ghost"
            size="icon"
            className="md:hidden"
            onClick={() => setNavOpen((v) => !v)}
            aria-label="Menu"
            aria-expanded={navOpen}
            aria-controls="githubai-nav"
          >
            {navOpen ? <X aria-hidden="true" /> : <Menu aria-hidden="true" />}
          </Button>
          <Link to="/" className="flex shrink-0 items-center gap-2 rounded-md px-1 py-1" aria-label="githubai home">
            <Mark />
            <span className="hidden font-semibold text-base sm:inline">githubai</span>
          </Link>
          <WorkspaceSwitcher className="min-w-0 flex-1 sm:flex-none" />
          <div className="hidden min-w-0 items-center gap-2 md:flex">
            <ModeChip />
            <RateChip />
          </div>
          <div className="hidden flex-1 sm:block" />
          <Button
            variant="outline"
            size="sm"
            className="hidden font-normal text-ink-2 sm:inline-flex"
            onClick={() => palette.set(true)}
            title="Search or run a command (⌘K)"
          >
            <Command aria-hidden="true" />
            <span>Search or run…</span>
            <kbd className="rounded border border-grid px-1 font-mono text-[11px]">⌘K</kbd>
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="sm:hidden"
            onClick={() => palette.set(true)}
            aria-label="Search or run a command"
          >
            <Command aria-hidden="true" />
          </Button>
          <LoginChip compact />
          <div className="hidden items-center md:flex">
            <ThemeToggle />
            <RefreshButton />
          </div>
        </header>
        <div className="flex min-h-0 flex-1">
          {navOpen ? (
            <button
              type="button"
              aria-label="Close the menu"
              tabIndex={-1}
              className="fixed inset-0 top-14 z-30 bg-black/40 md:hidden"
              onClick={closeNav}
            />
          ) : null}
          <nav
            id="githubai-nav"
            aria-label="githubai"
            className={cn(
              "w-60 shrink-0 flex-col border-grid border-r bg-surface p-2",
              "md:sticky md:top-14 md:flex md:h-[calc(100dvh-3.5rem)] md:overflow-y-auto",
              navOpen ? "fixed top-14 bottom-0 left-0 z-40 flex overflow-y-auto" : "hidden",
            )}
          >
            <Sidebar active={active} />
            <SidebarFoot />
          </nav>
          <main ref={main} id="main" tabIndex={-1} className="min-w-0 flex-1 px-4 py-5 outline-none md:px-6">
            <div className="mx-auto w-full max-w-[1400px]">
              <ConnectionLost />
              <AccessKeyGate />
              <ErrorBoundary resetKey={pathname}>
                <Outlet />
              </ErrorBoundary>
            </div>
          </main>
        </div>
      </div>
    </PageTitleContext.Provider>
  );
}
