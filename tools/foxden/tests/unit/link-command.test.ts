/**
 * `foxden link`: the links between products on an installed box: what each holds, `set` writing the missing halves
 * from the box key and recreating what changed, a hand-set value kept unless `--force`, and no secret ever shown.
 */
import "../support/pin-terminal.ts";
import { describe, expect, test } from "bun:test";
import { run } from "../../src/commands/link.ts";
import { readEnvValues } from "../../src/env/parse.ts";
import { BOX_KEY_PATH, deriveLinkSecret, LINKS } from "../../src/links.ts";
import { boxRun, machine } from "../support/surface-box.ts";
import { FakeFs } from "../support/fake-runner.ts";

const link = (args: string[], deps: Parameters<typeof run>[1]) => boxRun(run, args, deps, { tty: false, columns: 100 });

/** Arctic, Fennec and Corsac as `init` leaves them: no link written yet. */
function box(extra: Record<string, string> = {}): FakeFs {
  const fs = new FakeFs();
  fs.seed("/opt/codefox-crm/.env", `APP_ORIGIN=https://crm.example.com\n${extra.fennec ?? ""}`, 0o600);
  fs.seed("/opt/corsac/.env", `BASE_URL=https://sign.example.com\n${extra.corsac ?? ""}`, 0o600);
  return fs;
}

