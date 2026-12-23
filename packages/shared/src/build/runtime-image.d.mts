// Types for runtime-image.mjs, which stays plain JS so it runs under bare `node` in a product's build stage.

export interface RuntimeImageOptions {
  app: string;
  base: string;
  out: string | null;
  entries: string[];
  packages: string[];
  modulesOnly: boolean;
  list: boolean;
}

export declare function parseArgs(argv: string[]): RuntimeImageOptions;
export declare function packageName(specifier: string): string;
export declare function isBare(specifier: string): boolean;
export declare function expandEntries(app: string, entries: string[]): string[];
/** Each bare package the entries import, mapped to the first file importing it. */
export declare function importedPackages(app: string, entries: string[], esbuild?: unknown): Promise<Map<string, string>>;
export declare function findPackage(name: string, fromDir: string, stopAt: string): { path: string; real: string } | null;
/** `packages`: real directory -> path relative to base; `links`: relative symlink path -> its target. */
export declare function closure(
  app: string,
  roots: Map<string, string>,
  base?: string,
): { packages: Map<string, string>; links: Map<string, string>; missing: string[] };
export declare function standaloneScripts(scripts?: Record<string, string>): Record<string, string>;
export declare function main(argv: string[]): Promise<void>;
