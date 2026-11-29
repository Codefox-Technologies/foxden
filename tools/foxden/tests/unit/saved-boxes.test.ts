// Saved boxes: `connect` keeps every box it reached, `use` switches the active
// one, `--box <name>` aims one command, `disconnect` forgets one or all.
import { describe, expect, test } from "bun:test";
import { run as disconnect } from "../../src/commands/disconnect.ts";
import { run as use } from "../../src/commands/use.ts";
import {
  BoxChoiceError,
  defaultBoxName,
  forgetBox,
  readBoxes,
  readConnection,
  saveBox,
  useBox,
  withSavedConnection,
} from "../../src/connection.ts";
import { argsFor, COMMAND_NAMES } from "../../src/main.ts";
import { resolveCapabilities } from "../../src/term/capabilities.ts";
import { FakeFs } from "../support/fake-runner.ts";
import { captureConsole } from "../support/capture.ts";
import { during } from "../support/surface-io.ts";

const ENV = { HOME: "/home/mo" } as Record<string, string | undefined>;
const PIPE = resolveCapabilities({ argv: [], env: {}, isTTY: false });
const TTY = resolveCapabilities({ argv: [], env: {}, isTTY: true });
const PATH = "/home/mo/.config/foxden/connection.json";
const AT = "2026-09-14T00:00:00.000Z";

