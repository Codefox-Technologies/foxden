import { describe, expect, test } from "bun:test";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { checkIdentity, pickBox, RENT_ONE, run as connect, probeHost } from "../../src/commands/connect.ts";
import { run as disconnect } from "../../src/commands/disconnect.ts";
import {
  clearConnection,
  connectionPath,
  readConnection,
  STALE_AFTER_DAYS,
  withSavedConnection,
  writeConnection,
} from "../../src/connection.ts";
import type { CommandRunner } from "../../src/ports/runner.ts";
import { RunnerError } from "../../src/ports/runner.ts";
import { FakeFs } from "../support/fake-runner.ts";
import { resolveCapabilities } from "../../src/term/capabilities.ts";
import { captured, NO, OK, res, sshBox, withTTY } from "../support/surface-io.ts";

const ENV = { HOME: "/home/mo" } as Record<string, string | undefined>;
const TTY_ENV = { ...ENV, CI: undefined };
const PIPE = resolveCapabilities({ argv: [], env: {}, isTTY: false });
/** The caps `main` would resolve for `argv` on a pipe. */
const capsFor = (argv: string[]) => resolveCapabilities({ argv, env: {}, isTTY: false });
const PATH = "/home/mo/.config/foxden/connection.json";
/** A box answering who-am-I as `user` (uid `uid`), plus `extra`; anything else exits 1. */
const userBox = (user = "root", uid = "0", extra = {}) => sshBox({ "id -un": res(`${user}\n`), "id -u": res(`${uid}\n`), ...extra }, NO);
const denied = (who: string) => sshBox({}, res("", 255, `${who}: Permission denied (publickey).\n`));
/** Offers `print` as the host key's fingerprint and refuses every ssh as an unknown host. */
const unknownHostRunner = (print: string): CommandRunner => ({
  async run(argv) {
    if (argv[0] === "ssh-keyscan") return res("h ssh-ed25519 AAAA\n");
    if (argv[0] === "ssh-keygen") return res(`256 SHA256:${print} h (ED25519)\n`);
    return res("", 255, "Host key verification failed.\n");
  },
});

describe("the connection file", () => {
  test("lives beside the credentials, and a corrupt one reads as not connected", async () => {
    expect(connectionPath(ENV)).toBe(PATH);
    expect(connectionPath({ HOME: "/home/mo", XDG_CONFIG_HOME: "/tmp/cfg" })).toBe("/tmp/cfg/foxden/connection.json");
    const fs = new FakeFs();
    expect(await readConnection(fs, ENV, PIPE)).toBeNull();
    fs.seed(PATH, "{not json");
    expect(await readConnection(fs, ENV, PIPE)).toBeNull();
    fs.seed(PATH, JSON.stringify({ identity: "/k" }));
    expect(await readConnection(fs, ENV, PIPE)).toBeNull();
  });

  test("round-trips, is written atomically and privately, and clears even when already gone", async () => {
    const fs = new FakeFs();
    await writeConnection(fs, ENV, { host: "deploy@h", identity: "/k", connectedAt: "2026-09-02T00:00:00Z" }, PIPE);
    expect(fs.atomicWrites).toContain(PATH);
    expect(fs.modeOf(PATH)).toBe(0o600);
    expect(await readConnection(fs, ENV, PIPE)).toEqual({ name: "h", host: "deploy@h", identity: "/k", connectedAt: "2026-09-02T00:00:00Z" });
    expect(await clearConnection(fs, ENV)).toBe(true);
    expect(await clearConnection(fs, ENV)).toBe(false);
    expect(await readConnection(fs, ENV, PIPE)).toBeNull();
  });

  test("withSavedConnection folds the box into argv as --host, and an explicit --host always wins", async () => {
    const fs = new FakeFs();
    expect(await withSavedConnection(["status"], fs, ENV, PIPE)).toEqual(["status"]);
    fs.seed(PATH, JSON.stringify({ host: "deploy@h", identity: "/k", connectedAt: "" }));
    expect(await withSavedConnection(["status", "--json"], fs, ENV, PIPE)).toEqual(["--host", "deploy@h", "--identity", "/k", "status", "--json"]);
    expect(await withSavedConnection(["--host", "root@other", "status"], fs, ENV, PIPE)).toEqual(["--host", "root@other", "status"]);
    expect(await withSavedConnection(["--host=root@other"], fs, ENV, PIPE)).toEqual(["--host=root@other"]);
  });
});

