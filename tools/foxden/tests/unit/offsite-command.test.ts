/**
 * `foxden backup offsite`: the typed door to where a copy of every backup goes. `set` lists the bucket with the new
 * keys before it changes anything, writes one named remote into root's rclone config (0600) beside whatever an
 * operator has there, and points each product at it; a destination set by hand is kept; nothing restarts; and the
 * key pair is in no argv and no output.
 */
import "../support/pin-terminal.ts";
import { describe, expect, test } from "bun:test";
import { offsiteVerbAt, run as runBackup } from "../../src/commands/backup.ts";
import { run, type OffsiteDeps } from "../../src/commands/offsite.ts";
import { readEnvValues } from "../../src/env/parse.ts";
import { OFFSITE_RECORD_PATH, RCLONE_CONFIG_PATH } from "../../src/offsite.ts";
import { RunnerError, type CommandRunner } from "../../src/ports/runner.ts";
import { scriptedAsk } from "../../src/term/ask.ts";
import { FakeFs } from "../support/fake-runner.ts";
import { boxRun } from "../support/surface-box.ts";

const KEYS = { accessKeyId: "AKIASENTINEL0000KEYID", secretAccessKey: "SENTINELsecret/Key+0123456789abcdefABCDEF" };
const STDIN = JSON.stringify(KEYS);
const THEIRS = "[r2]\ntype = s3\nprovider = Cloudflare\naccess_key_id = THEIRS\nsecret_access_key = theirs-secret-000\n";
const SCRATCH = "/root/.config/rclone/.foxden-offsite-check.conf";

/** Fennec, Admin and Corsac. Corsac already sends its backups to a remote an operator made. */
function box(extra: { rclone?: string } = {}): FakeFs {
  const fs = new FakeFs();
  fs.seed("/opt/codefox-crm/.env", "APP_ORIGIN=https://crm.example.com\nBACKUP_RCLONE_REMOTE=\n", 0o600);
  fs.seed("/opt/codefox-auth/.env", "APP_ORIGIN=https://admin.example.com\n", 0o600);
  fs.seed("/opt/corsac/.env", "BASE_URL=https://sign.example.com\nBACKUP_RCLONE_REMOTE=r2:fleet-backups/corsac\n", 0o600);
  if (extra.rclone !== undefined) fs.seed(RCLONE_CONFIG_PATH, extra.rclone, 0o600);
  return fs;
}

/** rclone on the box: it answers a listing with `code`, and what config it was pointed at is kept. */
function rclone(fs: FakeFs, opts: { code?: number; stderr?: string; missing?: boolean } = {}) {
  const calls: string[][] = [];
  const configs: string[] = [];
  const runner: CommandRunner = {
    async run(argv) {
      calls.push(argv);
      if (argv[0] !== "rclone") return { code: 0, stdout: "", stderr: "" };
      if (opts.missing) throw new RunnerError("failed to spawn rclone", argv, "spawn", Object.assign(new Error("Executable not found in $PATH"), { code: "ENOENT" }));
      configs.push(await fs.readFile(argv[argv.indexOf("--config") + 1]!));
      return { code: opts.code ?? 0, stdout: "fennec/\n", stderr: opts.stderr ?? "" };
    },
  };
  return { runner, calls, configs };
}

const offsite = (args: string[], deps: Partial<OffsiteDeps>, tty = false) => boxRun<OffsiteDeps>(run, args, { readStdin: async () => STDIN, ...deps }, { tty, columns: 120 });
const env = async (fs: FakeFs, dir: string) => readEnvValues(await fs.readFile(`${dir}/.env`));
const SET = ["set", "--provider", "s3", "--bucket", "acme-backups", "--prefix", "prod", "--region", "eu-central-1", "--keys-stdin"];

