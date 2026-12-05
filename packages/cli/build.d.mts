// Types for build.mjs, so test/bundle.test.ts can call its gates directly.
export interface PublishedManifest {
  name: string;
  version: string;
  bin: Record<string, string>;
  engines: { node: string };
  dependencies: Record<string, string>;
  [field: string]: unknown;
}
export function publishedManifest(source: Record<string, unknown>): PublishedManifest;
export function manifestProblem(manifest: Record<string, unknown>): string | null;
export interface Metafile {
  inputs: Record<string, unknown>;
  outputs: Record<string, { imports?: { path: string; kind?: string; external?: boolean }[] }>;
}
export function runtimeImports(metafile: Pick<Metafile, "outputs">): string[];
export function notices(metafile: Pick<Metafile, "inputs">, workingDir: string): string;
export function build(opts?: { out?: string; web?: string }): Promise<{
  out: string;
  outfile: string;
  bytes: number;
  manifest: PublishedManifest;
}>;