describe("foxden connect", () => {
  test("reaches the box as root, reports os and what is installed, and saves the connection", async () => {
    const box = userBox("root", "0", { "uname -srm": res("Linux 6.8.0-45-generic x86_64\n"), "test -e /opt/recall/.env": OK });
    const fs = new FakeFs();
    const { value: code, err: text } = await captured(() =>
      connect(["deploy@203.0.113.7", "--verbose"], { localRunner: box.runner, fs, env: ENV, now: () => new Date("2026-09-02T00:00:00Z") }),
    );
    expect(code).toBe(0);
    expect(text).toContain("Connected to deploy@203.0.113.7");
    expect(text).toContain("root: full control of that server (root)");
    expect(text).toContain("Linux 6.8.0-45-generic x86_64");
    expect(text).toContain("Arctic installed");
    expect(text).toContain("→ foxden checkup");
    expect(await readConnection(fs, ENV, PIPE)).toEqual({ name: "203.0.113.7", host: "deploy@203.0.113.7", connectedAt: "2026-09-02T00:00:00.000Z" });
    // Key auth only; the first exchange is the identity, not a mutation.
    expect(box.calls[0]!.argv).toContain("BatchMode=yes");
    expect(box.remote()[0]).toBe("id -un");
  });

  test("a non-root user with passwordless sudo is said so; one without is warned, loudly, with the next command", async () => {
    const sudoer = userBox("deploy", "1000", { "sudo -n true": OK, "uname -srm": res("Linux 6.8 x86_64\n") });
    const keyFs = new FakeFs();
    keyFs.seed("/k", "PRIVATE KEY", 0o600);
    const one = await captured(() => connect(["deploy@h", "--identity", "/k"], { localRunner: sudoer.runner, fs: keyFs, env: ENV }));
    expect(one.value).toBe(0);
    expect(one.err).toContain("deploy: with administrator rights when needed (passwordless sudo)");
    expect(sudoer.calls[0]!.argv).toEqual(expect.arrayContaining(["-i", "/k"]));
    // Asked as the connecting user — through sudo it would say root.
    expect(sudoer.remote()[0]).toBe("id -un");
    expect(sudoer.remote()).not.toContain("sudo -n -- id -un");

    // 11.6 (copy half): the warning names the next command.
    const plainUser = userBox("deploy", "1000", { "sudo -n true": res("", 1, "sudo: a password is required"), "uname -srm": res("Linux\n") });
    const two = await captured(() => connect(["deploy@203.0.113.7"], { localRunner: plainUser.runner, fs: new FakeFs(), env: ENV }));
    expect(two.value).toBe(0);
    expect(two.err).toContain("WITHOUT administrator rights");
    expect(two.err).toMatch(/(→|->) foxden connect root@203\.0\.113\.7/);
  });

  test("a box that cannot be reached is not saved, and ssh's own words are the reason", async () => {
    const box = denied("deploy@203.0.113.7");
    const fs = new FakeFs();
    const { value: code, err } = await captured(() => connect(["deploy@203.0.113.7"], { localRunner: box.runner, fs, env: ENV }));
    expect(code).toBe(1);
    // Plain sentence first, ssh's own words after.
    expect(err).toContain("Could not connect to deploy@203.0.113.7");
    expect(err).toContain("The server does not recognise this machine yet");
    expect(err).toContain("Permission denied (publickey).");
    expect(await readConnection(fs, ENV, PIPE)).toBeNull();
    // No sudo probe against a box ssh could not reach.
    expect(box.remote()).not.toContain("sudo -n true");
  });

  test("--jump threads through as ssh's -J and does not disturb the rest of the argv", async () => {
    const box = userBox();
    const { value } = await captured(() => connect(["deploy@10.0.0.7", "--jump", "jump@bastion"], { localRunner: box.runner, fs: new FakeFs(), env: ENV }));
    expect(value).toBe(0);
    // -J in its own argv slot, so a chain with `,` is never re-split.
    for (const call of box.calls) {
      expect(call.argv).toContain("-J");
      expect(call.argv[call.argv.indexOf("-J") + 1]).toBe("jump@bastion");
    }
  });

  test("a bad host spec and a missing ssh are refused before anything is tried", async () => {
    const box = sshBox({});
    await captured(async () => {
      expect(await connect(["-oProxyCommand=evil"], { localRunner: box.runner, fs: new FakeFs(), env: ENV })).toBe(2);
      expect(await connect(["host:99999"], { localRunner: box.runner, fs: new FakeFs(), env: ENV })).toBe(1);
    });
    expect(box.calls.length).toBe(0);

    const noSsh: CommandRunner = {
      async run(argv) {
        throw new RunnerError("failed to spawn", argv, "spawn", { code: "ENOENT" });
      },
    };
    await expect(probeHost("deploy@h", undefined, noSsh, {}, "linux")).rejects.toThrow(/ssh is not installed/);
  });

  test("\"rent a new server…\" is offered even with nothing known, and hands over to `foxden cloud`", async () => {
    let offered: string[] = [];
    let rentHint = "";
    expect(
      await pickBox([], null, {
        offerRent: true,
        choose: async (opts) => {
          offered = opts.options.map((o) => o.value);
          rentHint = opts.options.find((o) => o.value === RENT_ONE)!.hint ?? "";
          return RENT_ONE;
        },
      }),
    ).toBe(RENT_ONE);
    // Nothing known: renting first, holding the cursor.
    expect(offered).toEqual([RENT_ONE, "\u0000type"]);
    // The hint names the clouds foxden rents from, not a list that has outrun them.
    expect(rentHint).toContain("Hetzner Cloud");
    expect(rentHint).not.toContain("AWS");

    const rented: Array<{ home: string; args: string[]; next: string }> = [];
    const rentWith = (args: string[], forInit?: { products?: string }) =>
      connect(args, {
        localRunner: sshBox({}, NO).runner,
        fs: new FakeFs(),
        env: TTY_ENV,
        discover: async () => [],
        choose: async () => RENT_ONE,
        rent: async (_caps, env, a, next) => {
          rented.push({ home: env.HOME ?? "", args: a, next });
          return 7;
        },
        ...(forInit ? { forInit } : {}),
      });
    await withTTY(() =>
      captured(async () => {
        // Whatever the rental answered is connect's answer: it saved the box itself, or said why not.
        expect(await rentWith([])).toBe(7);
        // The switches go with it, and from init, the products init will install — and no next-step lines.
        await rentWith(["--offline", "--no-anim"]);
        await rentWith([], { products: "fennec,corsac" });
      }),
    );
    expect(rented).toEqual([
      { home: ENV.HOME!, args: [], next: "say" },
      { home: ENV.HOME!, args: ["--offline", "--no-anim"], next: "say" },
      { home: ENV.HOME!, args: ["--products", "fennec,corsac"], next: "init" },
    ]);
  });

  test("every ssh in a run shares one authenticated connection, in a directory made first", async () => {
    // A real, SHORT dir: ssh refuses a ControlPath missing its parent AND one too
    // long; /tmp isolates the first.
    const home = await mkdtemp("/tmp/foxden-cm-");
    const box = userBox();
    await captured(() => connect(["root@h"], { localRunner: box.runner, fs: new FakeFs(), env: { ...ENV, XDG_CONFIG_HOME: home } }));
    const argv = box.calls[0]!.argv;
    expect(argv).toContain("ControlMaster=auto");
    expect(argv).toContain("ControlPersist=60");
    const socket = argv[argv.indexOf("-S") + 1]!;
    expect(socket.startsWith(`${home}/foxden/cm/`)).toBe(true);
    expect(await stat(`${home}/foxden/cm`).then((s) => s.isDirectory())).toBe(true);
    expect(box.calls.every((c) => c.argv[c.argv.indexOf("-S") + 1] === socket)).toBe(true);
    await rm(home, { recursive: true, force: true });
  });

  test("a home that cannot hold the socket costs sharing, not the connection", async () => {
    const box = userBox();
    // A file where the socket dir goes: mkdir fails, the command still connects.
    const file = join(await mkdtemp("/tmp/foxden-cm-"), "cfg");
    await writeFile(file, "");
    const { value } = await captured(() => connect(["root@h"], { localRunner: box.runner, fs: new FakeFs(), env: { ...ENV, XDG_CONFIG_HOME: file } }));
    expect(value).toBe(0);
    expect(box.calls[0]!.argv).not.toContain("ControlMaster=auto");
  });

  test("a server this machine has never met: the fingerprint is shown, and only a yes trusts it", async () => {
    const scripted = () => {
      const calls: string[][] = [];
      const answers: Record<string, string> = {
        "ssh-keyscan": "h ssh-ed25519 AAAAC3\n",
        "ssh-keygen": "256 SHA256:REALBOXFINGERPRINT h (ED25519)\n",
        "id -un": "deploy\n",
        "id -u": "0\n",
      };
      const runner: CommandRunner = {
        async run(argv) {
          calls.push(argv);
          if (argv[0] !== "ssh") return argv[0]! in answers ? res(answers[argv[0]!]) : NO;
          if (!argv.includes("StrictHostKeyChecking=accept-new")) return res("", 255, "Host key verification failed.\n");
          return argv.at(-1)! in answers ? res(answers[argv.at(-1)!]) : NO;
        },
      };
      return { runner, calls };
    };
    const refused = scripted();
    const fsNo = new FakeFs();
    const no = await withTTY(() =>
      captured(() => connect(["deploy@h"], { localRunner: refused.runner, fs: fsNo, env: TTY_ENV, confirm: async () => false })),
    );
    expect(no.value).toBe(1);
    expect(no.err).toContain("SHA256:REALBOXFINGERPRINT");
    expect(no.err).toContain("never talked to that server before");
    expect(no.err).toContain("Whoever set the server up can read you the same line");
    expect(await readConnection(fsNo, ENV, PIPE)).toBeNull();

    const accepted = scripted();
    const fsYes = new FakeFs();
    const asked: string[] = [];
    const yes = await withTTY(() =>
      captured(() =>
        connect(["deploy@h"], { localRunner: accepted.runner, fs: fsYes, env: TTY_ENV, confirm: async (message) => (asked.push(message), true) }),
      ),
    );
    expect(yes.value).toBe(0);
    expect(asked).toEqual(["Does that match what you were told?"]);
    expect((await readConnection(fsYes, ENV, PIPE))!.host).toBe("deploy@h");
    expect(accepted.calls.some((argv) => argv.includes("StrictHostKeyChecking=accept-new"))).toBe(true);
  });

  test("--trust-host-key answers that question ahead of time; a pipe says how", async () => {
    const box = userBox();
    expect((await captured(() => connect(["root@h", "--trust-host-key"], { localRunner: box.runner, fs: new FakeFs(), env: ENV }))).value).toBe(0);
    expect(box.calls[0]!.argv).toContain("StrictHostKeyChecking=accept-new");

    // Non-interactive and untrusted: show the fingerprint, name the flag, don't ask.
    const pipe = await captured(() => connect(["root@h"], { localRunner: unknownHostRunner("PIPEPRINT"), fs: new FakeFs(), env: ENV }));
    expect(pipe.value).toBe(1);
    expect(pipe.err).toContain("SHA256:PIPEPRINT");
    expect(pipe.err).toContain("--trust-host-key");
  });

  test("--json prints the probe as one document", async () => {
    const box = userBox("root", "0", { "uname -srm": res("Linux 6 aarch64\n") });
    const { value, out } = await captured(() => connect(["root@h", "--json"], { localRunner: box.runner, fs: new FakeFs(), env: ENV }));
    expect(value).toBe(0);
    // Against sshBox's empty-stdout fallback every hostFacts reader is "unknown".
    const doc = JSON.parse(out);
    expect(doc).toMatchObject({ connected: true, host: "root@h", identity: null, user: "root", access: "root", os: "Linux 6 aarch64", installed: [] });
    expect(doc).toHaveProperty("hostFacts");
  });
});

