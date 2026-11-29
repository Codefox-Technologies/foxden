/**
 * What the `domain` and `email` tests share: a recording runner, the installed
 * products read back off a fake box, and one run of a box-wide command with its
 * output captured and its `--json` document parsed.
 */
import type { Installed } from "../../src/commands/domain.ts";
import { readEnvValues } from "../../src/env/parse.ts";
import { loadManifest } from "../../src/manifest/load.ts";
import type { CommandRunner } from "../../src/ports/runner.ts";
import { resolveCapabilities } from "../../src/term/capabilities.ts";
import type { FakeFs } from "./fake-runner.ts";
import { captureConsole } from "./capture.ts";
import { OK } from "./surface-io.ts";

/** A runner that answers every argv with exit 0 and records it. */
export function machine() {
  const calls: string[][] = [];
  const runner: CommandRunner = {
    async run(argv) {
      calls.push(argv);
      return OK;
    },
  };
  return { runner, calls };
}

/** `Installed` rows for `[manifest id, install dir]` pairs, read off `fs`, in that order. */
export function installedFrom(fs: FakeFs, products: ReadonlyArray<readonly [string, string]>): Promise<Installed[]> {
  return Promise.all(products.map(async ([id, dir]) => ({ manifest: loadManifest(id), env: readEnvValues(await fs.readFile(`${dir}/.env`)) })));
}

const strip = (s: string) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");

/** One `run(args, deps)` on a pipe (or a tty), `columns` wide: exit code, both streams escape-stripped, and the
 * first stdout line parsed when it is a JSON document. */
export async function boxRun<D extends object>(
  run: (args: string[], deps: D) => Promise<number>,
  args: string[],
  deps: Partial<D>,
  opts: { tty?: boolean; columns?: number } = {},
) {
  const io = captureConsole();
  let code: number;
  try {
    const caps = resolveCapabilities({ argv: args, env: {}, isTTY: opts.tty ?? false, ...(opts.columns ? { columns: opts.columns } : {}) });
    code = await run(args, { env: {}, caps, ...deps } as D);
  } finally {
    io.restore();
  }
  const out = strip(io.out.join(""));
  const first = out.trim().split("\n")[0] ?? "";
  return { code, out, err: strip(io.err.join("")), doc: first.startsWith("{") ? (JSON.parse(first) as Record<string, unknown>) : null };
}
