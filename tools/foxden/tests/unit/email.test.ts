/**
 * `foxden email` — onboarding ticket 5: two answers (an address, a Resend key) become every product's own keys, the
 * backend switch where one exists, a recreate of what changed, and the DNS records the sending domain needs. The key
 * never rides argv; Corsac's sender, once set, survives an `init` re-run.
 */
import "../support/pin-terminal.ts";
import { describe, expect, test } from "bun:test";
import { emailOps, heldMail, recordsFor, run, sendingDomain } from "../../src/commands/email.ts";
import type { Installed } from "../../src/commands/domain.ts";
import { seedOpsFor } from "../../src/commands/init/plan.ts";
import { readEnvValues } from "../../src/env/parse.ts";
import { SUITE_ENV_PATH } from "../../src/suite-record.ts";
import { loadManifest } from "../../src/manifest/load.ts";
import { scriptedAsk } from "../../src/term/ask.ts";
import { boxRun, installedFrom, machine } from "../support/surface-box.ts";
import { FakeFs } from "../support/fake-runner.ts";

const KEY = "re_SENTINEL0123456789abcdef";

/** Corsac (backend off), Admin and Fennec, as `init` leaves them: nothing sends yet. */
function box(): FakeFs {
  const fs = new FakeFs();
  fs.seed("/opt/corsac/.env", "BASE_URL=https://sign.example.com\nEMAIL_FROM=admin@example.com\nEMAIL_BACKEND=none\nRESEND_API_KEY=\n", 0o600);
  fs.seed("/opt/codefox-auth/.env", "APP_ORIGIN=https://admin.example.com\nRESEND_API_KEY=\nRESEND_FROM_EMAIL=\n", 0o600);
  fs.seed("/opt/codefox-crm/.env", "APP_ORIGIN=https://crm.example.com\nSEED_OWNER_EMAIL=admin@example.com\nRESEND_API_KEY=\n", 0o600);
  return fs;
}

const installed = (fs: FakeFs): Promise<Installed[]> =>
  installedFrom(fs, [["fennec", "/opt/codefox-crm"], ["management", "/opt/codefox-auth"], ["corsac", "/opt/corsac"]]);

const email = (args: string[], deps: Parameters<typeof run>[1], tty = false) => boxRun(run, args, deps, { tty, columns: 100 });

describe("what it writes", () => {
  test("each product's own names for the key and the sender, and Corsac's switch; Fennec's owner mailbox is left alone", async () => {
    const ops = emailOps(await installed(box()), "Acme <hello@example.com>", KEY);
    expect(ops.get("corsac")).toEqual([
      { key: "RESEND_API_KEY", value: KEY },
      { key: "EMAIL_FROM", value: "Acme <hello@example.com>" },
      { key: "EMAIL_BACKEND", value: "resend" },
    ]);
    expect(ops.get("management")).toEqual([
      { key: "RESEND_API_KEY", value: KEY },
      { key: "RESEND_FROM_EMAIL", value: "Acme <hello@example.com>" },
    ]);
    // The box's sender, for a brand with none; SEED_OWNER_EMAIL, the owner's own mailbox, is never touched.
    expect(ops.get("fennec")).toEqual([
      { key: "RESEND_API_KEY", value: KEY },
      { key: "EMAIL_FROM", value: "Acme <hello@example.com>" },
    ]);
  });

  test("Library takes the key and its sender together, never one of the two (it refuses to boot on half a pair)", async () => {
    const fs = box();
    fs.seed("/opt/library/.env", "BASE_URL=https://library.example.com\nRESEND_API_KEY=\nLIBRARY_EMAIL_FROM=\n", 0o600);
    const all = await installedFrom(fs, [["corsac", "/opt/corsac"], ["library", "/opt/library"]]);
    expect(emailOps(all, "Acme <hello@example.com>", KEY).get("library")).toEqual([
      { key: "RESEND_API_KEY", value: KEY },
      { key: "LIBRARY_EMAIL_FROM", value: "Acme <hello@example.com>" },
    ]);
    // A key alone on a box with no sender anywhere: Corsac takes it, Library waits for the sender.
    const keyOnly = emailOps(all, undefined, KEY);
    expect(keyOnly.has("corsac")).toBe(true);
    expect(keyOnly.has("library")).toBe(false);
  });

  test("the sending domain of an address, with or without a name; the records it needs", () => {
    expect(sendingDomain("hello@Example.com")).toBe("example.com");
    expect(sendingDomain("Acme <hello@mail.example.com>")).toBe("mail.example.com");
    expect(sendingDomain("not an address")).toBeNull();
    expect(recordsFor("example.com").map(([, name]) => name)).toEqual(["example.com", "resend._domainkey.example.com", "_dmarc.example.com"]);
  });

  test("Corsac's sender, once set, survives an init re-run; on a fresh box it starts as the admin's", () => {
    const corsac = loadManifest("corsac");
    const base = { manifest: corsac, answers: { domain: "sign.example.com", adminEmail: "admin@example.com" }, secrets: {}, basicAuthHash: "", overlayId: null };
    const rerun = seedOpsFor({ ...base, current: { EMAIL_FROM: "hello@example.com" } });
    expect(rerun.some((o) => o.key === "EMAIL_FROM")).toBe(false);
    const fresh = seedOpsFor({ ...base, current: {}, fresh: true });
    expect(fresh).toContainEqual({ key: "EMAIL_FROM", value: "admin@example.com" });
  });
});

