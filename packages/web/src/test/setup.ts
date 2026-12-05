// The web tests' setup: jest-dom's matchers on Vitest's expect, a clean DOM between tests, and the browser APIs jsdom
// leaves out that Radix, cmdk and the theme read.
import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";

afterEach(() => cleanup());

if (typeof window !== "undefined") {
  window.matchMedia ??= ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
  window.HTMLElement.prototype.scrollIntoView ??= () => undefined;
  // jsdom has window.scrollTo but only reports "Not implemented" on the virtual console; the Shell scrolls to the
  // top on each navigation.
  window.scrollTo = (() => undefined) as typeof window.scrollTo;
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}
