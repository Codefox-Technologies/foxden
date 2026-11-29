/**
 * `foxden update --all` — the box in one pass. What the tests hold:
 * the binary check stops the run before a product is touched, every installed
 * product is driven through its own sidecar, and --json is ONE document with
 * each run's own output nested under it.
 */
import "../support/pin-terminal.ts";
import { describe, expect, test } from "bun:test";
import { run } from "../../src/commands/update.ts";
import { updateAll, type UpdateAllInput, type UpdateOutcome } from "../../src/commands/update-all.ts";
import { scriptedAsk } from "../../src/term/ask.ts";
import { resolveCapabilities } from "../../src/term/capabilities.ts";
import { captureJson, emitJson } from "../../src/term/json.ts";
import { VERSION } from "../../src/version.ts";
import { FakeFs, FakeRunner } from "../support/fake-runner.ts";
import { withStderr } from "../support/stderr.ts";
import { PIPE_CAPS as PIPE } from "../support/caps.ts";
import { ok } from "../support/ops-box.ts";

/** A pipe that said --yes: the only way a pass runs with nothing to ask. */
const YES = resolveCapabilities({ argv: ["--yes"], env: {}, isTTY: false });

/** A box with Arctic and Culpeo installed. */
function boxFs(): FakeFs {
  const fs = new FakeFs();
  fs.seed("/opt/recall/.env", "TAG=\n");
  fs.seed("/opt/communications/.env", "TAG=\n");
  return fs;
}

function input(overrides: Partial<UpdateAllInput> = {}): UpdateAllInput {
  return {
    passThrough: ["--yes"],
    fs: boxFs(),
    runner: new FakeRunner([]),
    localFs: new FakeFs(),
    localRunner: new FakeRunner([]),
    caps: YES,
    interactive: false,
    env: {},
    json: false,
    dryRun: false,
    // No credentials are seeded, so the release lookup would answer null
    // anyway; the cases that care pin it explicitly.
    skipSelf: true,
    host: null,
    updateOne: async () => 0,
    ...overrides,
  };
}

describe("foxden update --all", () => {
  test("updates every installed product, in catalog order, each given the directory this pass found", async () => {
    const seen: string[][] = [];
    const [code, out] = await withStderr(() => updateAll(input({ updateOne: async (args) => (seen.push(args), 0) })));
    expect(code).toBe(0);
    expect(seen.map((args) => args[1])).toEqual(["recall", "communications"]);
    // Each run is given the directory this pass found, so the probe is not repeated.
    expect(seen[0]).toEqual(["--product", "recall", "--install-dir", "/opt/recall", "--yes"]);
    expect(seen[1]).toEqual(["--product", "communications", "--install-dir", "/opt/communications", "--yes"]);
    expect(out).toContain("Arctic");
    expect(out).toContain("Culpeo");
    expect(out).not.toContain("ships no updater sidecar");
  });

  test("a product that fails does not stop the pass, and the run exits 1", async () => {
    const fs = boxFs();
    fs.seed("/opt/pampas/.env", "TAG=\n");
    const seen: string[][] = [];
    const [code, out] = await withStderr(() => updateAll(input({ fs, updateOne: async (args) => (seen.push(args), 1) })));
    expect(code).toBe(1);
    // Every product is attempted after Recall failed: the failure did not stop the pass.
    expect(seen.map((args) => args[1])).toEqual(["recall", "pampas", "communications"]);
    expect(out).toContain("3 of 3 did not update");
  });

  test("nothing installed is not a failure", async () => {
    const [code, out] = await withStderr(() => updateAll(input({ fs: new FakeFs() })));
    expect(code).toBe(0);
    expect(out).toContain("no product is installed on this box");
  });

  test("a newer binary stops the pass before any product is touched — asked from this machine, not the box", async () => {
    // resolveAuth reads the credentials file; latestTag is the one curl. Both
    // are this machine's: the box holds no sign-in, and its runner is never asked.
    const fs = new FakeFs();
    fs.seed("/home/mo/.config/foxden/credentials.json", JSON.stringify({ v: 1, issuer: "https://admin.test", token: "t", email: "a@b.c" }));
    const runner = new FakeRunner([
      { match: (argv: string[]) => argv[0] === "curl", result: { code: 0, stdout: `{"tag":"foxden-v999.0.0"}200`, stderr: "" } },
    ]);
    let ran = 0;
    const [code, out] = await withStderr(() =>
      updateAll(
        input({ localFs: fs, localRunner: runner, skipSelf: false, env: { HOME: "/home/mo", XDG_CONFIG_HOME: "/home/mo/.config" }, updateOne: async () => (ran++, 0) }),
      ),
    );
    expect(code).toBe(0);
    expect(ran).toBe(0);
    expect(out).toContain("999.0.0");
    expect(out).toContain(VERSION);
    expect(out).toContain("foxden self-update");
  });

  test("--json is one document, with each product's own output nested under it", async () => {
    const [code, docs] = await captureJson(() =>
      updateAll(
        input({
          json: true,
          updateOne: async () => {
            emitJson({ ok: true, tag: "a".repeat(40) });
            return 0;
          },
        }),
      ),
    );
    expect(code).toBe(0);
    expect(docs).toHaveLength(1);
    const doc = docs[0] as { ok: boolean; products: { id: string; status: string; ran?: unknown[]; why?: string }[] };
    expect(doc.ok).toBe(true);
    expect(doc.products.map((p) => [p.id, p.status])).toEqual([
      ["recall", "updated"],
      ["communications", "updated"],
    ]);
    expect(doc.products[0]!.ran).toHaveLength(1);
  });
});