describe("backup offsite", () => {
  test("bare: nothing is set, each product says where its copies go, and an operator's own remote is named without its keys", async () => {
    const fs = box({ rclone: THEIRS });
    const got = await offsite(["--json"], { fs, runner: rclone(fs).runner });
    expect(got.code).toBe(0);
    expect(got.doc).toMatchObject({
      configured: false,
      remote: null,
      products: [
        { id: "fennec", name: "Fennec", state: "none", remote: null, provider: null, bucket: null },
        { id: "management", name: "Admin", state: "none", remote: null, provider: null, bucket: null },
        { id: "corsac", name: "Corsac", state: "own", remote: "r2", provider: "s3", bucket: "fleet-backups" },
      ],
    });
    expect(got.out).not.toContain("theirs-secret");
    const prose = await offsite([], { fs, runner: rclone(fs).runner });
    expect(prose.out).toContain("No off-site destination is set here");
    expect(prose.out).toContain("its own destination, set by hand");
  });

  test("set: lists the bucket from a scratch config first, then writes the remote, the record and each product's pointer", async () => {
    const fs = box({ rclone: THEIRS });
    const r = rclone(fs);
    const got = await offsite([...SET, "--yes", "--json"], { fs, runner: r.runner });
    expect(got.code).toBe(0);
    expect(got.doc).toMatchObject({
      changed: true,
      remote: { name: "foxden-offsite", provider: "s3", bucket: "acme-backups", prefix: "prod", endpoint: null, region: "eu-central-1" },
      check: { ran: true, ok: true },
      products: [
        { id: "fennec", state: "set" },
        { id: "management", state: "set" },
        { id: "corsac", state: "kept" },
      ],
    });
    // The check: one read-only listing of the bucket's root, from a scratch config that held only the new remote
    // and is gone again.
    expect(r.calls).toEqual([["rclone", "lsf", "--config", SCRATCH, "--max-depth", "1", "--contimeout", "15s", "--timeout", "30s", "--retries", "1", "--low-level-retries", "2", "foxden-offsite:acme-backups"]]);
    expect(r.configs[0]).toContain(`secret_access_key = ${KEYS.secretAccessKey}`);
    expect(r.configs[0]).not.toContain("THEIRS");
    expect(await fs.exists(SCRATCH)).toBe(false);
    // Root's config: the operator's remote untouched, ours added, the file private.
    const config = await fs.readFile(RCLONE_CONFIG_PATH);
    expect(config.startsWith(THEIRS)).toBe(true);
    expect(config).toContain(`[foxden-offsite]\ntype = s3\nprovider = AWS\naccess_key_id = ${KEYS.accessKeyId}\nsecret_access_key = ${KEYS.secretAccessKey}\nregion = eu-central-1\nno_check_bucket = true\n`);
    expect(fs.modeOf(RCLONE_CONFIG_PATH)).toBe(0o600);
    // The record holds the destination and no key.
    const record = await fs.readFile(OFFSITE_RECORD_PATH);
    expect(JSON.parse(record)).toEqual({ provider: "s3", bucket: "acme-backups", prefix: "prod", endpoint: null, region: "eu-central-1" });
    expect(fs.modeOf(OFFSITE_RECORD_PATH)).toBe(0o600);
    // Each product's own key, under its own id; the one set by hand is left.
    expect((await env(fs, "/opt/codefox-crm")).get("BACKUP_RCLONE_REMOTE")).toBe("foxden-offsite:acme-backups/prod/fennec");
    expect((await env(fs, "/opt/codefox-auth")).get("BACKUP_RCLONE_REMOTE")).toBe("foxden-offsite:acme-backups/prod/management");
    expect((await env(fs, "/opt/corsac")).get("BACKUP_RCLONE_REMOTE")).toBe("r2:fleet-backups/corsac");
    expect(fs.modeOf("/opt/codefox-crm/.env")).toBe(0o600);
    // Nothing is restarted, and neither key is on a command line or in what was printed.
    expect(r.calls.some((c) => c[0] === "docker")).toBe(false);
    const said = `${got.out}${got.err}${r.calls.flat().join(" ")}${record}`;
    expect(said).not.toContain(KEYS.secretAccessKey);
    expect(said).not.toContain(KEYS.accessKeyId);

    const shown = await offsite(["--json"], { fs, runner: r.runner });
    expect(shown.doc).toMatchObject({
      configured: true,
      remote: { provider: "s3", bucket: "acme-backups", prefix: "prod" },
      products: [
        { id: "fennec", state: "managed", remote: "foxden-offsite", provider: "s3", bucket: "acme-backups" },
        { id: "management", state: "managed" },
        { id: "corsac", state: "own", remote: "r2" },
      ],
    });
    expect(JSON.stringify(shown.doc)).not.toContain(KEYS.accessKeyId);
    const prose = await offsite([], { fs, runner: r.runner });
    expect(prose.out).toContain("A copy of every backup goes to acme-backups/prod (s3).");
  });

  test("--force replaces a destination set by hand; a second set with other keys replaces the remote, not adds one", async () => {
    const fs = box({ rclone: THEIRS });
    await offsite([...SET, "--yes", "--json"], { fs, runner: rclone(fs).runner });
    const other = { accessKeyId: "AKIAOTHER0000", secretAccessKey: "another-secret-key-0123456789" };
    const got = await offsite(["set", "--provider", "b2", "--bucket", "acme-b2-copies", "--keys-stdin", "--force", "--yes", "--json"], { fs, runner: rclone(fs).runner, readStdin: async () => JSON.stringify(other) });
    expect(got.doc).toMatchObject({ changed: true, products: [{ id: "fennec", state: "set" }, { id: "management", state: "set" }, { id: "corsac", state: "set" }] });
    const config = await fs.readFile(RCLONE_CONFIG_PATH);
    expect(config.match(/\[foxden-offsite\]/g)).toHaveLength(1);
    expect(config).toContain(`type = b2\naccount = ${other.accessKeyId}\nkey = ${other.secretAccessKey}\n`);
    expect(config).not.toContain(KEYS.secretAccessKey);
    expect(config.startsWith(THEIRS)).toBe(true);
    expect((await env(fs, "/opt/corsac")).get("BACKUP_RCLONE_REMOTE")).toBe("foxden-offsite:acme-b2-copies/corsac");
  });

  test("a bucket rclone cannot list is refused and nothing is changed: no remote, no record, no pointer, no scratch file", async () => {
    for (const [code, stderr, why] of [
      [1, `2026/11/12 ERROR : : error listing: InvalidAccessKeyId: The key ${KEYS.accessKeyId} with ${KEYS.secretAccessKey} does not exist\n`, "the storage refused the keys. Nothing was changed."],
      [3, "\x1b[31mERROR : : directory not found\x1b[0m\n", "the bucket was not found with these keys"],
    ] as const) {
      const fs = box({ rclone: THEIRS });
      const got = await offsite([...SET, "--yes", "--json"], { fs, runner: rclone(fs, { code, stderr }).runner });
      expect(got.code).toBe(1);
      expect(got.doc).toMatchObject({ ok: false, changed: false, check: { ran: true, ok: false } });
      expect(got.doc!.error).toContain(`acme-backups/prod cannot be listed with these keys: ${why}`);
      expect(got.doc!.error).toContain("Nothing was changed.");
      expect(`${got.out}${got.err}`).not.toContain(KEYS.secretAccessKey);
      expect(`${got.out}${got.err}`).not.toContain(KEYS.accessKeyId);
      expect(`${got.out}${got.err}`).not.toContain("\x1b");
      expect(await fs.readFile(RCLONE_CONFIG_PATH)).toBe(THEIRS);
      expect(await fs.exists(OFFSITE_RECORD_PATH)).toBe(false);
      expect(await fs.exists(SCRATCH)).toBe(false);
      expect((await env(fs, "/opt/codefox-crm")).get("BACKUP_RCLONE_REMOTE")).toBe("");
    }
    // The document carries the reason in plain words (Admin's console shows it to a person). On a terminal rclone's
    // own line is still printed under it, with the keys taken out.
    const typed = box({ rclone: THEIRS });
    const prose = await offsite([...SET, "--yes"], { fs: typed, runner: rclone(typed, { code: 1, stderr: `ERROR : : error listing: InvalidAccessKeyId: The key ${KEYS.accessKeyId} does not exist\n` }).runner });
    expect(prose.code).toBe(1);
    expect(prose.err).toContain("rclone said: ERROR : : error listing: InvalidAccessKeyId: The key (hidden) does not exist");
    expect(prose.err).toContain("cannot be listed with these keys: the storage refused the keys. Nothing was changed.");
    const none = box();
    const missing = await offsite([...SET, "--yes", "--json"], { fs: none, runner: rclone(none, { missing: true }).runner });
    expect(missing.code).toBe(1);
    expect(missing.doc!.error).toContain("rclone is not installed on the box");
    expect(await none.exists(SCRATCH)).toBe(false);
  });

  test("--dry-run runs the check and changes nothing; with nobody to confirm it is refused; --no-check sets it unlisted", async () => {
    const fs = box();
    const r = rclone(fs);
    const dry = await offsite([...SET, "--dry-run", "--json"], { fs, runner: r.runner });
    expect(dry.code).toBe(0);
    expect(dry.doc).toMatchObject({ dryRun: true, check: { ran: true, ok: true }, remote: { bucket: "acme-backups" } });
    expect(r.calls).toHaveLength(1);
    const unasked = await offsite([...SET, "--json"], { fs, runner: r.runner });
    expect(unasked.code).toBe(2);
    expect(unasked.doc).toMatchObject({ needsConfirmation: true });
    expect(JSON.stringify(unasked.doc)).not.toContain(KEYS.secretAccessKey);
    expect(await fs.exists(RCLONE_CONFIG_PATH)).toBe(false);
    expect(await fs.exists(OFFSITE_RECORD_PATH)).toBe(false);
    const quiet = rclone(fs);
    const set = await offsite([...SET, "--no-check", "--yes", "--json"], { fs, runner: quiet.runner });
    expect(set.doc).toMatchObject({ changed: true, check: { ran: false } });
    expect(quiet.calls).toEqual([]);
    expect(await fs.exists(RCLONE_CONFIG_PATH)).toBe(true);
  });

  test("a field out of shape, or keys that are missing or not a pair, is refused before rclone is run or anything is written", async () => {
    const fs = box();
    const r = rclone(fs);
    const refused = async (args: string[], stdin = STDIN) => {
      const got = await offsite([...args, "--yes", "--json"], { fs, runner: r.runner, readStdin: async () => stdin });
      expect(got.code).toBe(2);
      return String(got.doc?.error);
    };
    expect(await refused(["set", "--bucket", "acme-backups", "--keys-stdin"])).toContain("`provider` is s3");
    expect(await refused(["set", "--provider", "s3", "--keys-stdin"])).toContain("`bucket` is required");
    expect(await refused(["set", "--provider", "s3", "--bucket", ":s3,access_key_id=A,secret_access_key=B:x", "--keys-stdin"])).toContain("`bucket` is an S3 bucket name");
    expect(await refused(["set", "--provider", "s3", "--bucket", "acme-backups", "--endpoint", "http://s3.example.com", "--keys-stdin"])).toContain("`endpoint` is an https address");
    expect(await refused(["set", "--provider", "s3", "--bucket", "acme-backups", "--prefix", "../etc", "--keys-stdin"])).toContain("`prefix`");
    expect(await refused(SET, "not json")).toContain("stdin is not JSON");
    expect(await refused(SET, "[]")).toContain("not a JSON object");
    expect(await refused(SET, JSON.stringify({ accessKeyId: KEYS.accessKeyId }))).toContain("`secretAccessKey`");
    expect(await refused(["set", "--provider", "s3", "--bucket", "acme-backups"])).toContain("--keys-stdin");
    expect(await refused(["enable"])).toContain('unknown verb "enable"');
    expect(r.calls).toEqual([]);
    expect(fs.atomicWrites).toEqual([]);
  });

  test("on a terminal the key pair is asked for, the secret masked, and the change confirmed", async () => {
    const fs = box();
    const ask = scriptedAsk([KEYS.accessKeyId, KEYS.secretAccessKey, true]);
    const got = await offsite(["set", "--provider", "s3", "--bucket", "acme-backups"], { fs, runner: rclone(fs).runner, ask }, true);
    expect(got.code).toBe(0);
    expect(ask.asked.map((a) => a.kind)).toEqual(["text", "password", "confirm"]);
    expect(got.err).toContain("Copy every backup on this box to acme-backups (s3):");
    expect(got.err).toContain("Only archives encrypted with this box's backup passphrase are sent. Nothing restarts.");
    expect(`${got.out}${got.err}`).not.toContain(KEYS.secretAccessKey);
    expect((await env(fs, "/opt/codefox-crm")).get("BACKUP_RCLONE_REMOTE")).toBe("foxden-offsite:acme-backups/fennec");
    const declined = await offsite(["set", "--provider", "s3", "--bucket", "other-bucket"], { fs, runner: rclone(fs).runner, ask: scriptedAsk([KEYS.accessKeyId, KEYS.secretAccessKey, false]) }, true);
    expect(declined.code).toBe(0);
    expect((await env(fs, "/opt/codefox-crm")).get("BACKUP_RCLONE_REMOTE")).toBe("foxden-offsite:acme-backups/fennec");
  });

  test("check lists the bucket with the keys already on the box, and says when it cannot", async () => {
    const fs = box();
    const none = await offsite(["check", "--json"], { fs, runner: rclone(fs).runner });
    expect(none.code).toBe(3);
    expect(none.doc).toMatchObject({ ok: false, configured: false });
    await offsite([...SET, "--yes", "--json"], { fs, runner: rclone(fs).runner });
    const r = rclone(fs);
    const ok = await offsite(["check", "--json"], { fs, runner: r.runner });
    expect(ok.code).toBe(0);
    expect(ok.doc).toMatchObject({ listed: true, remote: { bucket: "acme-backups" } });
    expect(r.calls[0]!.slice(0, 4)).toEqual(["rclone", "lsf", "--config", RCLONE_CONFIG_PATH]);
    // The listing itself (the names in the bucket) is not what comes back.
    expect(JSON.stringify(ok.doc)).not.toContain("fennec/");
    const bad = await offsite(["check", "--json"], { fs, runner: rclone(fs, { code: 1, stderr: "AccessDenied\n" }).runner });
    expect(bad.code).toBe(1);
    expect(bad.doc).toMatchObject({ ok: false, listed: false });
    expect(bad.doc!.error).toContain("acme-backups/prod cannot be listed: the storage refused the keys.");
    expect((await offsite(["check"], { fs, runner: rclone(fs).runner })).err).toContain("The off-site copy is reachable.");
  });

  test("sync points a product that has no destination at the one already set, and nothing else", async () => {
    const fs = box();
    expect((await offsite(["sync", "--json"], { fs, runner: rclone(fs).runner })).code).toBe(3);
    await offsite([...SET, "--yes", "--json"], { fs, runner: rclone(fs).runner });
    // A product installed after the destination was set.
    fs.seed("/opt/pampas/.env", "APP_URL=https://forms.example.com\n", 0o600);
    const dry = await offsite(["sync", "--dry-run", "--json"], { fs, runner: rclone(fs).runner });
    expect(dry.doc).toMatchObject({ dryRun: true });
    expect((await env(fs, "/opt/pampas")).has("BACKUP_RCLONE_REMOTE")).toBe(false);
    const r = rclone(fs);
    const got = await offsite(["sync", "--json"], { fs, runner: r.runner });
    expect(got.doc).toMatchObject({ changed: true });
    expect((got.doc!.products as Array<{ id: string; state: string }>).map((p) => [p.id, p.state])).toEqual([
      ["fennec", "already"],
      ["management", "already"],
      ["pampas", "set"],
      ["corsac", "kept"],
    ]);
    expect((await env(fs, "/opt/pampas")).get("BACKUP_RCLONE_REMOTE")).toBe("foxden-offsite:acme-backups/prod/pampas");
    expect(r.calls).toEqual([]);
    expect((await offsite(["sync", "--json"], { fs, runner: r.runner })).doc).toMatchObject({ changed: false });
    expect((await offsite(["sync"], { fs, runner: r.runner })).err).toContain("Nothing to change.");
  });

  test("clear takes the remote out of rclone's config and each pointer to it out of the products, and leaves an operator's own", async () => {
    const fs = box({ rclone: THEIRS });
    await offsite([...SET, "--yes", "--json"], { fs, runner: rclone(fs).runner });
    const unasked = await offsite(["clear", "--json"], { fs, runner: rclone(fs).runner });
    expect(unasked.code).toBe(2);
    expect(await fs.exists(OFFSITE_RECORD_PATH)).toBe(true);
    const got = await offsite(["clear", "--yes", "--json"], { fs, runner: rclone(fs).runner });
    expect(got.code).toBe(0);
    expect(got.doc).toMatchObject({ changed: true, products: [{ id: "fennec", state: "cleared" }, { id: "management", state: "cleared" }, { id: "corsac", state: "kept" }] });
    expect(await fs.readFile(RCLONE_CONFIG_PATH)).toBe(THEIRS);
    expect(await fs.exists(OFFSITE_RECORD_PATH)).toBe(false);
    expect((await env(fs, "/opt/codefox-crm")).has("BACKUP_RCLONE_REMOTE")).toBe(false);
    expect((await env(fs, "/opt/corsac")).get("BACKUP_RCLONE_REMOTE")).toBe("r2:fleet-backups/corsac");
    expect((await offsite(["clear", "--yes", "--json"], { fs, runner: rclone(fs).runner })).doc).toMatchObject({ changed: false });
    // A config that held only foxden's remote is removed with it.
    const alone = box();
    await offsite([...SET, "--yes", "--json"], { fs: alone, runner: rclone(alone).runner });
    const said = await offsite(["clear", "--yes"], { fs: alone, runner: rclone(alone).runner });
    expect(said.err).toContain("Cleared.");
    expect(await alone.exists(RCLONE_CONFIG_PATH)).toBe(false);
    expect((await offsite(["clear", "--dry-run", "--json"], { fs: box(), runner: rclone(alone).runner })).doc).toMatchObject({ changed: false });
  });

  test("nothing installed: exit 3; --help is this verb's own", async () => {
    const empty = new FakeFs();
    expect((await offsite(["--json"], { fs: empty, runner: rclone(empty).runner })).code).toBe(3);
    const help = await offsite(["--help"], { fs: empty, runner: rclone(empty).runner });
    expect(help.code).toBe(0);
    expect(help.out).toContain("foxden backup offsite set --provider s3|b2 --bucket <name>");
  });
});

describe("`offsite` is a verb of backup", () => {
  test("the first bare word, never the value of a flag", () => {
    expect(offsiteVerbAt(["offsite", "set", "--json"])).toBe(0);
    expect(offsiteVerbAt(["--json", "--host", "deploy@box", "offsite"])).toBe(3);
    expect(offsiteVerbAt(["--host", "offsite", "--now"])).toBe(-1);
    expect(offsiteVerbAt(["--install-dir", "offsite"])).toBe(-1);
    expect(offsiteVerbAt(["--schedule"])).toBe(-1);
    expect(offsiteVerbAt([])).toBe(-1);
  });

  test("`foxden backup offsite` reaches it with the word taken out", async () => {
    const fs = box();
    const got = await boxRun(runBackup, ["offsite", "--json"], { fs, runner: rclone(fs).runner }, { columns: 120 });
    expect(got.code).toBe(0);
    expect(got.doc).toMatchObject({ configured: false });
  });
});