describe("foxden disconnect", () => {
  test("forgets the box and says which; twice is fine", async () => {
    const fs = new FakeFs();
    fs.seed(PATH, JSON.stringify({ host: "deploy@h", connectedAt: "" }));
    const first = await captured(() => disconnect([], { fs, env: ENV }));
    expect(first.value).toBe(0);
    expect(first.err).toContain("Disconnected from deploy@h");
    expect(await readConnection(fs, ENV, PIPE)).toBeNull();
    const second = await captured(() => disconnect([], { fs, env: ENV }));
    expect(second.value).toBe(0);
    expect(second.err).toContain("Not connected to any box");
  });
});

describe("the identity file is read the way `ssh -i` will read it", () => {
  // The prompt took anything: a pasted `cat id_rsa.pub` was saved as `identity`,
  // where ssh wants a FILENAME — and the agent made it work anyway.
  const keyFs = () => {
    const fs = new FakeFs();
    fs.seed("/home/mo/.ssh/id_ed25519", "PRIVATE", 0o600);
    fs.seed("/home/mo/.ssh/id_ed25519.pub", "ssh-ed25519 AAAA…", 0o644);
    return fs;
  };

  test("blank means the default key or the agent; a path that exists is taken, with ~ expanded (no shell will do it)", async () => {
    expect(await checkIdentity("  ", keyFs(), ENV)).toEqual({ ok: true, path: undefined });
    expect(await checkIdentity("~/.ssh/id_ed25519", keyFs(), ENV)).toEqual({ ok: true, path: "/home/mo/.ssh/id_ed25519" });
  });

  test.each([
    // Pasted key material is named as such, not reported as a missing file.
    ["ssh-rsa AAAAB3NzaC1yc2E… mo@example.com", ["the key's contents"]],
    // A private key pasted whole is the same mistake.
    ["-----BEGIN OPENSSH PRIVATE KEY-----", []],
    // The .pub half is refused, and the private one offered when it is there.
    ["/home/mo/.ssh/id_ed25519.pub", ["PUBLIC half", "/home/mo/.ssh/id_ed25519"]],
    ["/no/such/key", ["/no/such/key"]],
  ])("%p is refused, saying why", async (given, words) => {
    const r = await checkIdentity(given, keyFs(), ENV);
    expect(r.ok).toBe(false);
    for (const w of words) expect(r.ok ? "" : r.why).toContain(w);
  });

  test("--identity with no file behind it is refused before ssh is spawned", async () => {
    const box = sshBox({});
    const { value } = await captured(() => connect(["deploy@h", "--identity", "/no/such/key"], { localRunner: box.runner, fs: keyFs(), env: ENV }));
    expect(value).toBe(2);
    expect(box.calls).toHaveLength(0);
  });
});

