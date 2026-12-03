// The browser entry: a tab served by `githubai serve` (or Vite's dev server). The http transport takes the launch key
// from the URL fragment into this tab's sessionStorage before anything renders (api/transport.ts).
import "../styles/app.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router";
import { setTransport } from "../api/client";
import { makeQueryClient } from "../api/hooks";
import { httpTransport } from "../api/transport";
import { App } from "../app/App";
import { initTheme } from "../app/theme";
import { browserPlatform, setPlatform } from "../platform";

setTransport(httpTransport());
setPlatform(browserPlatform());
initTheme("browser");

const root = document.getElementById("root");
if (!root) throw new Error("githubai: the page has no #root element");
createRoot(root).render(
  <StrictMode>
    <App client={makeQueryClient()} router={(children) => <BrowserRouter>{children}</BrowserRouter>} />
  </StrictMode>,
);
