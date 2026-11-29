import { describe, expect, test } from "bun:test";
import { refuseOnLaptop } from "../../src/commands/laptop.ts";
import { localTarget } from "../../src/target.ts";
import { resolveCapabilities } from "../../src/term/capabilities.ts";
import { captureStderr } from "../support/capture.ts";
import { captured } from "../support/surface-io.ts";

/** A pipe on `platform` — what `main` resolves once and every command is handed. */
const capsOn = (platform: string) => resolveCapabilities({ argv: [], env: {}, isTTY: false, platform });
const STATUS = { command: "foxden status", verb: "reads", target: localTarget([], {}), injectedRunner: false } as const;

/** `refuseOnLaptop` on `platform` (both spellings) with `env`, and what it said on stderr. */
function refuse(over: Partial<Parameters<typeof refuseOnLaptop>[0]>): { code: number | null; said: string } {
  const c = captureStderr();
  try {
    const code = refuseOnLaptop({ ...STATUS, env: {}, ...over } as Parameters<typeof refuseOnLaptop>[0]);
    return { code, said: c.chunks.join("") };
  } finally {
    c.restore();
  }
}
const on = (platform: string, env: Record<string, string> = {}) => refuse({ platform, caps: capsOn(platform), env });

describe("refuseOnLaptop", () => {
  test("a Mac with no box is refused, naming the command, the platform and both ways out", () => {
    const { code, said } = on("darwin");
    // 3, not 2: "the box is not ready — the fix is a command you run" is the published meaning, and this refusal names that command (audit 01).
    expect(code).toBe(3);
    expect(said).toContain("foxden status: reads a Linux server, and this machine is a Mac.");
    expect(said).toContain("foxden connect user@host");
    expect(said).toContain("foxden --host user@host status");
  });

  test("a --host box and an injected runner proceed, whatever platform typed the command", () => {
    expect(refuseOnLaptop({ ...STATUS, injectedRunner: true, platform: "darwin", caps: capsOn("darwin"), env: {} })).toBeNull();
    const remote = { ...localTarget([], {}), host: "deploy@203.0.113.7" };
    expect(refuseOnLaptop({ ...STATUS, target: remote, platform: "win32", caps: capsOn("win32"), env: {} })).toBeNull();
    // The box `foxden connect` saved arrives here as `--host` too — `main` folds it into argv before dispatch — so it is the same case.
    expect(refuseOnLaptop({ ...STATUS, target: remote, platform: "linux", caps: capsOn("linux"), env: {} })).toBeNull();
  });

  /**
   * 20.F3. The guard tested the OPERATING SYSTEM: `platform === "linux"` read as
   * "this is the server", so a Linux workstation, a WSL session and a CI
   * container all passed — fail-open on every one. `platform` and `env` are
   * PINNED on every case: the copy branches on the first and the guard on the
   * second, so an unpinned assertion is green on this CI runner with the fix out.
   */
  test("a Linux machine with no box named is refused — being Linux is not being the server", () => {
    const { code, said } = on("linux");
    expect(code).toBe(3);
    expect(said).toContain("foxden status: reads a Linux server, and no box is named");
    // Never the old copy: "this machine is linux" was Node's word, not the operator's, and said nothing about what to do next.
    expect(said).not.toContain("this machine is linux");
    // The break is gentle only if the refusal names the opt-in, in the block.
    expect(said).toContain("→ FOXDEN_LOCAL=1 foxden status");
    expect(said).toContain("only if THIS machine is the server");
  });

  test("FOXDEN_LOCAL lets through the operator running foxden on the box itself; a set-but-false one is not an opt-in", () => {
    // Truthy the way FOXDEN_OFFLINE is, so an operator who writes the word does not get a refusal claiming they did not opt in.
    for (const yes of ["1", "true", "yes"]) expect(on("linux", { FOXDEN_LOCAL: yes }).code).toBeNull();
    expect(on("linux", { FOXDEN_LOCAL: "0" }).code).toBe(3);
  });

  test("the opt-in means nothing on a Mac — there is no foxden install there to operate", () => {
    const { code, said } = on("darwin", { FOXDEN_LOCAL: "1" });
    expect(code).toBe(3);
    expect(said).toContain("this machine is a Mac");
    // And the Mac block stays two lines: pointing a Mac at FOXDEN_LOCAL would be telling the operator to do something that cannot work.
    expect(said).not.toContain("FOXDEN_LOCAL");
  });
});

/**
 * Plan §10b: the platform is `caps.platform`, resolved once in capabilities.ts
 * and handed in — this process says nothing. The pre-caps `platform` field is
 * still accepted (main's fast path pins it that way) and wins when both are given.
 */
describe("refuseOnLaptop reads caps.platform", () => {
  test("a Mac through caps is refused as a Mac; Linux through caps sees the opt-in", () => {
    const mac = refuse({ caps: capsOn("darwin") });
    const linux = refuse({ caps: capsOn("linux") });
    expect(mac.code).toBe(3);
    expect(linux.code).toBe(3);
    expect(mac.said).toContain("this machine is a Mac");
    expect(linux.said).toContain("FOXDEN_LOCAL=1 foxden status");
    expect(refuse({ caps: capsOn("linux"), env: { FOXDEN_LOCAL: "1" } }).code).toBeNull();
  });

  test("the old `platform` field is still honoured, over caps", () => {
    const { code, said } = refuse({ caps: capsOn("linux"), platform: "win32" });
    expect(code).toBe(3);
    expect(said).toContain("this machine is Windows");
  });
});

/** Every operate command refuses a laptop the same way — the transcript this came
 * from had status, logs, backup and support-bundle all happily describing a
 * MacBook while doctor and init refused it. */
describe("every operate command refuses a laptop before touching anything", () => {
  test.each([
    ["status", []],
    ["logs", ["app"]],
    ["restart", ["app", "--no-wait"]],
    ["config", ["list"]],
    ["update", []],
    ["backup", ["--schedule"]],
    ["support-bundle", ["--out", "-"]],
    ["doctor", []],
    ["init", []],
  ] as Array<[string, string[]]>)("foxden %s", async (name, args) => {
    const path = name === "init" ? "../../src/commands/init/index.ts" : `../../src/commands/${name}.ts`;
    const mod = (await import(path)) as { run: (args: string[], deps: Record<string, unknown>) => Promise<number> };
    // Every spelling of the platform, so a command on either side of the caps move is judged a Mac: `platform`, `caps`, and init's `terminal.caps`.
    const caps = resolveCapabilities({ argv: args, env: {}, isTTY: false, platform: "darwin" });
    const { value, err } = await captured(() => mod.run(args, { platform: "darwin", caps, terminal: { caps }, interactive: false, env: {} }));
    expect(value).toBe(3);
    expect(err).toContain(`foxden ${name}:`);
    expect(err).toContain("this machine is a Mac");
    expect(err).toContain(`foxden --host user@host ${name}`);
  });

  test("init reads main's top-level `caps` when no `terminal` is given — the Mac is judged from it", async () => {
    const mod = await import("../../src/commands/init/index.ts");
    const { value, err } = await captured(() => mod.run([], { caps: capsOn("darwin"), env: {} }));
    expect(value).toBe(3);
    expect(err).toContain("this machine is a Mac");
  });
});