/** The box above once mail is set up, with Pampas installed afterwards: its `.env` as `init` leaves it. */
async function boxWithLatePampas(): Promise<FakeFs> {
  const fs = box();
  const set = await email(["set", "--from", "Acme <hello@example.com>", "--resend-key-stdin", "--yes", "--json"], { fs, runner: machine().runner, readStdin: async () => KEY });
  expect(set.code).toBe(0);
  fs.seed("/opt/pampas/.env", "BASE_URL=https://forms.example.com\nEMAIL_BACKEND=none\nRESEND_API_KEY=\nEMAIL_FROM=\n", 0o600);
  return fs;
}

const withPampas = (fs: FakeFs): Promise<Installed[]> =>
  installedFrom(fs, [["fennec", "/opt/codefox-crm"], ["management", "/opt/codefox-auth"], ["corsac", "/opt/corsac"], ["pampas", "/opt/pampas"]]);

describe("a product that sends mail and was installed later (F35: the sender Admin saved never reached Pampas)", () => {
  test("Pampas is a product that sends mail: `email set` writes its key, its sender and its switch", async () => {
    const fs = box();
    fs.seed("/opt/pampas/.env", "BASE_URL=https://forms.example.com\nEMAIL_BACKEND=none\nRESEND_API_KEY=\nEMAIL_FROM=\n", 0o600);
    const ops = emailOps(await withPampas(fs), "Acme <hello@example.com>", KEY);
    expect(ops.get("pampas")).toEqual([
      { key: "RESEND_API_KEY", value: KEY },
      { key: "EMAIL_FROM", value: "Acme <hello@example.com>" },
      { key: "EMAIL_BACKEND", value: "resend" },
    ]);
    const m = machine();
    const got = await email(["set", "--from", "Acme <hello@example.com>", "--resend-key-stdin", "--yes", "--json"], { fs, runner: m.runner, readStdin: async () => KEY });
    expect(got.code).toBe(0);
    expect((got.doc!.plan as { products: Array<{ id: string }> }).products.map((p) => p.id).sort()).toEqual(["corsac", "fennec", "management", "pampas"]);
    const pampas = readEnvValues(await fs.readFile("/opt/pampas/.env"));
    expect([pampas.get("RESEND_API_KEY"), pampas.get("EMAIL_FROM"), pampas.get("EMAIL_BACKEND")]).toEqual([KEY, "Acme <hello@example.com>", "resend"]);
  });

  test("what the box sends with: the key the holders agree on, and the sender of those that are sending", async () => {
    // As `init` leaves it: Corsac's sender is seeded with the admin's address, and nothing sends. That is no sender.
    expect(heldMail(await installed(box()))).toEqual({});
    const fs = await boxWithLatePampas();
    expect(heldMail(await withPampas(fs))).toEqual({ key: KEY, from: "Acme <hello@example.com>" });
    // Two keys on one box is no answer.
    fs.seed("/opt/codefox-crm/.env", "APP_ORIGIN=https://crm.example.com\nRESEND_API_KEY=re_ANOTHER0123456789abcdef\n", 0o600);
    expect(heldMail(await withPampas(fs)).key).toBeUndefined();
  });

  test("`email sync` hands the late product the key, the sender and the switch, and touches nothing else", async () => {
    const fs = await boxWithLatePampas();
    const before = { corsac: await fs.readFile("/opt/corsac/.env"), admin: await fs.readFile("/opt/codefox-auth/.env"), fennec: await fs.readFile("/opt/codefox-crm/.env") };
    const m = machine();
    const got = await email(["sync", "--yes", "--json"], { fs, runner: m.runner });
    expect(got.code).toBe(0);
    expect(got.doc).toMatchObject({ changed: true });
    expect((got.doc!.plan as { products: Array<{ id: string; name: string; keys: string[] }> }).products.filter((p) => p.keys.length > 0)).toEqual([
      { id: "pampas", name: "Pampas", keys: ["RESEND_API_KEY", "EMAIL_FROM", "EMAIL_BACKEND"] },
    ]);
    const pampas = readEnvValues(await fs.readFile("/opt/pampas/.env"));
    expect([pampas.get("RESEND_API_KEY"), pampas.get("EMAIL_FROM"), pampas.get("EMAIL_BACKEND")]).toEqual([KEY, "Acme <hello@example.com>", "resend"]);
    expect({ corsac: await fs.readFile("/opt/corsac/.env"), admin: await fs.readFile("/opt/codefox-auth/.env"), fennec: await fs.readFile("/opt/codefox-crm/.env") }).toEqual(before);
    // Only the product that changed is recreated, and the key is on no command line and in no document.
    expect(m.calls.filter((c) => c.at(-2) === "up" && c.at(-1) === "-d")).toHaveLength(1);
    expect(`${got.out}${got.err}${m.calls.flat().join(" ")}`).not.toContain(KEY);
    // Again: nothing to do, nothing recreated.
    const again = machine();
    expect((await email(["sync", "--yes", "--json"], { fs, runner: again.runner })).doc).toMatchObject({ changed: false });
    expect(again.calls).toHaveLength(0);
  });

  test("`email sync` on a box that sends nothing yet changes nothing, and it takes no address or key", async () => {
    const fs = box();
    const m = machine();
    const got = await email(["sync", "--yes", "--json"], { fs, runner: m.runner });
    expect(got.code).toBe(0);
    expect(got.doc).toMatchObject({ changed: false });
    expect(fs.atomicWrites).toHaveLength(0);
    expect(m.calls).toHaveLength(0);
    // Corsac's switch stays off: `resend` with no key would not start.
    expect(readEnvValues(await fs.readFile("/opt/corsac/.env")).get("EMAIL_BACKEND")).toBe("none");
    const typed = await email(["sync", "--from", "hello@example.com", "--yes", "--json"], { fs, runner: m.runner });
    expect(typed.code).toBe(2);
    expect(typed.doc?.error).toContain("takes no address and no key");
  });

  test("a new sender alone, with a late product on the box: accepted, and the late product takes the key too", async () => {
    const fs = await boxWithLatePampas();
    const got = await email(["set", "--from", "Acme <team@example.org>", "--yes", "--json"], { fs, runner: machine().runner });
    expect(got.code).toBe(0);
    const pampas = readEnvValues(await fs.readFile("/opt/pampas/.env"));
    expect([pampas.get("RESEND_API_KEY"), pampas.get("EMAIL_FROM"), pampas.get("EMAIL_BACKEND")]).toEqual([KEY, "Acme <team@example.org>", "resend"]);
    expect(readEnvValues(await fs.readFile("/opt/codefox-auth/.env")).get("RESEND_FROM_EMAIL")).toBe("Acme <team@example.org>");
  });
});

