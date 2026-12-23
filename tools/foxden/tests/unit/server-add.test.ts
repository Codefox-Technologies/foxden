/**
 * `foxden server add`: from an address and whatever a person signs in with, to a server every command works on. ssh is
 * played by a small server that knows some keys, takes a password or not, and shows its fingerprint.
 */
import "../support/pin-terminal.ts";
import { expect, test } from "bun:test";
import { run, type ConnectDeps } from "../../src/commands/connect.ts";
import type { CommandRunner } from "../../src/ports/runner.ts";
import { scriptedAsk } from "../../src/term/ask.ts";
import { captureJson } from "../../src/term/json.ts";
import { PIPE_CAPS, TTY_CAPS } from "../support/caps.ts";
import { FakeFs } from "../support/fake-runner.ts";
import { captured, failed, ok } from "../support/ops-box.ts";

const HOME = "/home/bea";
const PUBLIC = "ssh-ed25519 AAAAbea bea@laptop";
const FINGERPRINT = "SHA256:0123456789abcdefghijklmnopqrstuvwxyzABCDEFG";

/** `opens`: who may sign in with this computer's key. `met`: its host key is already trusted; "another": another server's is. */
function lab(opts: { opens?: string[]; met?: boolean | "another"; password?: string | null; answers?: unknown[]; terminal?: boolean }) {
  const opens = new Set(opts.opens ?? []);
  let met = opts.met ?? false;
  const tried: string[] = [];
  const typed: string[][] = [];
  const forgotten: string[] = [];
  const fs = new FakeFs();
  fs.seed(`${HOME}/.ssh/id_ed25519.pub`, `${PUBLIC}\n`);
  const localRunner: CommandRunner = {
    run: async (argv) => {
      if (argv[0] === "ssh-keyscan") return ok("203.0.113.7 ssh-ed25519 AAAAhost\n");
      if (argv[0] === "ssh-keygen" && argv[1] === "-R") {
        forgotten.push(argv[2]!);
        met = false;
        return ok();
      }
      if (argv[0] === "ssh-keygen") return ok(`256 ${FINGERPRINT} 203.0.113.7 (ED25519)\n`);
      if (argv[0] !== "ssh") return failed("not here", 127);
      const who = argv[argv.indexOf("--") + 1]!;
      const command = argv.at(-1)!;
      if (command === "id -un") tried.push(who);
      // As ssh says it: both end with the same line, and a changed key is refused whatever was accepted.
      if (met === "another") return failed("@    WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!     @\nHost key verification failed.", 255);
      if (!met && !argv.includes("StrictHostKeyChecking=accept-new")) return failed("Host key verification failed.", 255);
      met = true;
      if (!opens.has(who)) return failed(`${who}: Permission denied (publickey,password).`, 255);
      const user = who.split("@")[0]!;
      if (command === "id -un") return ok(`${user}\n`);
      if (command === "id -u") return ok(user === "root" ? "0\n" : "1000\n");
      if (command === "uname -srm") return ok("Linux 6.8.0 x86_64\n");
      return failed("", 1);
    },
  };
  const ask = scriptedAsk(opts.answers ?? []);
  const deps: ConnectDeps = {
    localRunner,
    fs,
    env: { HOME, USER: "bea", FOXDEN_SSH_MUX: "0" },
    caps: opts.terminal === false ? PIPE_CAPS : TTY_CAPS,
    ask,
    discover: async () => [],
    spawn: async (argv) => {
      typed.push(argv);
      if (opts.password == null) return 255;
      opens.add(argv[argv.indexOf("--") + 1]!);
      return 0;
    },
  };
  const saved = async (): Promise<unknown> => ((await fs.exists(`${HOME}/.config/foxden/connection.json`)) ? JSON.parse(await fs.readFile(`${HOME}/.config/foxden/connection.json`)).boxes : null);
  return { deps, ask, tried, typed, forgotten, saved };
}

