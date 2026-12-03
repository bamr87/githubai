// The workspace every list is scoped to (FR3): a deep link wins, then the one this browser remembered while it is
// still listed, then (on demo data) the first organization, then the signed-in account, then the first listed.

import { describe, expect, it } from "vitest";
import type { Workspace } from "../api/types";
import { pickWorkspace } from "./workspace";

const ws = (id: string, kind: "user" | "org"): Workspace => ({
  id,
  login: id,
  kind,
  name: null,
  avatar_url: null,
  html_url: `https://github.com/${id}`,
  role: kind === "org" ? "member" : null,
});
const LIST = [ws("octo", "user"), ws("acme", "org"), ws("globex", "org")];
const base = { fromUrl: null, saved: null, list: LIST, login: "octo", demo: false };

describe("pickWorkspace", () => {
  it("takes the address's workspace first, listed or not", () => {
    expect(pickWorkspace({ ...base, fromUrl: "globex", saved: "acme" })).toBe("globex");
    expect(pickWorkspace({ ...base, fromUrl: "initech" })).toBe("initech");
  });

  it("then the remembered one, while the list still has it", () => {
    expect(pickWorkspace({ ...base, saved: "acme" })).toBe("acme");
    expect(pickWorkspace({ ...base, saved: "gone" })).toBe("octo");
  });

  it("then the first organization on demo data, else the signed-in account", () => {
    expect(pickWorkspace({ ...base, demo: true })).toBe("acme");
    expect(pickWorkspace(base)).toBe("octo");
  });

  it("then the first listed, or the login alone, or nothing", () => {
    expect(pickWorkspace({ ...base, login: "someone-else" })).toBe("octo");
    expect(pickWorkspace({ ...base, list: [], login: "octo" })).toBe("octo");
    expect(pickWorkspace({ ...base, list: [], login: null })).toBeNull();
  });
});