function capture() {
  const c = captureConsole();
  const strip = (xs: string[]) => xs.join("").replace(/\x1b\[[0-9;]*m/g, "");
  return {
    restore: c.restore,
    err: () => strip(c.err),
    json: () => JSON.parse(strip(c.out)) as Record<string, unknown>,
  };
}

async function twoBoxes(): Promise<FakeFs> {
  const fs = new FakeFs();
  await saveBox(fs, ENV, { host: "deploy@prod-box", connectedAt: AT }, PIPE);
  await saveBox(fs, ENV, { host: "deploy@198.51.100.77", identity: "/k", name: "zed-meet", connectedAt: AT }, PIPE);
  return fs;
}

describe("the saved-boxes file", () => {
  test("a box is named after its host, without user or port", () => {
    expect(defaultBoxName("deploy@prod-box:2222")).toBe("prod-box");
    expect(defaultBoxName("vps.example.com")).toBe("vps.example.com");
    expect(defaultBoxName("root@[2001:db8::1]:22")).toBe("2001-db8-1");
  });

  test("the one-box file older builds wrote reads as that box, active", async () => {
    const fs = new FakeFs();
    fs.seed(PATH, JSON.stringify({ host: "deploy@h:2222", identity: "/k", connectedAt: AT }));
    expect(await readBoxes(fs, ENV, PIPE)).toEqual({
      active: "h",
      boxes: [{ name: "h", host: "deploy@h:2222", identity: "/k", connectedAt: AT }],
    });
  });

  test("connecting a second box keeps the first, and the newest is active", async () => {
    const fs = await twoBoxes();
    const saved = await readBoxes(fs, ENV, PIPE);
    expect(saved.active).toBe("zed-meet");
    expect(saved.boxes.map((b) => b.name)).toEqual(["prod-box", "zed-meet"]);
    expect(fs.modeOf(PATH)).toBe(0o600);
    // Reconnecting a saved host without --name keeps the name it had.
    await saveBox(fs, ENV, { host: "deploy@198.51.100.77", connectedAt: AT }, PIPE);
    expect((await readBoxes(fs, ENV, PIPE)).boxes.map((b) => b.name)).toEqual(["prod-box", "zed-meet"]);
  });

  test("use switches the active box; an unsaved name changes nothing", async () => {
    const fs = await twoBoxes();
    expect((await useBox(fs, ENV, PIPE, "prod-box"))?.host).toBe("deploy@prod-box");
    expect((await readConnection(fs, ENV, PIPE))?.name).toBe("prod-box");
    expect(await useBox(fs, ENV, PIPE, "nope")).toBeNull();
    expect((await readConnection(fs, ENV, PIPE))?.name).toBe("prod-box");
  });

  test("forgetting the active box leaves none active; forgetting the last takes the file", async () => {
    const fs = await twoBoxes();
    const first = await forgetBox(fs, ENV, PIPE);
    expect(first.forgot?.name).toBe("zed-meet");
    expect(first.left.active).toBeNull();
    expect(await readConnection(fs, ENV, PIPE)).toBeNull();
    await forgetBox(fs, ENV, PIPE, "prod-box");
    expect(await fs.exists(PATH)).toBe(false);
  });
});

describe("--box aims one command at a saved box", () => {
  test("it folds in that box's host and identity, and the active box is untouched", async () => {
    const fs = await twoBoxes();
    await useBox(fs, ENV, PIPE, "prod-box");
    expect(await withSavedConnection(["--box", "zed-meet", "status"], fs, ENV, PIPE)).toEqual([
      "--host", "deploy@198.51.100.77", "--identity", "/k", "status",
    ]);
    expect(await withSavedConnection(["status", "--box=prod-box"], fs, ENV, PIPE)).toEqual(["--host", "deploy@prod-box", "status"]);
    expect(await withSavedConnection(["status"], fs, ENV, PIPE)).toEqual(["--host", "deploy@prod-box", "status"]);
  });

  test("a name nothing is saved under, or --box beside --host, is refused naming the saved boxes", async () => {
    const fs = await twoBoxes();
    await expect(withSavedConnection(["--box", "nope", "status"], fs, ENV, PIPE)).rejects.toBeInstanceOf(BoxChoiceError);
    await expect(withSavedConnection(["--box", "nope"], fs, ENV, PIPE)).rejects.toThrow("saved: prod-box, zed-meet");
    await expect(withSavedConnection(["--box", "zed-meet", "--host", "root@x"], fs, ENV, PIPE)).rejects.toThrow("--box and --host");
  });

  test("a command about this machine refuses --box rather than ignoring it", async () => {
    expect(COMMAND_NAMES).toContain("use");
    await expect(argsFor("login", ["--box", "zed-meet"], { HOME: "/nonexistent" }, PIPE)).rejects.toBeInstanceOf(BoxChoiceError);
    expect(await argsFor("use", ["--box", "zed-meet"], { HOME: "/nonexistent" }, PIPE)).toEqual(["--box", "zed-meet"]);
  });
});

describe("foxden use", () => {
  test("bare in a pipe lists every saved box and which is active; --json is one document", async () => {
    const fs = await twoBoxes();
    const io = await during(capture, async (io) => {
      expect(await use([], { fs, env: ENV, caps: PIPE })).toBe(0);
      expect(io.err()).toContain("zed-meet");
      expect(io.err()).toContain("deploy@prod-box");
      expect(await use(["--json"], { fs, env: ENV, caps: resolveCapabilities({ argv: ["--json"], env: {}, isTTY: false }) })).toBe(0);
      expect(io.json()).toMatchObject({
        active: "zed-meet",
        boxes: [
          { name: "prod-box", host: "deploy@prod-box", identity: null, active: false },
          { name: "zed-meet", host: "deploy@198.51.100.77", identity: "/k", active: true },
        ],
      });
    });
  });

  test("a name switches; --box is the same name; an unknown one exits 2 and changes nothing", async () => {
    const fs = await twoBoxes();
    const io = await during(capture, async (io) => {
      expect(await use(["prod-box"], { fs, env: ENV, caps: PIPE })).toBe(0);
      expect(io.err()).toContain("Now pointed at prod-box");
      expect(await use(["--box", "zed-meet"], { fs, env: ENV, caps: PIPE })).toBe(0);
      expect((await readConnection(fs, ENV, PIPE))?.name).toBe("zed-meet");
      expect(await use(["nope"], { fs, env: ENV, caps: PIPE })).toBe(2);
      expect(io.err()).toContain("saved: prod-box, zed-meet");
      expect((await readConnection(fs, ENV, PIPE))?.name).toBe("zed-meet");
    });
  });

  test("on a terminal with nothing named it asks, and a cancel changes nothing", async () => {
    const fs = await twoBoxes();
    const io = await during(capture, async (io) => {
      let offered: string[] = [];
      const choose = async (o: { options: ReadonlyArray<{ value: string }> }) => {
        offered = o.options.map((x) => x.value);
        return "prod-box";
      };
      expect(await use([], { fs, env: ENV, caps: TTY, choose })).toBe(0);
      expect(offered).toEqual(["prod-box", "zed-meet"]);
      expect((await readConnection(fs, ENV, PIPE))?.name).toBe("prod-box");
      expect(await use([], { fs, env: ENV, caps: TTY, choose: async () => Symbol("cancel") })).toBe(130);
      expect((await readConnection(fs, ENV, PIPE))?.name).toBe("prod-box");
    });
  });
});

describe("foxden disconnect with several boxes", () => {
  test("forgetting a box that is not active keeps pointing where it was", async () => {
    const fs = await twoBoxes();
    const io = await during(capture, async (io) => {
      expect(await disconnect(["prod-box"], { fs, env: ENV, caps: PIPE })).toBe(0);
      expect(io.err()).toContain("Still pointed at zed-meet");
      expect((await readBoxes(fs, ENV, PIPE)).boxes.map((b) => b.name)).toEqual(["zed-meet"]);
    });
  });

  test("forgetting the active one names what is still saved; --all forgets every box", async () => {
    const fs = await twoBoxes();
    const io = await during(capture, async (io) => {
      expect(await disconnect([], { fs, env: ENV, caps: PIPE })).toBe(0);
      expect(io.err()).toContain("still saved: prod-box");
      expect(await disconnect(["nope"], { fs, env: ENV, caps: PIPE })).toBe(2);
      expect(await disconnect(["--all"], { fs, env: ENV, caps: PIPE })).toBe(0);
      expect(await fs.exists(PATH)).toBe(false);
    });
  });
});