test("an address is enough for a server that knows this computer: root is tried first, then the person's own name", async () => {
  const root = lab({ opens: ["root@203.0.113.7"], met: true });
  expect((await captured(() => run(["203.0.113.7"], root.deps))).value).toBe(0);
  expect(await root.saved()).toMatchObject([{ host: "root@203.0.113.7", name: "203.0.113.7" }]);
  const own = lab({ opens: ["203.0.113.7"], met: true });
  expect((await captured(() => run(["203.0.113.7"], own.deps))).value).toBe(0);
  expect(own.tried).toEqual(["root@203.0.113.7", "203.0.113.7"]);
  expect(await own.saved()).toMatchObject([{ host: "203.0.113.7" }]);
});

test("a new server: its fingerprint is shown and waits for a yes, and only then is its password typed, to ssh itself", async () => {
  const box = lab({ password: "from-the-mail", answers: ["203.0.113.7", true, "password", "root"] });
  const { value: code, err } = await captured(() => run([], box.deps));
  expect(code).toBe(0);
  expect(err).toContain(FINGERPRINT);
  expect(box.ask.asked.map((a) => a.kind)).toEqual(["text", "confirm", "select", "text"]);
  const [ssh] = box.typed;
  // No key is offered and no unknown host is trusted where a password is about to be typed.
  expect(ssh).toContain("StrictHostKeyChecking=yes");
  expect(ssh).not.toContain("BatchMode=yes");
  expect(ssh!.at(-1)).toContain(PUBLIC);
  expect(JSON.stringify(ssh)).not.toContain("from-the-mail");
  expect(await box.saved()).toMatchObject([{ host: "root@203.0.113.7" }]);

  const stranger = lab({ password: "from-the-mail", answers: [false] });
  expect((await captured(() => run(["203.0.113.7"], stranger.deps))).value).toBe(1);
  expect(stranger.typed).toEqual([]);
  expect(await stranger.saved()).toBeNull();
});

test("another server at a known address is said to be one, and the old one is forgotten only on a yes", async () => {
  const box = lab({ opens: ["root@203.0.113.7"], met: "another", answers: [true] });
  const { value: code, err } = await captured(() => run(["203.0.113.7"], box.deps));
  expect(err).toContain("is not the server this computer met there before");
  expect(err).toContain(FINGERPRINT);
  expect(code).toBe(0);
  expect(box.forgotten).toEqual(["203.0.113.7"]);

  const no = lab({ opens: ["root@203.0.113.7"], met: "another", answers: [false] });
  expect((await captured(() => run(["203.0.113.7"], no.deps))).value).toBe(1);
  // Nor does a script that trusts new servers ahead of time get to accept a changed one.
  const script = lab({ opens: ["root@203.0.113.7"], met: "another", terminal: false });
  expect((await captured(() => run(["root@203.0.113.7", "--trust-host-key"], script.deps))).value).toBe(1);
  expect([...no.forgotten, ...script.forgotten]).toEqual([]);
  expect([await no.saved(), await script.saved()]).toEqual([null, null]);
});

test("a password the server does not take leaves nothing saved, and says what else there is", async () => {
  const box = lab({ met: true, password: null, answers: ["password", "root"] });
  const { value: code, err } = await captured(() => run(["203.0.113.7"], box.deps));
  expect(code).not.toBe(0);
  expect(err).toContain("run foxden there");
  expect(await box.saved()).toBeNull();
});

test("a script gets exactly what it wrote: one try as that user, and the fingerprint in the document instead of a question", async () => {
  const box = lab({ opens: ["root@203.0.113.7"], terminal: false });
  const [code, docs] = await captureJson(() => captured(() => run(["203.0.113.7", "--json"], box.deps)).then((r) => r.value));
  expect(code).toBe(1);
  expect(docs).toMatchObject([{ ok: false, connected: false, kind: "host-key-unknown", fingerprint: FINGERPRINT }]);
  expect(box.tried).toEqual(["203.0.113.7"]);
  expect(await box.saved()).toBeNull();
});