describe("foxden update --all says what each product's run actually did", () => {
  test("declined, current and planned are not counted as updated", async () => {
    const fs = boxFs();
    fs.seed("/opt/pampas/.env", "TAG=\n");
    const said: Record<string, UpdateOutcome> = { recall: "unchanged", pampas: "declined", communications: "planned" };
    const [code, docs] = await captureJson(() =>
      updateAll(input({ fs, json: true, updateOne: async (args, onOutcome) => (onOutcome(said[args[1]!]!), 0) })),
    );
    expect(code).toBe(0);
    const doc = docs[0] as { products: { id: string; status: string }[] };
    expect(doc.products.map((p) => [p.id, p.status])).toEqual([
      ["recall", "unchanged"],
      ["pampas", "declined"],
      ["communications", "planned"],
    ]);
  });

  test("the summary marks only an applied update with ✓", async () => {
    const [, out] = await withStderr(() =>
      updateAll(input({ updateOne: async (args, onOutcome) => (onOutcome(args[1] === "recall" ? "applied" : "unchanged"), 0) })),
    );
    expect(out).toMatch(/✓ Arctic: Updated\n/);
    expect(out).toContain("Culpeo: Up to date");
    expect(out).not.toMatch(/✓ Culpeo/);
  });

  test("nothing that can ask and no --yes: refused once at exit 2, no product touched", async () => {
    let ran = 0;
    const [code, out] = await withStderr(() => updateAll(input({ caps: PIPE, updateOne: async () => (ran++, 0) })));
    expect(code).toBe(2);
    expect(ran).toBe(0);
    expect(out).toContain("re-run with --yes");
  });

  test("--dry-run needs no consent: nothing is applied", async () => {
    let ran = 0;
    const [code] = await withStderr(() => updateAll(input({ caps: PIPE, dryRun: true, updateOne: async () => (ran++, 0) })));
    expect(code).toBe(0);
    expect(ran).toBe(2);
  });
});

describe("foxden update --all --auto", () => {
  test("one question for the box, no release check, and Arctic reported as seeded", async () => {
    const ask = scriptedAsk([true]);
    const seen: string[][] = [];
    const [code, out] = await withStderr(() =>
      updateAll(
        input({
          caps: PIPE,
          interactive: true,
          ask,
          auto: "on",
          passThrough: ["--auto", "on"],
          skipSelf: false,
          // A release lookup would reach this runner, which has no stubs and throws.
          localRunner: new FakeRunner([]),
          updateOne: async (args, onOutcome) => (seen.push(args), onOutcome(args[1] === "recall" ? "seeded" : "applied"), 0),
        }),
      ),
    );
    expect(code).toBe(0);
    expect(ask.asked).toHaveLength(1);
    expect(ask.asked[0]!.message).toContain("Arctic, Culpeo");
    expect(seen.map((a) => a.slice(-2))).toEqual([["--auto", "on"], ["--auto", "on"]]);
    expect(out).toContain("Arctic: starts on; once a manager chooses in the product, that choice wins");
    expect(out).toContain("Culpeo: updates itself on");
  });

  test("a no changes nothing", async () => {
    let ran = 0;
    const [code] = await withStderr(() =>
      updateAll(input({ caps: PIPE, interactive: true, ask: scriptedAsk([false]), auto: "off", updateOne: async () => (ran++, 0) })),
    );
    expect(code).toBe(0);
    expect(ran).toBe(0);
  });

  test("through `update`: --all --auto reaches every product's switch", async () => {
    const fs = new FakeFs();
    fs.seed("/opt/recall/.env", "COMPOSE_PROFILES=updater\nARCTIC_UPDATER_SECRET=x\n");
    const runner = new FakeRunner([{ match: (argv) => argv[1] === "ps", result: ok() }]);
    const [code, docs] = await captureJson(() =>
      run(["--all", "--auto", "on", "--yes", "--json"], { env: {}, runner, fs, localFs: new FakeFs(), localRunner: new FakeRunner([]), caps: YES }),
    );
    expect(code).toBe(0);
    expect(docs[0]).toMatchObject({ ok: true, auto: "on", products: [{ id: "recall", status: "seeded" }] });
    expect(await fs.readFile("/opt/recall/.env")).toContain("ARCTIC_AUTO_UPDATE=1");
  });
});

describe("--all refuses the flags that name one product", () => {
  test.each([
    [["--all", "--product", "recall"], "drop --product"],
    [["--all", "--tag", "a".repeat(40)], "--tag names one product's build"],
    [["--all", "--install-dir", "/opt/recall"], "--install-dir names one product's directory"],
  ])("%p", async (argv, expected) => {
    const [code, out] = await withStderr(() =>
      run([...argv, "--yes"], { env: {}, runner: new FakeRunner([]), fs: new FakeFs(), caps: PIPE }),
    );
    expect(code).toBe(2);
    expect(out).toContain(expected);
  });
});
