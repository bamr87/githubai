/**
 * The bundle's entry (build.mjs → dist/githubai.mjs): run the command line and exit with its code. Kept apart from
 * main.ts so importing the commands (the tests do) starts nothing.
 */
import { redact } from "@bamr87/githubai-core";
import { main } from "./main";

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    console.error(`githubai: ${redact(error instanceof Error ? (error.stack ?? error.message) : String(error))}`);
    process.exitCode = 1;
  },
);
