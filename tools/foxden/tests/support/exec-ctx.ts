/**
 * A `PlanStep`'s `ExecContext` over an in-memory filesystem and a recorder: no
 * Docker, no box, no network. Every step test needs the same nine fields and is
 * about two of them, so spelling the shape out at each call site hid which two.
 *
 * `crontab` is modelled rather than stubbed — `installCron` writes the table and
 * then reads it back to verify, so a recorder that forgets the write reads as a
 * cron daemon that dropped it. Override any field on the returned `ctx` for the
 * case under test (`ctx.probe = …`), the way the tests already do.
 */
import type { ExecContext } from "../../src/commands/init/plan.ts";
import { ok } from "./ops-box.ts";

export interface FakeCtx {
  ctx: ExecContext;
  mutations: Array<{ argv: string[]; stdin?: string }>;
  writes: Array<{ path: string; content: string; mode?: number }>;
  files: Record<string, string>;
}

export function fakeCtx(files: Record<string, string> = {}, opts: { fetchImpl?: typeof fetch } = {}): FakeCtx {
  const mutations: Array<{ argv: string[]; stdin?: string }> = [];
  const writes: Array<{ path: string; content: string; mode?: number }> = [];
  let crontab = "";
  const ctx: ExecContext = {
    probe: async (argv) => {
      if (argv[0] === "crontab") {
        return crontab === "" ? { code: 1, stdout: "", stderr: "no crontab" } : { code: 0, stdout: crontab, stderr: "" };
      }
      return ok();
    },
    mutate: async (argv, opts) => {
      mutations.push({ argv, ...(opts?.stdin !== undefined ? { stdin: opts.stdin } : {}) });
      if (argv[0] === "crontab" && argv[1] === "-") crontab = opts?.stdin ?? "";
      return ok();
    },
    read: async (p) => files[p] ?? null,
    exists: async (p) => files[p] !== undefined,
    write: async (p, content, mode) => {
      files[p] = content;
      writes.push({ path: p, content, ...(mode !== undefined ? { mode } : {}) });
    },
    mkdir: async () => undefined,
    fetchImpl: opts.fetchImpl ?? fetch,
    sleep: async () => undefined,
    shared: {},
  };
  return { ctx, mutations, writes, files };
}

/** An `ExecContext` whose fetch throws: the env steps resolve their tag before
 * the plan, so one reaching the registry is the bug, not a stub gap. */
export function offlineCtx(files: Record<string, string> = {}): FakeCtx {
  return fakeCtx(files, {
    fetchImpl: (async () => {
      throw new Error("this step must not fetch");
    }) as unknown as typeof fetch,
  });
}
