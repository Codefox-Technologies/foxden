/**
 * Is this machine the server? (`src/local-box.ts`). Audit 20.F3 still holds — a Linux workstation, WSL or a CI
 * container is never assumed to be a box — but a machine foxden already installed onto is one without
 * `FOXDEN_LOCAL=1`, and a machine that looks like a server is offered, never assumed.
 */
import "../support/pin-terminal.ts";
import { describe, expect, test } from "bun:test";
import { run as init } from "../../src/commands/init/index.ts";
import { refuseOnLaptop, serverSignals } from "../../src/commands/laptop.ts";
import { INSTALL_RECORD_PATH } from "../../src/install-record.ts";
import { detectLocalBox, installedHere, looksLikeServer, withDetectedBox } from "../../src/local-box.ts";
import { scriptedAsk } from "../../src/term/ask.ts";
import { resolveCapabilities } from "../../src/term/capabilities.ts";
import { FakeFs } from "../support/fake-runner.ts";
import { withStderr } from "../support/stderr.ts";

const SSH = { SSH_CONNECTION: "203.0.113.9 50122 10.0.0.5 22" };

describe("installed here", () => {
  test("the install record, or a product's .env where its manifest puts it — legacy dirs included", async () => {
    expect(await installedHere(new FakeFs())).toBe(false);
    const record = new FakeFs();
    record.seed(INSTALL_RECORD_PATH, "{}");
    expect(await installedHere(record)).toBe(true);
    const legacy = new FakeFs();
    legacy.seed("/opt/codefox-recall/.env", "STACK_NAME=codefox-recall\n");
    expect(await installedHere(legacy)).toBe(true);
    // A directory with no .env is not an install.
    const empty = new FakeFs();
    empty.seed("/opt/recall/docker-compose.yml", "");
    expect(await installedHere(empty)).toBe(false);
  });

  test("installed wins over every other sign, on Linux only", async () => {
    const fs = new FakeFs();
    fs.seed("/opt/corsac/.env", "");
    expect(await detectLocalBox({ DISPLAY: ":0" }, "linux", fs)).toBe("installed");
    expect(await detectLocalBox({}, "darwin", fs)).toBeNull();
  });

  test("the environment gains the opt-in only when foxden installed here, and an operator's own value is kept", async () => {
    const fs = new FakeFs();
    fs.seed(INSTALL_RECORD_PATH, "{}");
    expect((await withDetectedBox({}, "linux", fs)).FOXDEN_LOCAL).toBe("1");
    expect((await withDetectedBox({ FOXDEN_LOCAL: "0" }, "linux", fs)).FOXDEN_LOCAL).toBe("0");
    expect((await withDetectedBox({}, "darwin", fs)).FOXDEN_LOCAL).toBeUndefined();
    // Looking like a server is not enough to act on.
    expect((await withDetectedBox(SSH, "linux", new FakeFs())).FOXDEN_LOCAL).toBeUndefined();
  });
});

describe("looks like a server", () => {
  test("Linux reached over SSH, with no desktop, CI, WSL or container", async () => {
    expect(await looksLikeServer(SSH, "linux", new FakeFs())).toBe(true);
    expect(await detectLocalBox(SSH, "linux", new FakeFs())).toBe("server");
    expect(await looksLikeServer({}, "linux", new FakeFs())).toBe(false); // a local console
    expect(await looksLikeServer(SSH, "darwin", new FakeFs())).toBe(false);
    for (const not of [{ DISPLAY: ":0" }, { WAYLAND_DISPLAY: "wayland-0" }, { CI: "true" }, { GITHUB_ACTIONS: "true" }, { WSL_DISTRO_NAME: "Ubuntu" }]) {
      expect(serverSignals({ ...SSH, ...not })).toBe(false);
    }
    const container = new FakeFs();
    container.seed("/.dockerenv", "");
    expect(await looksLikeServer(SSH, "linux", container)).toBe(false);
  });

  test("a refusal there offers running it here first; elsewhere the opt-in stays last and guarded", async () => {
    const caps = resolveCapabilities({ argv: [], env: {}, isTTY: false, platform: "linux" });
    const target = { host: null } as never;
    const [, serverText] = await withStderr(async () =>
      refuseOnLaptop({ command: "foxden status", verb: "reads", target, injectedRunner: false, caps, env: SSH }),
    );
    const lines = serverText.split("\n").filter((l) => l.includes("→"));
    expect(lines[0]).toContain("FOXDEN_LOCAL=1 foxden status");
    expect(lines[0]).toContain("this looks like the server");
    expect(serverText).toContain("this machine looks like one, but is only used when you say so");
    const [, desk] = await withStderr(async () =>
      refuseOnLaptop({ command: "foxden status", verb: "reads", target, injectedRunner: false, caps, env: {} }),
    );
    expect(desk.split("\n").filter((l) => l.includes("→")).at(-1)).toContain("only if THIS machine is the server");
  });
});

describe("init on what looks like a server, with no box named", () => {
  const linuxTty = { caps: resolveCapabilities({ argv: [], env: {}, isTTY: true, platform: "linux" }) };

  test("asks once whether to install here; no goes on to the usual picker", async () => {
    const ask = scriptedAsk([false]);
    let picked = 0;
    const [code] = await withStderr(() =>
      init(["--products", "arctic"], { env: SSH, terminal: linuxTty, ask, localFs: new FakeFs(), connect: async () => (picked++, 130) }),
    );
    expect(ask.asked.map((a) => a.kind)).toEqual(["confirm"]);
    expect(ask.asked[0]!.message).toContain("This looks like a server");
    expect(picked).toBe(1);
    expect(code).toBe(130);
  });

  test("FOXDEN_LOCAL=0 turns the offer off: straight to the picker", async () => {
    const ask = scriptedAsk([]);
    let picked = 0;
    await withStderr(() => init(["--products", "arctic"], { env: { ...SSH, FOXDEN_LOCAL: "0" }, terminal: linuxTty, ask, localFs: new FakeFs(), connect: async () => (picked++, 130) }));
    expect(ask.asked).toEqual([]);
    expect(picked).toBe(1);
  });

  test("not over SSH (a workstation's own console): no question, straight to the picker", async () => {
    const ask = scriptedAsk([]);
    let picked = 0;
    await withStderr(() => init(["--products", "arctic"], { env: {}, terminal: linuxTty, ask, localFs: new FakeFs(), connect: async () => (picked++, 130) }));
    expect(ask.asked).toEqual([]);
    expect(picked).toBe(1);
  });
});