describe("foxden email", () => {
  test("bare: who each product sends as, and that none of them can yet", async () => {
    const got = await email(["--json"], { fs: box(), runner: machine().runner });
    expect(got.code).toBe(0);
    expect(got.doc).toMatchObject({ ready: false });
    const prose = await email([], { fs: box(), runner: machine().runner });
    expect(prose.out).toContain("no Resend key");
    expect(prose.out).toContain("(no address yet)");
    expect(prose.out).toContain("foxden email set");
  });

  test("a script: --from and a key file — every product written, what changed recreated, the records said", async () => {
    const fs = box();
    const local = new FakeFs();
    local.seed("/home/op/resend.key", `${KEY}\n`, 0o600);
    const m = machine();
    const got = await email(["set", "--from", "hello@example.com", "--resend-key-file", "/home/op/resend.key", "--yes", "--json"], { fs, localFs: local, runner: m.runner });
    expect(got.code).toBe(0);
    expect(got.doc).toMatchObject({ changed: true, plan: { domain: "example.com" } });
    const corsac = readEnvValues(await fs.readFile("/opt/corsac/.env"));
    expect(corsac.get("EMAIL_BACKEND")).toBe("resend");
    expect(corsac.get("EMAIL_FROM")).toBe("hello@example.com");
    expect(corsac.get("RESEND_API_KEY")).toBe(KEY);
    expect(fs.modeOf("/opt/corsac/.env")).toBe(0o600);
    expect(m.calls.filter((c) => c.at(-2) === "up" && c.at(-1) === "-d")).toHaveLength(3);
    // The key is in the .env files and nowhere else: not in argv, not in the document.
    expect(m.calls.flat().join(" ")).not.toContain(KEY);
    expect(got.out).not.toContain(KEY);
  });

  test("on a terminal: the address, then the key at a masked prompt, then one confirm", async () => {
    const fs = box();
    const ask = scriptedAsk(["hello@example.com", KEY, true]);
    const got = await email(["set"], { fs, runner: machine().runner, ask }, true);
    expect(got.code).toBe(0);
    expect(ask.asked.map((a) => a.kind)).toEqual(["text", "password", "confirm"]);
    expect(got.err).toContain("resend._domainkey.example.com");
    expect(got.err).not.toContain(KEY);
  });

  test("a key that is not a Resend key, an address that is not one, no key off a terminal: refused, nothing changed", async () => {
    const fs = box();
    const local = new FakeFs();
    local.seed("/k", "sk-ant-wrong\n", 0o600);
    const bad = await email(["set", "--from", "hello@example.com", "--resend-key-file", "/k", "--yes", "--json"], { fs, localFs: local, runner: machine().runner });
    expect(bad.code).toBe(2);
    expect(bad.doc?.error).toContain("starts with re_");
    expect(bad.doc?.error).not.toContain("sk-ant-wrong");
    expect((await email(["set", "--from", "nope", "--yes", "--json"], { fs, runner: machine().runner })).doc?.error).toContain("not an email address");
    expect((await email(["set", "--from", "hello@example.com", "--yes", "--json"], { fs, runner: machine().runner })).doc?.error).toContain("--resend-key-file");
    expect(fs.atomicWrites).toHaveLength(0);
  });

  test("off a terminal without --yes: refused at 2 with the plan; --dry-run needs no key and changes nothing", async () => {
    const fs = box();
    const local = new FakeFs();
    local.seed("/k", KEY, 0o600);
    const refused = await email(["set", "--from", "hello@example.com", "--resend-key-file", "/k", "--json"], { fs, localFs: local, runner: machine().runner });
    expect(refused.code).toBe(2);
    expect(refused.doc).toMatchObject({ needsConfirmation: true });
    const m = machine();
    const dry = await email(["set", "--from", "hello@example.com", "--dry-run", "--json"], { fs, runner: m.runner });
    expect(dry.code).toBe(0);
    expect(dry.doc).toMatchObject({ dryRun: true, plan: { from: "hello@example.com" } });
    expect(m.calls).toHaveLength(0);
    expect(fs.atomicWrites).toHaveLength(0);
  });

  test("the key piped in on stdin, with the sender: the same change as the file, and the key on no command line", async () => {
    const fs = box();
    const m = machine();
    const got = await email(["set", "--from", "hello@example.com", "--resend-key-stdin", "--yes", "--json"], { fs, runner: m.runner, readStdin: async () => `${KEY}\n` });
    expect(got.code).toBe(0);
    expect(got.doc).toMatchObject({ changed: true, plan: { from: "hello@example.com", domain: "example.com" } });
    expect(readEnvValues(await fs.readFile("/opt/corsac/.env")).get("RESEND_API_KEY")).toBe(KEY);
    expect(`${got.out}${got.err}${m.calls.flat().join(" ")}`).not.toContain(KEY);
    const both = await email(["set", "--resend-key-stdin", "--resend-key-file", "/k", "--yes", "--json"], { fs, runner: machine().runner, readStdin: async () => KEY });
    expect(both.code).toBe(2);
    expect(both.doc?.error).toContain("pass one of them");
  });

  test("the box's shared record takes the sender and the key, so doctor stops calling the products different", async () => {
    // Soft-launch test: a sender set from Admin (which runs this command) left suite.env on the
    // install-time address, and every checkup read "running, but".
    const fs = box();
    const got = await email(["set", "--from", "Acme <hello@example.com>", "--resend-key-stdin", "--yes", "--json"], { fs, runner: machine().runner, readStdin: async () => KEY });
    expect(got.code).toBe(0);
    const record = readEnvValues(await fs.readFile(SUITE_ENV_PATH));
    expect(record.get("EMAIL_FROM")).toBe("Acme <hello@example.com>");
    expect(record.get("RESEND_API_KEY")).toBe(KEY);
    expect((await fs.stat(SUITE_ENV_PATH)).mode & 0o777).toBe(0o600);
  });

  test("a new key alone keeps each product's sender; a new sender alone keeps the key, once every product holds one", async () => {
    const fs = box();
    // The sender alone, on a box with no key yet: there is nothing to send with, so it is still refused.
    const early = await email(["set", "--from", "hello@example.com", "--yes", "--json"], { fs, runner: machine().runner });
    expect(early.code).toBe(2);
    expect(early.doc?.error).toContain("--resend-key-stdin");
    await email(["set", "--from", "hello@example.com", "--resend-key-stdin", "--yes", "--json"], { fs, runner: machine().runner, readStdin: async () => KEY });

    const rotated = "re_ROTATED0123456789abcdef";
    const m = machine();
    const keyOnly = await email(["set", "--resend-key-stdin", "--yes", "--json"], { fs, runner: m.runner, readStdin: async () => rotated });
    expect(keyOnly.code).toBe(0);
    expect(keyOnly.doc).toMatchObject({ changed: true, plan: { from: null, domain: null, records: [] } });
    for (const env of ["/opt/corsac/.env", "/opt/codefox-auth/.env", "/opt/codefox-crm/.env"]) expect(readEnvValues(await fs.readFile(env)).get("RESEND_API_KEY")).toBe(rotated);
    expect(readEnvValues(await fs.readFile("/opt/corsac/.env")).get("EMAIL_FROM")).toBe("hello@example.com");
    expect(`${keyOnly.out}${keyOnly.err}${m.calls.flat().join(" ")}`).not.toContain(rotated);
    const prose = await email(["set", "--resend-key-stdin", "--yes"], { fs, runner: machine().runner, readStdin: async () => rotated });
    expect(prose.err).toContain("Set the Resend key on this box:");
    expect(prose.err).toContain("Already set: every product that sends mail holds the Resend key; each keeps its sender.");

    const fromOnly = await email(["set", "--from", "Acme <team@example.org>", "--yes", "--json"], { fs, runner: machine().runner });
    expect(fromOnly.code).toBe(0);
    expect(fromOnly.doc).toMatchObject({ changed: true, plan: { from: "Acme <team@example.org>", domain: "example.org" } });
    expect(readEnvValues(await fs.readFile("/opt/corsac/.env")).get("EMAIL_FROM")).toBe("Acme <team@example.org>");
    expect(readEnvValues(await fs.readFile("/opt/corsac/.env")).get("RESEND_API_KEY")).toBe(rotated);
    // Fennec's sender is the box's, for a brand with none of its own: a new sender reaches it too.
    expect((fromOnly.doc!.plan as { products: Array<{ id: string; keys: string[] }> }).products.find((p) => p.id === "fennec")!.keys).toEqual(["EMAIL_FROM"]);
    // Neither given, off a terminal: the question it cannot ask.
    expect((await email(["set", "--yes", "--json"], { fs, runner: machine().runner })).doc?.error).toContain("Pass --from <address>");
  });

  test("nothing installed: exit 3", async () => {
    const got = await email(["--json"], { fs: new FakeFs(), runner: machine().runner });
    expect(got.code).toBe(3);
  });
});
