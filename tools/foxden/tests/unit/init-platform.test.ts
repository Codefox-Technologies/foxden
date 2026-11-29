import "../support/pin-terminal.ts";
import { describe, expect, test } from "bun:test";
import { run as init } from "../../src/commands/init/index.ts";
import { resolveCapabilities } from "../../src/term/capabilities.ts";
import { connectsFirst, LOCAL_OPT_IN_VAR } from "../../src/commands/laptop.ts";
import { withStderr } from "../support/stderr.ts";
import { FakeFs } from "../support/fake-runner.ts";
import { ok } from "../support/ops-box.ts";

/** The terminal a Mac would resolve — `platform` comes from caps (plan §10b), so `process.platform` is irrelevant below. */
const mac = { caps: resolveCapabilities({ argv: ["--non-interactive"], env: {}, isTTY: false, platform: "darwin" }) };

describe("foxden init on a machine that is not a Linux server", () => {
  test("refuses before asking a single question, and says what to do instead", async () => {
    // No runner injected: the real local box is the target, and it is a Mac.
    const [code, text] = await withStderr(() => init(["--non-interactive", "--products", "fennec"], { env: {}, terminal: mac }));
    expect(code).toBe(3);
    expect(text).toContain("installs onto a Linux server, and this machine is a Mac");
    expect(text).toContain("foxden connect user@host");
    expect(text).toContain("foxden --host user@host init");
    // Nothing else ran — no "answers are missing", no preflight.
    expect(text).not.toContain("required answers");
  });

  test("a connected box is the target, so the laptop's platform is irrelevant", async () => {
    // `--host` names a box; the wizard proceeds to its questions and, being non-interactive with none supplied, stops there — so it got past the platform gate.
    // The box's filesystem is a fake: the registry-login lookup (init/detect.ts) reads it before the answers are
    // judged, and the real `--host` one is ssh to an unroutable TEST-NET address, which hung this test past 5 s.
    const [code, text] = await withStderr(() =>
      init(["--host", "deploy@203.0.113.7", "--non-interactive"], { env: {}, terminal: mac, fs: new FakeFs() }),
    );
    expect(code).toBe(2);
    expect(text).toContain("required answers are missing");
    expect(text).not.toContain("installs onto a Linux server");
  });

  test("the platform and the opt-in are the ones caps and deps.env carry — never process.*", async () => {
    const linux = { caps: resolveCapabilities({ argv: ["--non-interactive"], env: {}, isTTY: false, platform: "linux" }) };
    // A Linux box that opted in, with no runner: past the platform gate and on to the box's own read-only probes — the Mac never gets there.
    const [code, text] = await withStderr(() =>
      init(["--non-interactive", "--products", "fennec"], { env: { [LOCAL_OPT_IN_VAR]: "1" }, terminal: linux }),
    );
    expect(code).not.toBe(3);
    expect(text).not.toContain("installs onto a Linux server");
  });
});


describe("foxden init with no box, run by a person", () => {
  const macTty = { caps: resolveCapabilities({ argv: [], env: {}, isTTY: true, platform: "darwin" }) };

  test("connects first instead of refusing — and a cancelled pick is a cancelled init", async () => {
    let asked = 0;
    const [code, text] = await withStderr(() =>
      init(["--products", "arctic"], { env: {}, terminal: macTty, connect: async () => (asked++, 130) }),
    );
    expect(asked).toBe(1);
    expect(code).toBe(130);
    expect(text).toContain("No server connected yet. Pick the one to install on.");
    expect(text).not.toContain("installs onto a Linux server");
  });

  test("a connect that saved nothing still meets the refusal, never this laptop", async () => {
    const [code, text] = await withStderr(() =>
      init(["--products", "arctic"], { env: {}, terminal: macTty, connect: async () => 0 }),
    );
    expect(code).toBe(3);
    expect(text).toContain("installs onto a Linux server");
  });

  test("only on a terminal, never under --json, and never when a box is already named", () => {
    const tty = macTty.caps;
    expect(connectsFirst({ hasHost: false, caps: tty, json: false, env: {} })).toBe(true);
    expect(connectsFirst({ hasHost: true, caps: tty, json: false, env: {} })).toBe(false);
    expect(connectsFirst({ hasHost: false, caps: tty, json: true, env: {} })).toBe(false);
    expect(connectsFirst({ hasHost: false, caps: mac.caps, json: false, env: {} })).toBe(false);
    // This Linux machine IS the box by opt-in: there is nothing to pick.
    const linuxTty = resolveCapabilities({ argv: [], env: {}, isTTY: true, platform: "linux" });
    expect(connectsFirst({ hasHost: false, caps: linuxTty, json: false, env: { [LOCAL_OPT_IN_VAR]: "1" } })).toBe(false);
    expect(connectsFirst({ hasHost: false, caps: linuxTty, json: false, env: {} })).toBe(true);
  });
});

/**
 * Round 6. `foxden init --host <box> --non-interactive` with a missing answer used
 * to make ~40 SSH round trips to the box before telling the caller its argv was
 * wrong: 11.9's preflight hoist gated the *refusal* on an interview being present,
 * but not the *probe*. It hung CI — the fixture host 203.0.113.7 is RFC 5737
 * TEST-NET and deliberately unroutable — and went unnoticed locally, where the dev
 * container has no `ssh` binary at all: the machine hid the bug. This asserts the
 * timing, not the wording, so it fails if the probe moves back above the answer check.
 */
describe("a non-interactive init judges its argv before it touches the box", () => {
  test("a missing answer is reported without a single command reaching the box", async () => {
    const calls: string[][] = [];
    const runner = {
      run: async (argv: readonly string[]) => {
        calls.push([...argv]);
        return ok();
      },
    };
    const [code, text] = await withStderr(() =>
      // An injected runner does not cover the box's files: `--host` still builds its own ssh-backed fs, which the
      // registry-login lookup (init/detect.ts) reads. A fake box keeps that read off the network.
      init(["--host", "deploy@203.0.113.7", "--non-interactive"], { env: {}, terminal: mac, runner: runner as never, fs: new FakeFs() }),
    );
    expect(code).toBe(2);
    expect(text).toContain("required answers are missing");
    // The point of the test: nothing was asked of the box first.
    expect(calls).toEqual([]);
  });
});