/** 05 summary, the half `--where` misses: the operator with a decommissioned box
 * never thinks to ask. `withSavedConnection` is the one funnel turning a bare
 * `foxden restart` into `--host <saved>`, so the age is said there. */
describe("withSavedConnection warns when the saved box has gone stale", () => {
  const NOW = new Date("2026-09-04T00:00:00.000Z");
  const at = (days: number) => new Date(NOW.getTime() - days * 86_400_000).toISOString();
  /** One saved connection; each case uses its own host — the warning is once per box per process. */
  const saved = (host: string, connectedAt: string): FakeFs => {
    const fs = new FakeFs();
    fs.seed(PATH, JSON.stringify({ host, connectedAt }));
    return fs;
  };
  const fold = (fs: FakeFs, argv: string[]) => withSavedConnection(argv, fs, ENV, capsFor(argv), () => NOW);

  test("a connection saved this week says nothing", async () => {
    const { value, err } = await captured(() => fold(saved("deploy@fresh", at(3)), ["restart"]));
    expect(value).toEqual(["--host", "deploy@fresh", "restart"]);
    expect(err).toBe("");
  });

  test("a stale one names the box, its age and a remedy", async () => {
    const { value, err } = await captured(() => fold(saved("deploy@stale", at(STALE_AFTER_DAYS + 80)), ["restart"]));
    expect(value).toEqual(["--host", "deploy@stale", "restart"]);
    const text = err.replace(/->/g, "→");
    expect(text).toContain("deploy@stale");
    expect(text).toContain("94 days ago");
    expect(text).toContain("→ foxden connect --where");
    expect(text).toContain("→ foxden connect deploy@stale");
  });

  test("said once per box, not once per launcher turn", async () => {
    const fs = saved("deploy@repeat", at(60));
    const { err } = await captured(async () => {
      await fold(fs, ["restart"]);
      await fold(fs, ["status"]);
    });
    expect(err.split("deploy@repeat, saved").length - 1).toBe(1);
  });

  // --json: prose on either stream is a corrupt document. --quiet: an operator who asked for silence gets it.
  test.each([
    ["deploy@json", ["status", "--json"]],
    ["deploy@quiet", ["status", "--quiet"]],
  ])("%p says nothing on either stream", async (host, argv) => {
    const { err, out } = await captured(() => fold(saved(host, at(60)), argv));
    expect(err).toBe("");
    expect(out).toBe("");
  });
});
