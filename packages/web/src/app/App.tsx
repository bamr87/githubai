// The app both entries render: one QueryClient, the router the entry chose (a BrowserRouter in a tab, a
// MemoryRouter in the VS Code webview, which has no history API of its own), the workspace, the keys, the palette,
// the "Improve this page" dialog and the routes the registry generates. The hub's main.tsx provider stack, on the toolkit.
import { type QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { Route, Routes } from "react-router";
import { FeedbackDialog } from "../components/Feedback";
import { Toaster } from "../components/ui/sonner";
import { NotFound } from "../pages/NotFound";
import { CommandMenu } from "./CommandMenu";
import { GlobalKeys, KeySheet } from "./GlobalKeys";
import { ROUTES } from "./routes";
import { Shell } from "./Shell";
import { WorkspaceProvider } from "./workspace";

/** The registry's routes under the shell, and a not-found page for anything else. */
export function AppRoutes() {
  return (
    <Routes>
      <Route element={<Shell />}>
        {ROUTES.map((r) =>
          r.path === "/" ? (
            <Route key={r.id} index element={r.element} />
          ) : (
            <Route key={r.id} path={r.path.slice(1)} element={r.element} />
          ),
        )}
        <Route path="*" element={<NotFound />} />
      </Route>
    </Routes>
  );
}

export function App({ client, router }: { client: QueryClient; router: (children: ReactNode) => ReactNode }) {
  return (
    <QueryClientProvider client={client}>
      {router(
        <WorkspaceProvider>
          <GlobalKeys />
          <CommandMenu />
          <KeySheet />
          <FeedbackDialog />
          <AppRoutes />
          <Toaster position="bottom-right" closeButton />
        </WorkspaceProvider>,
      )}
    </QueryClientProvider>
  );
}