describe("foxden link", () => {
  test("bare: each link and whether it is wired; set is the next step", async () => {
    const got = await link(["--json"], { fs: box(), runner: machine().runner });
    expect(got.code).toBe(0);
    expect(got.doc).toMatchObject({ boxKey: false, wired: false });
    const prose = await link([], { fs: box(), runner: machine().runner });
    expect(prose.out).toContain("corsac->fennec");
    expect(prose.out).toContain("foxden link set");
  });

  test("set: makes the box key, writes both halves and the URL, recreates both, and shows no secret", async () => {
    const fs = box();
    const m = machine();
    const got = await link(["set", "--yes", "--json"], { fs, runner: m.runner });
    expect(got.code).toBe(0);
    expect(got.doc).toMatchObject({ changed: true });
    const key = (await fs.readFile(BOX_KEY_PATH)).trim();
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect(fs.modeOf(BOX_KEY_PATH)).toBe(0o600);
    const secret = deriveLinkSecret(key, LINKS.find((l) => l.id === "corsac->fennec")!);
    const corsac = readEnvValues(await fs.readFile("/opt/corsac/.env"));
    const fennec = readEnvValues(await fs.readFile("/opt/codefox-crm/.env"));
    expect(corsac.get("CODEFOX_EVENT_SECRET")).toBe(secret);
    expect(fennec.get("CORSAC_WEBHOOK_SECRET")).toBe(secret);
    expect(corsac.get("CODEFOX_EVENT_URL")).toBe("https://crm.example.com/api/webhooks/corsac");
    const service = deriveLinkSecret(key, LINKS.find((l) => l.id === "fennec->corsac")!);
    expect(fennec.get("CORSAC_API_KEY")).toBe(service);
    expect(corsac.get("FENNEC_SERVICE_KEY")).toBe(service);
    expect(fs.modeOf("/opt/corsac/.env")).toBe(0o600);
    expect(m.calls.filter((c) => c.at(-2) === "up" && c.at(-1) === "-d")).toHaveLength(2);
    expect(`${got.out}${got.err}${m.calls.flat().join(" ")}`).not.toContain(secret);
    expect(`${got.out}${got.err}${m.calls.flat().join(" ")}`).not.toContain(service);
    expect(`${got.out}${got.err}${m.calls.flat().join(" ")}`).not.toContain(key);
    // Wired now, and a second set changes nothing.
    const again = await link(["set", "--yes", "--json"], { fs, runner: machine().runner });
    expect(again.doc).toMatchObject({ changed: false });
    expect((await link(["--json"], { fs, runner: machine().runner })).doc).toMatchObject({ boxKey: true, wired: true });
  });

  test("a value set by hand is kept without --force, and replaced on both ends with it", async () => {
    const hand = "operator-set-secret-0123456789abcdef0123456789";
    const fs = box({ fennec: `CORSAC_WEBHOOK_SECRET=${hand}\n`, corsac: `CODEFOX_EVENT_SECRET=${hand}\n` });
    await link(["set", "--yes", "--json"], { fs, runner: machine().runner });
    expect(readEnvValues(await fs.readFile("/opt/corsac/.env")).get("CODEFOX_EVENT_SECRET")).toBe(hand);
    expect(readEnvValues(await fs.readFile("/opt/codefox-crm/.env")).get("CORSAC_WEBHOOK_SECRET")).toBe(hand);
    const forced = await link(["set", "--force", "--yes", "--json"], { fs, runner: machine().runner });
    expect(forced.doc).toMatchObject({ changed: true });
    const fennec = readEnvValues(await fs.readFile("/opt/codefox-crm/.env")).get("CORSAC_WEBHOOK_SECRET");
    expect(fennec).not.toBe(hand);
    expect(readEnvValues(await fs.readFile("/opt/corsac/.env")).get("CODEFOX_EVENT_SECRET")).toBe(fennec!);
  });

  test("a box whose Library and Fennec were paired by hand, alike at both ends, reads set by hand and keeps it until --force", async () => {
    const hand = "fleet-box-pair-secret-set-by-hand-0123456789abcdef";
    const fs = new FakeFs();
    fs.seed("/opt/codefox-crm/.env", `APP_ORIGIN=https://crm.example.com\nLIBRARY_FENNEC_SECRET=${hand}\n`, 0o600);
    fs.seed("/opt/library/.env", `BASE_URL=https://library.example.com\nLIBRARY_FENNEC_SECRET=${hand}\n`, 0o600);
    const pair = (doc: unknown) => (doc as { links: Array<{ link: string; state: string; keys: Record<string, string[]> }> }).links.find((l) => l.link === "fennec->library");
    expect(pair((await link(["--json"], { fs, runner: machine().runner })).doc)).toMatchObject({ state: "operator" });
    expect((await link([], { fs, runner: machine().runner })).out).toMatch(/fennec->library.*set by hand \(agrees\)/);
    const set = await link(["set", "--yes", "--json"], { fs, runner: machine().runner });
    expect(pair(set.doc)).toMatchObject({ state: "operator", keys: {} });
    for (const env of ["/opt/codefox-crm/.env", "/opt/library/.env"]) expect(readEnvValues(await fs.readFile(env)).get("LIBRARY_FENNEC_SECRET")).toBe(hand);
    await link(["set", "--force", "--yes", "--json"], { fs, runner: machine().runner });
    const derived = deriveLinkSecret((await fs.readFile(BOX_KEY_PATH)).trim(), LINKS.find((l) => l.id === "fennec->library")!);
    for (const env of ["/opt/codefox-crm/.env", "/opt/library/.env"]) expect(readEnvValues(await fs.readFile(env)).get("LIBRARY_FENNEC_SECRET")).toBe(derived);
  });

  test("--only wires the links named and leaves every other one exactly as it is; an unknown name is refused", async () => {
    const fs = box();
    const got = await link(["set", "--only", "fennec->corsac", "--yes", "--json"], { fs, runner: machine().runner });
    expect(got.code).toBe(0);
    const corsac = readEnvValues(await fs.readFile("/opt/corsac/.env"));
    const fennec = readEnvValues(await fs.readFile("/opt/codefox-crm/.env"));
    expect(fennec.get("CORSAC_API_KEY")).toBe(corsac.get("FENNEC_SERVICE_KEY")!);
    expect(corsac.get("FENNEC_SERVICE_KEY")).toBeTruthy();
    expect(corsac.has("CODEFOX_EVENT_SECRET")).toBe(false);
    expect(fennec.has("CORSAC_WEBHOOK_SECRET")).toBe(false);
    // The `=` spelling is the same request: read as no filter, it wired every link.
    const eq = box();
    await link(["set", "--only=fennec->corsac", "--yes", "--json"], { fs: eq, runner: machine().runner });
    expect(readEnvValues(await eq.readFile("/opt/corsac/.env")).has("FENNEC_SERVICE_KEY")).toBe(true);
    expect(readEnvValues(await eq.readFile("/opt/corsac/.env")).has("CODEFOX_EVENT_SECRET")).toBe(false);
    const bad = await link(["set", "--only", "fennec->nowhere", "--yes", "--json"], { fs: box(), runner: machine().runner });
    expect(bad.code).toBe(2);
  });

  test("--dry-run changes nothing and makes no box key; off a terminal without --yes it refuses with the plan", async () => {
    const fs = box();
    const m = machine();
    const dry = await link(["set", "--dry-run", "--json"], { fs, runner: m.runner });
    expect(dry.code).toBe(0);
    expect(dry.doc).toMatchObject({ dryRun: true });
    expect(await fs.exists(BOX_KEY_PATH)).toBe(false);
    expect(m.calls).toHaveLength(0);
    const refused = await link(["set", "--json"], { fs, runner: machine().runner });
    expect(refused.code).toBe(2);
    expect(refused.doc).toMatchObject({ needsConfirmation: true });
    expect(await fs.exists(BOX_KEY_PATH)).toBe(false);
  });

  test("nothing installed: exit 3; an unknown verb: exit 2", async () => {
    expect((await link(["--json"], { fs: new FakeFs(), runner: machine().runner })).code).toBe(3);
    expect((await link(["wire", "--json"], { fs: box(), runner: machine().runner })).code).toBe(2);
  });
});
