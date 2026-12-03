/**
 * The product version. The bundle has it compiled in by build.mjs (`__GITHUBAI_VERSION__`, from this package's
 * package.json, which release-please writes); run from source (tests, `tsx`), it is read from that package.json.
 */
import { readFileSync } from "node:fs";

declare const __GITHUBAI_VERSION__: string | undefined;

function fromPackageJson(): string {
  try {
    const raw = readFileSync(new URL("../package.json", import.meta.url), "utf8");
    const version = (JSON.parse(raw) as { version?: unknown }).version;
    return typeof version === "string" && version ? version : "0.0.0-dev";
  } catch {
    return "0.0.0-dev";
  }
}

export const VERSION: string =
  typeof __GITHUBAI_VERSION__ === "string" && __GITHUBAI_VERSION__ ? __GITHUBAI_VERSION__ : fromPackageJson();
