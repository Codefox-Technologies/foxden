/**
 * The control service's fixed list: what each read and each operation runs, and what each refuses before anything
 * runs. The service never takes a command line, so every argv a web request can cause is one of the shapes pinned
 * here, built from fields this file shows being judged.
 */
import { describe, expect, test } from "bun:test";
import { installedOn } from "../../src/commands/domain.ts";
import { OPS, READS } from "../../src/control/contract.ts";
import { planOp, planRead, type Box, type Plan, type Planned, type StepAnswer } from "../../src/control/ops.ts";
import { webRefusal, webSettable } from "../../src/control/web-keys.ts";
import { LINKS } from "../../src/links.ts";
import { loadManifest } from "../../src/manifest/load.ts";
import { controlBox, NOW } from "../support/control-box.ts";

async function box(extra: Parameters<typeof controlBox>[0] = {}): Promise<Box> {
  return { installed: await installedOn(controlBox(extra)) };
}

function planOf(planned: Planned | null): Plan {
  if (planned === null) throw new Error("not a name on the list");
  if (!planned.ok) throw new Error(`refused: ${planned.error}`);
  return planned.plan;
}

function refusalOf(planned: Planned | null): string {
  if (planned === null) throw new Error("not a name on the list");
  if (planned.ok) throw new Error(`planned: ${JSON.stringify(planned.plan.steps.map((s) => s.argv))}`);
  return planned.error;
}

const argvOf = (plan: Plan): string[][] => plan.steps.map((s) => s.argv);
const answer = (label: string, doc: Record<string, unknown> | null, code = 0): StepAnswer => ({ label, code, doc, error: doc === null ? "nothing printed" : null });

describe("the list", () => {
  test("a name that is not on it is not planned at all", async () => {
    const b = await box();
    for (const name of ["restore", "logs", "init", "cloud", "self-update", "db", "exec", "__proto__", ""]) {
      expect(planOp(name, {}, b)).toBeNull();
      expect(planRead(name, undefined, b)).toBeNull();
    }
  });

  test("every name on it is planned or refused, never dropped", async () => {
    const b = await box();
    for (const name of READS) expect(planRead(name, "fennec", b)).not.toBeNull();
    for (const name of OPS) expect(planOp(name, {}, b)).not.toBeNull();
  });

  test("params that are not an object, and a parameter the operation does not take, are refused", async () => {
    const b = await box();
    expect(refusalOf(planOp("restart", "fennec", b))).toContain("`params` is an object");
    expect(refusalOf(planOp("restart", ["fennec"], b))).toContain("`params` is an object");
    expect(refusalOf(planOp("restart", { product: "fennec", argv: ["--host", "evil"] }, b))).toContain('unknown parameter "argv"');
    expect(refusalOf(planOp("update", { product: "fennec", tag: "abc" }, b))).toContain('unknown parameter "tag"');
  });
});

describe("reads", () => {
  test("each runs the command that already answers it, for the box or for one installed product", async () => {
    const b = await box();
    expect(argvOf(planOf(planRead("status", undefined, b)))).toEqual([["status"]]);
    expect(argvOf(planOf(planRead("status", "fennec", b)))).toEqual([["status", "--product", "fennec"]]);
    expect(argvOf(planOf(planRead("doctor", undefined, b)))).toEqual([["doctor"]]);
    expect(argvOf(planOf(planRead("suite", undefined, b)))).toEqual([["suite"]]);
    expect(argvOf(planOf(planRead("links", undefined, b)))).toEqual([["link"]]);
    expect(argvOf(planOf(planRead("services", "corsac", b)))).toEqual([["services", "--product", "corsac"]]);
    expect(argvOf(planOf(planRead("config", "admin", b)))).toEqual([["config", "list", "--product", "management"]]);
  });

  test("a product that is not installed, or not a product, is refused naming the ones that are", async () => {
    const b = await box();
    expect(refusalOf(planRead("status", "pampas", b))).toContain("not a product installed on this box");
    expect(planRead("status", "--host", b)).toMatchObject({ ok: false, error: '"--host" is not a product installed on this box.', hints: ["One of: fennec, management, corsac."] });
    expect(refusalOf(planRead("config", undefined, b))).toContain("a product is required");
    expect(refusalOf(planRead("suite", "fennec", b))).toContain("takes no product");
    expect(refusalOf(planRead("links", "fennec", b))).toContain("takes no product");
  });

  test("status for the box is one shape: a single product's report is wrapped as `products`", async () => {
    const single: Box = { installed: (await box()).installed.filter((p) => p.manifest.id === "fennec") };
    const wrapped = planOf(planRead("status", undefined, single)).fold([answer("status", { v: 1, ok: true, installed: true, services: [] })]);
    expect(wrapped).toEqual({ ok: true, result: { v: 1, ok: true, products: [{ product: "fennec", v: 1, ok: true, installed: true, services: [] }] } });
    const sweep = { v: 1, ok: false, products: [{ product: "fennec", installed: true }, { product: "corsac", installed: true }] };
    expect(planOf(planRead("status", undefined, await box())).fold([answer("status", sweep, 1)])).toEqual({ ok: true, result: sweep });
  });

  test("a read that found something wrong is still an answer; one that refused is not", async () => {
    const b = await box();
    const doctor = { ok: false, error: "foxden doctor: 1 check failed: dns.", hints: ["foxden doctor --fail-only"], checks: [{ id: "dns", status: "fail" }], summary: { pass: 3, warn: 0, fail: 1 } };
    expect(planOf(planRead("doctor", undefined, b)).fold([answer("doctor", doctor, 1)])).toEqual({ ok: true, result: doctor });
    const refused = { ok: false, error: "foxden status: Fennec is not installed on this box.", hints: ["foxden init"], installed: false };
    expect(planOf(planRead("status", "fennec", b)).fold([answer("status", refused, 3)])).toEqual({ ok: false, result: refused });
    expect(planOf(planRead("suite", undefined, b)).fold([answer("suite", null, 1)])).toEqual({ ok: false, result: { ok: false, error: "nothing printed" } });
  });

  test("config names every key and its state, says which the web may change, and carries no value", async () => {
    const b = await box();
    const doc = {
      v: 1,
      ok: true,
      product: "fennec",
      path: "/opt/codefox-crm/.env",
      keys: [
        { key: "SEED_ORG_NAME", kind: "prompted", secret: false, state: "set", set: true, settable: true, refusal: null, required: false, about: "Organisation name", value: "Acme Ltd" },
        { key: "APP_SECRET", kind: "generated", secret: true, state: "set", set: true, settable: false, refusal: "APP_SECRET is generated by foxden init", required: true },
        { key: "BACKUP_ALERT_CMD", kind: "unmanaged", secret: false, state: "set", set: true, settable: true, refusal: null, required: false, value: "curl https://hooks.example/alert" },
        { key: "PEOPLE_MANAGED_BY", kind: "optional", secret: false, state: "absent", set: false, settable: true, refusal: null, required: false, shape: "admin-or-fennec", shapeHint: "`admin` or `fennec`", later: "a field added tomorrow" },
      ],
    };
    const got = planOf(planRead("config", "fennec", b)).fold([answer("config", doc)]);
    expect(got.ok).toBe(true);
    const text = JSON.stringify(got.result);
    expect(text).not.toContain("Acme Ltd");
    expect(text).not.toContain("hooks.example");
    expect(text).not.toContain("/opt/codefox-crm");
    expect(text).not.toContain("a field added tomorrow");
    const keys = (got.result.keys as Array<Record<string, unknown>>).map((k) => [k.key, k.state, k.web]);
    expect(keys).toEqual([
      ["SEED_ORG_NAME", "set", true],
      ["APP_SECRET", "set", false],
      // The CLI lets an operator set it; the web never does.
      ["BACKUP_ALERT_CMD", "set", false],
      ["PEOPLE_MANAGED_BY", "absent", true],
    ]);
    expect((got.result.keys as Array<Record<string, unknown>>)[3]).toMatchObject({ shape: "admin-or-fennec", shapeHint: "`admin` or `fennec`" });
  });

  test("backups asks each product for its schedule and says the newest backup, its age and size, never a path or a remote", async () => {
    const b = await box();
    const plan = planOf(planRead("backups", undefined, b, () => NOW));
    expect(argvOf(plan)).toEqual([
      ["backup", "--schedule", "--product", "fennec"],
      ["backup", "--schedule", "--product", "management"],
      ["backup", "--schedule", "--product", "corsac"],
      ["backup", "offsite"],
    ]);
    const good = {
      ok: true,
      installDir: "/opt/codefox-crm",
      script: "/opt/codefox-crm/deploy/backup.sh",
      expectedCron: "40 1 * * *",
      scheduled: true,
      cronLine: "40 1 * * * root BACKUP_ALERT_CMD='curl https://hooks.example' /opt/codefox-crm/deploy/backup.sh >> /var/log/b.log",
      schedules: [{ source: "/etc/cron.d/fennec", line: "40 1 * * * root /opt/codefox-crm/deploy/backup.sh" }],
      passphraseFile: "/etc/foxden/backup-passphrase",
      offsiteRemote: "b2:acme-backups/fennec",
      // The newest backup is a set: the dump and the uploads archive of one run, sized together.
      latest: { name: "codefox_crm-20261112-011500.dump.gpg", path: "/opt/codefox-crm/backups/codefox_crm-20261112-011500.dump.gpg", mtimeMs: NOW - 5 * 3_600_000, bytes: 4_200_000, files: 2, stamp: "20261112-011500" },
      offsiteCopy: { stamp: "20261112-011500", at: "2026-11-12T01:15:09+00:00", ok: true, reason: null },
    };
    const none = { ok: false, installDir: "/opt/codefox-auth", expectedCron: "30 1 * * *", scheduled: false, cronLine: null, schedules: [], passphraseFile: null, offsiteRemote: null, latest: null };
    const refused = { ok: false, error: "foxden backup: /opt/corsac/deploy/backup.sh is not installed.\n  → run foxden init" };
    const offsite = {
      configured: true,
      remote: { name: "foxden-offsite", provider: "s3", bucket: "acme-backups", prefix: "prod", endpoint: "https://acct.r2.cloudflarestorage.com", region: "auto", accessKeyId: "AKIA-never-shown" },
      products: [
        { id: "fennec", name: "Fennec", state: "managed", remote: "foxden-offsite", provider: "s3", bucket: "acme-backups" },
        { id: "management", name: "Admin", state: "none", remote: null, provider: null, bucket: null },
        { id: "corsac", name: "Corsac", state: "own", remote: "r2", provider: "s3", bucket: "fleet-backups" },
      ],
    };
    const got = plan.fold([answer("backups:fennec", good), answer("backups:management", none, 1), answer("backups:corsac", refused, 3), answer("offsite", offsite)]);
    expect(got).toEqual({
      ok: true,
      result: {
        ok: true,
        // The typed destination, by named field: a key that turned up in that document would not pass.
        offsite: { provider: "s3", bucket: "acme-backups", prefix: "prod", endpoint: "https://acct.r2.cloudflarestorage.com", region: "auto" },
        products: [
          {
            product: "fennec",
            name: "Fennec",
            ok: true,
            scheduled: true,
            scheduleCount: 1,
            cron: "40 1 * * *",
            expectedCron: "40 1 * * *",
            latest: { name: "codefox_crm-20261112-011500.dump.gpg", at: new Date(NOW - 5 * 3_600_000).toISOString(), ageHours: 5, bytes: 4_200_000, files: 2 },
            encrypted: true,
            offsite: true,
            copied: true,
            copyError: null,
            destination: { managed: true, provider: "s3", bucket: "acme-backups" },
          },
          { product: "management", name: "Admin", ok: false, scheduled: false, scheduleCount: 0, cron: null, expectedCron: "30 1 * * *", latest: null, encrypted: false, offsite: false, copied: null, copyError: null, destination: null },
          { product: "corsac", name: "Corsac", ok: false, error: "foxden backup: /opt/corsac/deploy/backup.sh is not installed." },
        ],
      },
    });
    const text = JSON.stringify(got);
    for (const leak of ["hooks.example", "backup-passphrase", "b2:acme", "/opt/codefox-crm/backups", "AKIA-never-shown"]) expect(text).not.toContain(leak);
    expect(argvOf(planOf(planRead("backups", "corsac", b)))).toEqual([["backup", "--schedule", "--product", "corsac"], ["backup", "offsite"]]);
    // With no destination set, or when that read fails, the rest of the answer stands.
    const bare = plan.fold([answer("backups:fennec", good), answer("backups:management", none, 1), answer("backups:corsac", refused, 3), answer("offsite", null, 3)]);
    expect(bare.result.offsite).toBeNull();
    expect((bare.result.products as Array<Record<string, unknown>>)[0]!.destination).toBeNull();
    const own = plan.fold([answer("backups:fennec", good), answer("backups:management", none, 1), answer("backups:corsac", { ...none, ok: true, schedules: [{}] }), answer("offsite", { ...offsite, configured: false, remote: null })]);
    expect(own.result.offsite).toBeNull();
    expect((own.result.products as Array<Record<string, unknown>>)[2]!.destination).toEqual({ managed: false, provider: "s3", bucket: "fleet-backups" });
  });

  test("copied is what the backup script recorded for the newest backup, never that a destination is set", async () => {
    const plan = planOf(planRead("backups", "fennec", await box(), () => NOW));
    const set = (stamp: string) => ({ name: `codefox_crm-${stamp}.dump.gpg`, path: `/opt/codefox-crm/backups/codefox_crm-${stamp}.dump.gpg`, mtimeMs: NOW - 3_600_000, bytes: 24_000, files: 2, stamp });
    const doc = { ok: true, scheduled: true, cronLine: "15 1 * * * root /opt/codefox-crm/deploy/backup.sh", expectedCron: "15 1 * * *", schedules: [{}], passphraseFile: "/etc/foxden/fennec-backup.pass" };
    const row = (extra: Record<string, unknown>) => (plan.fold([answer("backups:fennec", { ...doc, ...extra }), answer("offsite", null, 3)]).result.products as Array<Record<string, unknown>>)[0]!;
    const remote = "foxden-offsite:example-backups/fennec";
    // A destination was set after the last backup: nothing has been copied, and the page must not say it has.
    expect(row({ offsiteRemote: remote, latest: set("20261113-011500"), offsiteCopy: null })).toMatchObject({ offsite: true, copied: false, copyError: null });
    // The newest backup is a later run than the one that was copied.
    expect(row({ offsiteRemote: remote, latest: set("20261113-011500"), offsiteCopy: { stamp: "20261112-011500", at: null, ok: true, reason: null } })).toMatchObject({ offsite: true, copied: false, copyError: null });
    // The copy of the newest backup failed: the backup is still the newest one, and the reason is a sentence.
    const failed = row({ offsiteRemote: remote, latest: set("20261113-011500"), offsiteCopy: { stamp: "20261113-011500", at: null, ok: false, reason: "the storage did not answer" } });
    expect(failed).toMatchObject({ offsite: true, copied: false, copyError: "The copy failed: the storage did not answer.", latest: { name: "codefox_crm-20261113-011500.dump.gpg", bytes: 24_000, files: 2 } });
    expect(row({ offsiteRemote: remote, latest: set("20261113-011500"), offsiteCopy: { stamp: "20261113-011500", at: null, ok: true, reason: null } })).toMatchObject({ offsite: true, copied: true, copyError: null });
    // No backup yet, a destination set: not copied, whatever an old record says.
    expect(row({ offsiteRemote: remote, latest: null, offsiteCopy: { stamp: "20261112-011500", at: null, ok: true, reason: null } })).toMatchObject({ latest: null, offsite: true, copied: false, copyError: null });
    // No destination: neither copied nor not.
    expect(row({ offsiteRemote: null, latest: set("20261113-011500"), offsiteCopy: { stamp: "20261113-011500", at: null, ok: true, reason: null } })).toMatchObject({ offsite: false, copied: null, copyError: null });
  });

  test("redirects are the addresses to register at Google and Microsoft, per installed product, from `foxden domain`", async () => {
    const b = await box();
    const plan = planOf(planRead("redirects", undefined, b));
    expect(argvOf(plan)).toEqual([["domain"]]);
    const doc = {
      v: 1,
      ok: true,
      domain: "example.com",
      domains: ["example.com"],
      hosted: false,
      products: [
        { id: "fennec", name: "Fennec", url: "https://crm.example.com", redirects: { google: ["https://crm.example.com/api/integrations/google/callback"], microsoft: ["https://crm.example.com/api/integrations/microsoft/callback"] } },
        { id: "management", name: "Admin", url: "https://admin.example.com", redirects: { google: ["https://admin.example.com/api/auth/google/callback", "https://admin.example.com/api/directory/google/callback"], microsoft: [] } },
        { id: "corsac", name: "Corsac", url: "https://sign.example.com", redirects: { google: [], microsoft: [] } },
      ],
    };
    expect(plan.fold([answer("redirects", doc)])).toEqual({
      ok: true,
      result: {
        v: 1,
        ok: true,
        products: [
          { product: "fennec", name: "Fennec", google: ["https://crm.example.com/api/integrations/google/callback"], microsoft: ["https://crm.example.com/api/integrations/microsoft/callback"] },
          { product: "management", name: "Admin", google: ["https://admin.example.com/api/auth/google/callback", "https://admin.example.com/api/directory/google/callback"], microsoft: [] },
          { product: "corsac", name: "Corsac", google: [], microsoft: [] },
        ],
      },
    });
    const one = planOf(planRead("redirects", "admin", b)).fold([answer("redirects", doc)]);
    expect((one.result.products as Array<Record<string, unknown>>).map((p) => p.product)).toEqual(["management"]);
  });

  test("installable dry-runs the install of each product that is not here, with the box's own domain and address on stdin", async () => {
    const b: Box = { ...(await box()), adminEmail: "ops@example.com" };
    const plan = planOf(planRead("installable", undefined, b));
    const ids = plan.steps.map((s) => s.label);
    expect(ids).toContain("pampas");
    expect(ids).toContain("recall");
    for (const here of ["fennec", "management", "corsac", "pulse"]) expect(ids).not.toContain(here);
    for (const step of plan.steps) {
      expect(step.argv).toEqual(["init", "--products", `${step.label},management`, "--dry-run", "--offline", "--no-ip-lookup", "--env-file", "-"]);
      expect(step.stdin).toBe("FOXDEN_DOMAIN=example.com\nFOXDEN_ADMIN_EMAIL=ops@example.com\n");
    }
    const answers = plan.steps.map((s) => {
      if (s.label === "pampas") return answer("pampas", { ok: true, dryRun: true, products: [{ id: "pampas", plan: [{ preview: ["APP_SECRET=never-shown"] }] }] });
      if (s.label === "recall") return answer("recall", { ok: false, error: "foxden init: this box is too small for all 2 products; Arctic would not fit alongside the others.\n  this box: 2 vCPU · 4 GB RAM · 20 GB free disk. All 2 need at least 6 vCPU · 12 GB RAM · 60 GB disk.\n  Nothing has been written.\n  → foxden init --products management   install fewer", phase: "sizing" }, 1);
      if (s.label === "library") return answer("library", { ok: false, error: "foxden init: --non-interactive, but 2 required answers are missing:\n  orgName", missing: [{ id: "orgName", flag: "--org-name", envVar: "FOXDEN_ORG_NAME" }, { id: "googleClientId", flag: "--google-client-id", envVar: "FOXDEN_GOOGLE_CLIENT_ID" }] }, 2);
      return answer(s.label, null, null as unknown as number);
    });
    const got = plan.fold(answers);
    expect(got.ok).toBe(true);
    const rows = got.result.products as Array<Record<string, unknown>>;
    expect(rows.find((r) => r.product === "pampas")).toEqual({ product: "pampas", name: "Pampas", fits: true });
    expect(rows.find((r) => r.product === "recall")).toEqual({
      product: "recall",
      name: "Arctic",
      fits: false,
      // About the product being added, whichever one `init` happened to name, and in a sentence.
      why: "This server is too small to run Arctic beside what is already on it: it has 2 vCPU, 4 GB RAM, 20 GB free disk, and with Arctic it would need at least 6 vCPU, 12 GB RAM, 60 GB disk.",
      reason: "sizing",
    });
    // What it lacks is named by id for the console's form, never in the sentence.
    expect(rows.find((r) => r.product === "library")).toMatchObject({ fits: false, why: "Vulpes needs the company's name and the Google client set up on this server first.", reason: "answers", missing: ["orgName", "googleClientId"], facts: ["ORG_NAME", "GOOGLE_CLIENT_ID"] });
    expect(rows.find((r) => r.product === "cape")).toMatchObject({ fits: false, why: `Whether ${loadManifest("cape").name} can be added here could not be checked.`, reason: "unknown" });
    for (const row of rows) for (const id of ["orgName", "googleClientId", "basicAuthPass", "adminEmail"]) expect(String(row.why ?? "")).not.toContain(id);
    // The plan a dry run prints is not what comes back.
    expect(JSON.stringify(got)).not.toContain("never-shown");
    expect(refusalOf(planRead("installable", "pampas", b))).toContain("takes no product");
  });

  test("installable on a box that cannot answer for itself says so for every product and runs nothing", async () => {
    const noEmail = planOf(planRead("installable", undefined, await box()));
    expect(noEmail.steps).toEqual([]);
    const rows = noEmail.fold([]).result.products as Array<Record<string, unknown>>;
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) expect(row).toMatchObject({ fits: false, reason: "box", why: `${row.name} cannot be added: this server no longer holds the email address it was set up with, which a new product starts from.` });
    const noAdmin: Box = { installed: (await box()).installed.filter((p) => p.manifest.id !== "management"), adminEmail: "ops@example.com" };
    expect((planOf(planRead("installable", undefined, noAdmin)).fold([]).result.products as Array<Record<string, unknown>>)[0]).toMatchObject({ fits: false, why: expect.stringContaining("cannot be added: this server has no Admin, and a product added from the console is connected to it.") });
    const twoDomains: Box = { installed: await installedOn(controlBox({ corsac: "" , fennec: "" })), adminEmail: "ops@example.com" };
    const split = { ...twoDomains, installed: twoDomains.installed.map((p) => (p.manifest.id === "corsac" ? { ...p, env: new Map([["BASE_URL", "https://sign.other.org"]]) } : p)) };
    expect((planOf(planRead("installable", undefined, split)).fold([]).result.products as Array<Record<string, unknown>>)[0]!.why).toContain("on more than one domain (example.com, other.org)");
  });

  test("updates asks each product what it runs, what is published and whether it updates itself", async () => {
    const b = await box();
    const plan = planOf(planRead("updates", undefined, b));
    expect(argvOf(plan)).toEqual([
      ["update", "--dry-run", "--product", "fennec"],
      ["update", "--auto", "status", "--product", "fennec"],
      ["update", "--dry-run", "--product", "management"],
      ["update", "--auto", "status", "--product", "management"],
      ["update", "--dry-run", "--product", "corsac"],
      ["update", "--auto", "status", "--product", "corsac"],
    ]);
    const a = "a".repeat(40);
    const c = "c".repeat(40);
    const last = { state: "done", tag: a, finishedAt: "2026-11-11T02:00:00Z" };
    const got = plan.fold([
      answer("build:fennec", { product: "fennec", current: a, target: c, dryRun: true, changed: true }),
      answer("auto:fennec", { product: "fennec", setting: "on", key: "UPDATER_AUTO_UPDATE", auto: null, last }),
      answer("build:management", { product: "management", current: a, target: a, changed: false }),
      answer("auto:management", { product: "management", setting: "off", key: "UPDATER_AUTO_UPDATE", auto: null, last: null }),
      answer("build:corsac", { ok: false, error: "foxden update: could not reach the registry.\n  → foxden doctor" }, 1),
      answer("auto:corsac", null, 3),
    ]);
    expect(got.result.products).toEqual([
      { product: "fennec", name: "Fennec", updater: true, running: a, latest: c, newer: true, auto: true, last },
      { product: "management", name: "Admin", updater: true, running: a, latest: a, newer: false, auto: false, last: null },
      { product: "corsac", name: "Corsac", updater: true, running: null, latest: null, newer: false, auto: null, last: null, error: "foxden update: could not reach the registry." },
    ]);
  });

  test("a product with no updater is said so, and nothing is run for it", async () => {
    const fennec = (await box()).installed.find((p) => p.manifest.id === "fennec")!;
    const { updater: _updater, ...rest } = fennec.manifest;
    const bare: Box = { installed: [{ ...fennec, manifest: rest as typeof fennec.manifest }] };
    const plan = planOf(planRead("updates", undefined, bare));
    expect(plan.steps).toEqual([]);
    expect(plan.fold([]).result.products).toEqual([{ product: "fennec", name: "Fennec", updater: false, running: null, latest: null, newer: false, auto: null, last: null }]);
    expect(refusalOf(planOp("update", { product: "fennec" }, bare))).toContain("ships no updater");
    expect(refusalOf(planOp("update-auto", { product: "fennec", on: true }, bare))).toContain("ships no updater");
  });
});

describe("operations", () => {
  test("restart, update, automatic updates and a backup: the product is one that is installed, or `all` where the command has it", async () => {
    const b = await box();
    expect(argvOf(planOf(planOp("restart", { product: "fennec" }, b)))).toEqual([["restart", "--product", "fennec"]]);
    expect(argvOf(planOf(planOp("update", { product: "admin" }, b)))).toEqual([["update", "--product", "management"]]);
    expect(argvOf(planOf(planOp("update", { product: "all" }, b)))).toEqual([["update", "--all", "--no-self"]]);
    expect(argvOf(planOf(planOp("update-auto", { product: "corsac", on: true }, b)))).toEqual([["update", "--auto", "on", "--product", "corsac"]]);
    expect(argvOf(planOf(planOp("update-auto", { product: "all", on: false }, b)))).toEqual([["update", "--all", "--auto", "off"]]);
    expect(argvOf(planOf(planOp("backup-run", { product: "fennec" }, b)))).toEqual([["backup", "--now", "--product", "fennec"]]);
    expect(refusalOf(planOp("restart", { product: "all" }, b))).toContain("not a product installed");
    expect(refusalOf(planOp("restart", {}, b))).toContain("a product is required");
    expect(refusalOf(planOp("restart", { product: "pulse" }, b))).toContain("not a product installed");
    expect(refusalOf(planOp("update-auto", { product: "fennec", on: "yes" }, b))).toContain("`on` is true or false");
    expect(refusalOf(planOp("update", { product: "all" }, { installed: [] }))).toContain("nothing is installed");
  });

  test("a backup of everything runs each product in turn, and one failing does not stop the rest", async () => {
    const plan = planOf(planOp("backup-run", { product: "all" }, await box()));
    expect(argvOf(plan)).toEqual([
      ["backup", "--now", "--product", "fennec"],
      ["backup", "--now", "--product", "management"],
      ["backup", "--now", "--product", "corsac"],
    ]);
    expect(plan.stopOnFailure).toBe(false);
    const got = plan.fold([answer("fennec", { ok: true, mode: "now", code: 0 }), answer("management", { ok: false, mode: "now", code: 1 }, 1), answer("corsac", null, null as unknown as number)]);
    expect(got.ok).toBe(false);
    expect(got.result.products).toEqual([
      { product: "fennec", mode: "now", code: 0, ok: true },
      { product: "management", mode: "now", code: 1, ok: false },
      { product: "corsac", error: "nothing printed", ok: false },
    ]);
  });

  test("a config value goes to the command on stdin, never in argv, and is not what the log is given", async () => {
    const plan = planOf(planOp("config-set", { product: "fennec", key: "SEED_ORG_NAME", value: "Acme Ltd" }, await box()));
    expect(plan.steps).toEqual([{ label: "config-set", argv: ["config", "set", "SEED_ORG_NAME", "--stdin", "--product", "fennec"], stdin: "Acme Ltd", timeoutMs: plan.steps[0]!.timeoutMs }]);
    expect(JSON.stringify(plan.logged)).not.toContain("Acme");
    expect(plan.logged).toEqual({ product: "fennec", key: "SEED_ORG_NAME", secret: false });
    expect(plan.secrets).toEqual(["Acme Ltd"]);
    expect(argvOf(planOf(planOp("config-unset", { product: "fennec", key: "SEED_ORG_NAME" }, await box())))).toEqual([["config", "unset", "SEED_ORG_NAME", "--product", "fennec"]]);
  });

  test("config-set refuses what `foxden config set` refuses, in its words, before anything runs", async () => {
    const b = await box();
    expect(refusalOf(planOp("config-set", { product: "fennec", key: "NOT_A_KEY_OF_FENNEC", value: "x" }, b))).toContain("is not in Fennec's .env contract");
    expect(refusalOf(planOp("config-set", { product: "fennec", key: "APP_ORIGIN", value: "https://x.example.com" }, b))).toContain("foxden domain set");
    expect(refusalOf(planOp("config-set", { product: "fennec", key: "PEOPLE_MANAGED_BY", value: "everyone" }, b))).toContain("PEOPLE_MANAGED_BY");
    expect(refusalOf(planOp("config-set", { product: "fennec", key: "seed_org_name", value: "x" }, b))).toContain("SCREAMING_SNAKE_CASE");
    expect(refusalOf(planOp("config-set", { product: "fennec", key: "--stdin", value: "x" }, b))).toContain("SCREAMING_SNAKE_CASE");
    expect(refusalOf(planOp("config-set", { product: "fennec", key: "SEED_ORG_NAME", value: "" }, b))).toContain("cannot be blank");
    expect(refusalOf(planOp("config-set", { product: "fennec", key: "SEED_ORG_NAME", value: "a\nB=c" }, b))).toContain("one line");
    expect(refusalOf(planOp("config-set", { product: "fennec", key: "SEED_ORG_NAME", value: 7 }, b))).toContain("a value is text");
    expect(refusalOf(planOp("config-set", { product: "fennec", key: "SEED_ORG_NAME" }, b))).toContain("a value is text");
    // A required key cannot be turned off from the web either.
    expect(refusalOf(planOp("config-unset", { product: "corsac", key: "ORG_NAME" }, b))).toContain("is required");
  });

  test("the keys that are never set from the web are refused for set and unset, naming the CLI", async () => {
    const b = await box();
    const never: Array<[string, string]> = [
      ["management", "FOXDEN_CONTROL_KEY"],
      ["management", "FOXDEN_CONTROL_SOCKET"],
      ["management", "APP_SECRET"],
      ["management", "DATABASE_URL"],
      ["management", "POSTGRES_PASSWORD"],
      ["management", "ADMIN_DB_APP_PASSWORD"],
      ["management", "CODEFOX_BOX_KEY"],
      ["management", "UPDATER_SECRET"],
      ["management", "UPDATER_REGISTRY_USERNAME"],
      ["management", "UPDATER_REGISTRY_TOKEN"],
      ["management", "ADMIN_REGISTRY"],
      ["management", "TAG"],
      ["management", "COMPOSE_FILE"],
      ["management", "COMPOSE_PROFILES"],
      ["management", "BACKUP_PASSPHRASE_FILE"],
      ["management", "BACKUP_RCLONE_REMOTE"],
      ["management", "BACKUP_ALERT_CMD"],
      ["management", "BACKUP_HEARTBEAT_CMD"],
      ["management", "MONITOR_ALERT_CMD"],
      ["fennec", "CRM_REGISTRY"],
      ["corsac", "AUTH_SECRET"],
    ];
    for (const [product, key] of never) {
      for (const op of ["config-set", "config-unset"] as const) {
        const said = refusalOf(planOp(op, op === "config-set" ? { product, key, value: "x".repeat(40) } : { product, key }, b));
        expect(said).toContain(`${key} is not set from the web`);
        expect(said).toContain("with the CLI on the box");
        // The sentence says where it is set; the command itself is for a terminal and is not handed to the console.
        expect(said).not.toContain("→");
        expect(planOp(op, op === "config-set" ? { product, key, value: "x".repeat(40) } : { product, key }, b)).toMatchObject({ ok: false, hints: [] });
      }
    }
    // Arctic spells the updater's secret and the pull pair its own way: the rule is the shape, not a list.
    const arctic = loadManifest("recall");
    for (const key of ["ARCTIC_UPDATER_SECRET", "RECALL_REGISTRY", "RECALL_REGISTRY_TOKEN", "RECALL_REGISTRY_USERNAME"]) expect(webSettable(arctic, key)).toBe(false);
    expect(webRefusal(arctic, "ARCTIC_UPDATER_SECRET", "foxden config set ARCTIC_UPDATER_SECRET")).toContain("controls Docker on the box");
    // What the web is for stays settable.
    for (const key of ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "RESEND_API_KEY", "ALLOWED_EMAIL_DOMAINS", "PEOPLE_MANAGED_BY", "UPDATER_AUTO_UPDATE"]) {
      expect(webSettable(loadManifest("fennec"), key)).toBe(true);
    }
  });

  test("shared facts are set together: one command, the values on stdin as one object, only their names logged", async () => {
    const values = { GOOGLE_CLIENT_ID: "1234-abc.apps.googleusercontent.com", GOOGLE_CLIENT_SECRET: "GOCSPX-sentinel-secret" };
    const plan = planOf(planOp("suite-set", { values }, await box()));
    expect(argvOf(plan)).toEqual([["suite", "set", "--values-stdin"]]);
    expect(JSON.parse(plan.steps[0]!.stdin!)).toEqual(values);
    expect(plan.logged).toEqual({ keys: ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"] });
    expect(plan.secrets).toEqual(Object.values(values));
    expect(argvOf(planOf(planOp("suite-set", { values: { ORG_NAME: "Acme" }, force: true }, await box())))).toEqual([["suite", "set", "--values-stdin", "--force"]]);
  });

  test("suite-set refuses a name that is not a shared fact, a blank or two-line value, and the registry's pull pair", async () => {
    const b = await box();
    expect(refusalOf(planOp("suite-set", {}, b))).toContain("`values` is an object");
    expect(refusalOf(planOp("suite-set", { values: {} }, b))).toContain("at least one");
    expect(refusalOf(planOp("suite-set", { values: ["GOOGLE_CLIENT_ID"] }, b))).toContain("`values` is an object");
    expect(refusalOf(planOp("suite-set", { key: "ORG_NAME", value: "Acme" }, b))).toContain("unknown parameter");
    expect(refusalOf(planOp("suite-set", { values: { CODEFOX_BOX_KEY: "x".repeat(64) } }, b))).toContain("is not a shared fact");
    expect(refusalOf(planOp("suite-set", { values: { ORG_NAME: "Acme", NOPE: "x" } }, b))).toContain('"NOPE" is not a shared fact');
    expect(refusalOf(planOp("suite-set", { values: { ORG_NAME: "  " } }, b))).toContain("cannot be blank");
    expect(refusalOf(planOp("suite-set", { values: { ORG_NAME: "a\nb" } }, b))).toContain("one line");
    expect(refusalOf(planOp("suite-set", { values: { ORG_NAME: 3 } }, b))).toContain("a value is text");
    expect(refusalOf(planOp("suite-set", { values: { UPDATER_REGISTRY_TOKEN: "ghp_notreallyatoken000000" } }, b))).toContain("is not set from the web");
    expect(refusalOf(planOp("suite-set", { values: { ORG_NAME: "Acme" }, force: "yes" }, b))).toContain("`force` is true or false");
  });

  test("email: a key, a sender, or both; the key is piped in and the sender cannot be read as a flag", async () => {
    const key = "re_SENTINEL0123456789abcdef";
    const both = planOf(planOp("email-set", { apiKey: key, from: "Acme <hello@example.com>" }, await box()));
    expect(both.steps[0]).toMatchObject({ argv: ["email", "set", "--from", "Acme <hello@example.com>", "--resend-key-stdin"], stdin: key });
    expect(both.logged).toEqual({ from: "Acme <hello@example.com>", apiKey: "(given)" });
    expect(JSON.stringify(both.steps[0]!.argv)).not.toContain(key);
    const keyOnly = planOf(planOp("email-set", { apiKey: key }, await box()));
    expect(keyOnly.steps[0]).toMatchObject({ argv: ["email", "set", "--resend-key-stdin"], stdin: key });
    const fromOnly = planOf(planOp("email-set", { from: "hello@example.com" }, await box()));
    expect(fromOnly.steps[0]!.argv).toEqual(["email", "set", "--from", "hello@example.com"]);
    expect(fromOnly.steps[0]!.stdin).toBeUndefined();
    const b = await box();
    expect(refusalOf(planOp("email-set", {}, b))).toContain("or both");
    expect(refusalOf(planOp("email-set", { from: "not an address" }, b))).toContain("is an email address");
    expect(refusalOf(planOp("email-set", { from: "--yes <a@example.com>" }, b))).toContain("is an email address");
    expect(refusalOf(planOp("email-set", { apiKey: "sk-wrong-kind-of-key" }, b))).toContain("Resend API key");
    expect(refusalOf(planOp("email-set", { apiKey: key, provider: "ses" }, b))).toContain("unknown parameter");
  });

  test("a domain is a bare name; anything else is refused in `init`'s own words", async () => {
    const b = await box();
    expect(argvOf(planOf(planOp("domain-set", { domain: " Example.COM " }, b)))).toEqual([["domain", "set", "example.com"]]);
    expect(refusalOf(planOp("domain-set", {}, b))).toContain("a domain is required");
    expect(refusalOf(planOp("domain-set", { domain: "https://example.com" }, b))).toContain("not a URL");
    expect(refusalOf(planOp("domain-set", { domain: "203.0.113.7" }, b))).toContain("IP address");
    expect(refusalOf(planOp("domain-set", { domain: "--skip-dns-check.example.com" }, b))).toContain("letters, digits");
    expect(refusalOf(planOp("domain-set", { domain: "exa$mple.com" }, b))).toContain("letters, digits");
  });

  test("links: all of them, or the ones named, which must be links", async () => {
    const b = await box();
    const id = LINKS[0]!.id;
    expect(argvOf(planOf(planOp("link-set", {}, b)))).toEqual([["link", "set"]]);
    expect(argvOf(planOf(planOp("link-set", { only: [id], force: true }, b)))).toEqual([["link", "set", "--force", "--only", id]]);
    expect(refusalOf(planOp("link-set", { only: ["--force"] }, b))).toContain("is a list of links");
    expect(refusalOf(planOp("link-set", { only: [] }, b))).toContain("is a list of links");
    expect(refusalOf(planOp("link-set", { only: id }, b))).toContain("is a list of links");
    expect(refusalOf(planOp("link-set", { force: 1 }, b))).toContain("`force` is true or false");
  });

  test("handing a product's people to Admin: the two keys, then the restart, stopping at the first that fails", async () => {
    const plan = planOf(planOp("people-to-admin", { product: "fennec" }, await box()));
    expect(plan.steps.map((s) => [s.argv, s.stdin])).toEqual([
      [["config", "set", "PEOPLE_MANAGED_BY", "--stdin", "--product", "fennec"], "admin"],
      [["config", "set", "ACCESS_ENFORCEMENT", "--stdin", "--product", "fennec"], "enforce"],
      [["restart", "--product", "fennec"], undefined],
    ]);
    expect(plan.stopOnFailure).toBe(true);
    expect(plan.logged).toEqual({ product: "fennec", keys: ["PEOPLE_MANAGED_BY", "ACCESS_ENFORCEMENT"] });
    const done = plan.fold([answer("set PEOPLE_MANAGED_BY", { changed: true }), answer("set ACCESS_ENFORCEMENT", { changed: true }), answer("restart", { healthy: true })]);
    expect(done).toMatchObject({ ok: true, result: { ok: true, steps: [{ step: "set PEOPLE_MANAGED_BY", ok: true }, { step: "set ACCESS_ENFORCEMENT", ok: true }, { step: "restart", ok: true, result: { healthy: true } }] } });
    const stopped = plan.fold([answer("set PEOPLE_MANAGED_BY", { ok: false, error: "refused" }, 1)]);
    expect(stopped).toMatchObject({ ok: false, result: { ok: false, steps: [{ step: "set PEOPLE_MANAGED_BY", ok: false }] } });
  });

  test("handing Culpeo's people to Admin sets enforce too, and finishes a box left on shadow", async () => {
    const culpeo = (env: Record<string, string>): Promise<Box> => box().then((b) => ({ installed: [...b.installed, {
      manifest: loadManifest("communications"),
      env: new Map(Object.entries({ CODEFOX_AUTH_ISSUER: "https://admin.example.com", CODEFOX_AUTH_ORIGIN: "https://admin.example.com", CODEFOX_AUTH_FEED_SECRET: "s", ...env })),
    }] }));
    const steps = (b: Box) => planOf(planOp("people-to-admin", { product: "communications" }, b)).steps.map((s) => [s.argv, s.stdin]);
    const expected = [
      [["config", "set", "STAFF_MANAGED_BY", "--stdin", "--product", "communications"], "admin"],
      [["config", "set", "ACCESS_ENFORCEMENT", "--stdin", "--product", "communications"], "enforce"],
      [["restart", "--product", "communications"], undefined],
    ];
    expect(steps(await culpeo({}))).toEqual(expected);
    // A box installed before enforce came with the people: admin, left on shadow.
    expect(steps(await culpeo({ STAFF_MANAGED_BY: "admin", ACCESS_ENFORCEMENT: "shadow" }))).toEqual(expected);
    expect(refusalOf(planOp("people-to-admin", { product: "communications" }, await culpeo({ STAFF_MANAGED_BY: "admin", ACCESS_ENFORCEMENT: "enforce" })))).toContain("already managed in Admin");
  });

  test("captcha-set: the three keys in one import on stdin, then the restart; the secret is held back from every record", async () => {
    const withPampas: Box = { installed: [...(await box()).installed, { manifest: loadManifest("pampas"), env: new Map() }] };
    const plan = planOf(planOp("captcha-set", { product: "pampas", provider: "turnstile", siteKey: "site-key", secret: "the-secret" }, withPampas));
    expect(plan.steps.map((s) => [s.argv, s.stdin])).toEqual([
      [["config", "import", "-", "--product", "pampas"], "CAPTCHA_PROVIDER=turnstile\nCAPTCHA_SITE_KEY=site-key\nCAPTCHA_SECRET=the-secret\n"],
      [["restart", "--product", "pampas"], undefined],
    ]);
    expect(plan.stopOnFailure).toBe(true);
    expect(plan.secrets).toEqual(["the-secret"]);
    expect(JSON.stringify(plan.logged)).not.toContain("the-secret");
    const cleared = planOf(planOp("captcha-clear", { product: "pampas" }, withPampas));
    expect(cleared.steps[0]!.stdin).toBe("CAPTCHA_PROVIDER=\nCAPTCHA_SITE_KEY=\nCAPTCHA_SECRET=\n");
    expect(cleared.steps[1]!.argv).toEqual(["restart", "--product", "pampas"]);
  });

  test("captcha-set refuses a product with no captcha, another provider, and a key that is not one plain line", async () => {
    const withPampas: Box = { installed: [...(await box()).installed, { manifest: loadManifest("pampas"), env: new Map() }] };
    const ok = { product: "pampas", provider: "turnstile", siteKey: "site", secret: "secret" };
    expect(refusalOf(planOp("captcha-set", { ...ok, product: "fennec" }, withPampas))).toContain("has no captcha settings");
    expect(refusalOf(planOp("captcha-set", { ...ok, provider: "recaptcha" }, withPampas))).toContain("turnstile or hcaptcha");
    expect(refusalOf(planOp("captcha-set", { ...ok, secret: "a\nCAPTCHA_PROVIDER=x" }, withPampas))).toContain("`secret` is one line");
    expect(refusalOf(planOp("captcha-set", { ...ok, siteKey: "" }, withPampas))).toContain("`siteKey` is one line");
    expect(refusalOf(planOp("captcha-set", { ...ok, extra: 1 }, withPampas))).toContain("extra");
    expect(refusalOf(planOp("captcha-clear", { product: "corsac" }, withPampas))).toContain("has no captcha settings");
  });

  test("people-to-admin refuses a product that is not connected to Admin, one already there, Admin itself, and one with no such setting", async () => {
    const b = await box();
    const notConnected = refusalOf(planOp("people-to-admin", { product: "corsac" }, b));
    expect(notConnected).toContain("Corsac is not connected to Admin yet");
    expect(notConnected).toContain("CODEFOX_AUTH_ISSUER");
    expect(refusalOf(planOp("people-to-admin", { product: "admin" }, b))).toContain("nothing to hand over");
    const already = await box({ fennec: "PEOPLE_MANAGED_BY=admin\nACCESS_ENFORCEMENT=enforce\n" });
    expect(refusalOf(planOp("people-to-admin", { product: "fennec" }, already))).toContain("already managed in Admin");
    // Half way there is finished, not refused.
    const half = await box({ fennec: "PEOPLE_MANAGED_BY=admin\nACCESS_ENFORCEMENT=shadow\n" });
    expect(planOf(planOp("people-to-admin", { product: "fennec" }, half)).steps).toHaveLength(3);
    const arctic = loadManifest("recall");
    const withArctic: Box = { installed: [{ manifest: arctic, env: new Map() }] };
    expect(refusalOf(planOp("people-to-admin", { product: "arctic" }, withArctic))).toContain("has no setting for who manages its people");
  });

  test("no plan puts a value a person typed into argv", async () => {
    const b = await box();
    const typed = ["SENTINEL-value-0123456789", "re_SENTINEL0123456789abcdef"];
    const plans = [
      planOp("config-set", { product: "fennec", key: "SEED_ORG_NAME", value: typed[0] }, b),
      planOp("config-set", { product: "fennec", key: "GOOGLE_CLIENT_SECRET", value: typed[0] }, b),
      planOp("suite-set", { values: { GOOGLE_CLIENT_SECRET: typed[0], ORG_NAME: typed[0] } }, b),
      planOp("email-set", { apiKey: typed[1], from: "hello@example.com" }, b),
    ];
    for (const planned of plans) {
      const plan = planOf(planned);
      for (const word of plan.steps.flatMap((s) => s.argv)) for (const value of typed) expect(word).not.toContain(value);
      for (const value of typed) expect(JSON.stringify(plan.logged)).not.toContain(value);
    }
  });

  test("the off-site destination is typed fields; the key pair goes in on stdin and is not what the log is given", async () => {
    const keys = { accessKeyId: "AKIASENTINEL0000KEYID", secretAccessKey: "SENTINELsecret/Key+0123456789abcdef" };
    const b = await box();
    const plan = planOf(planOp("backup-offsite-set", { provider: "s3", bucket: "acme-backups", prefix: "/prod/", endpoint: "https://ACCT.r2.cloudflarestorage.com", region: "auto", ...keys }, b));
    expect(plan.steps).toHaveLength(1);
    expect(plan.steps[0]!.argv).toEqual(["backup", "offsite", "set", "--provider", "s3", "--bucket", "acme-backups", "--prefix", "prod", "--endpoint", "https://acct.r2.cloudflarestorage.com", "--region", "auto", "--keys-stdin"]);
    expect(JSON.parse(plan.steps[0]!.stdin!)).toEqual(keys);
    expect(plan.logged).toEqual({ provider: "s3", bucket: "acme-backups", prefix: "prod", endpoint: "https://acct.r2.cloudflarestorage.com", region: "auto", keys: "(given)" });
    expect(plan.secrets).toEqual([keys.secretAccessKey, keys.accessKeyId]);
    for (const text of [plan.steps[0]!.argv.join(" "), JSON.stringify(plan.logged)]) {
      expect(text).not.toContain(keys.secretAccessKey);
      expect(text).not.toContain(keys.accessKeyId);
    }
    const b2 = planOf(planOp("backup-offsite-set", { provider: "b2", bucket: "acme-b2-copies", ...keys, force: true, dryRun: true }, b));
    expect(b2.steps[0]!.argv).toEqual(["backup", "offsite", "set", "--provider", "b2", "--bucket", "acme-b2-copies", "--keys-stdin", "--force", "--dry-run"]);
    expect(b2.logged).toMatchObject({ force: true, dryRun: true });
    expect(argvOf(planOf(planOp("backup-offsite-clear", {}, b)))).toEqual([["backup", "offsite", "clear"]]);
  });

  test("backup-offsite-set refuses a raw rclone string, a field out of shape, a missing key and a parameter it does not take", async () => {
    const b = await box();
    const keys = { accessKeyId: "AKIASENTINEL0000KEYID", secretAccessKey: "SENTINELsecret/Key+0123456789abcdef" };
    const said = (params: Record<string, unknown>) => refusalOf(planOp("backup-offsite-set", params, b));
    expect(said({ remote: "r2:bucket/path", ...keys })).toContain('unknown parameter "remote"');
    expect(said({ provider: "s3", bucket: ":s3,access_key_id=A,secret_access_key=B:bucket", ...keys })).toContain("`bucket` is an S3 bucket name");
    expect(said({ provider: "s3", bucket: "other-remote:bucket", ...keys })).toContain("`bucket`");
    expect(said({ provider: "s3", bucket: "--config", ...keys })).toContain("`bucket`");
    expect(said({ provider: "sftp", bucket: "acme-backups", ...keys })).toContain("`provider` is s3");
    expect(said({ provider: "s3", bucket: "acme-backups", endpoint: "http://plain.example.com", ...keys })).toContain("`endpoint` is an https address");
    expect(said({ provider: "s3", bucket: "acme-backups", prefix: "../../etc", ...keys })).toContain("`prefix`");
    expect(said({ provider: "b2", bucket: "acme-backups", endpoint: "https://s3.example.com", ...keys })).toContain("are for s3");
    expect(said({ provider: "s3", bucket: "acme-backups", accessKeyId: keys.accessKeyId })).toContain("`secretAccessKey`");
    expect(said({ provider: "s3", bucket: "acme-backups", secretAccessKey: keys.secretAccessKey })).toContain("`accessKeyId`");
    expect(said({ provider: "s3", bucket: "acme-backups", ...keys, secretAccessKey: "two\nlines of secret" })).toContain("`secretAccessKey`");
    expect(said({ provider: "s3", bucket: "acme-backups", ...keys, force: "yes" })).toContain("`force` is true or false");
    expect(said({ provider: "s3", bucket: "acme-backups", ...keys, dryRun: 1 })).toContain("`dryRun` is true or false");
    expect(refusalOf(planOp("backup-offsite-clear", { product: "fennec" }, b))).toContain("unknown parameter");
    // The free-text key stays shut: this operation is the only door.
    expect(refusalOf(planOp("config-set", { product: "fennec", key: "BACKUP_RCLONE_REMOTE", value: "r2:bucket/fennec" }, b))).toContain("BACKUP_RCLONE_REMOTE is not set from the web");
    expect(refusalOf(planOp("config-unset", { product: "fennec", key: "BACKUP_RCLONE_REMOTE" }, b))).toContain("is not set from the web");
  });

  test("adding a product is init for it and Admin, then the links, then the off-site destination when there is one", async () => {
    const b: Box = { ...(await box()), adminEmail: "ops@example.com" };
    const plan = planOf(planOp("product-add", { product: "pampas" }, b));
    expect(plan.steps.map((s) => [s.label, s.argv, s.stdin])).toEqual([
      ["install", ["init", "--products", "pampas,management", "--env-file", "-"], "FOXDEN_DOMAIN=example.com\nFOXDEN_ADMIN_EMAIL=ops@example.com\n"],
      ["links", ["link", "set"], undefined],
    ]);
    expect(plan.stopOnFailure).toBe(true);
    expect(plan.logged).toEqual({ product: "pampas" });
    const withOffsite = planOf(planOp("product-add", { product: "forms" }, { ...b, offsite: true }));
    expect(withOffsite.steps.map((s) => s.argv)).toEqual([["init", "--products", "pampas,management", "--env-file", "-"], ["link", "set"], ["backup", "offsite", "sync"]]);

    // What comes back: where it is and whether it answers. A password init made, a first-owner link, the passphrase
    // file and the off-site string stay on the box.
    const init = {
      ok: true,
      products: [
        {
          id: "pampas",
          name: "Pampas",
          url: "https://forms.example.com",
          installDir: "/opt/pampas",
          generatedKeys: ["APP_SECRET"],
          backupPassphraseFile: "/etc/foxden/pampas.pass",
          offsite: ":s3,secret_access_key=LEAK:bucket",
          healthy: true,
          tls: true,
          mailOff: true,
          botIdentityPending: false,
          signIn: { basicAuthUser: null, adminEmail: "ops@example.com", adminEmailKey: "ALLOWED_EMAILS", sso: null, madePassword: "LEAK-made-password", setupUrl: "https://forms.example.com/setup?token=LEAK" },
        },
        { id: "management", name: "Admin", url: "https://admin.example.com", healthy: true, tls: true, signIn: { adminEmail: "ops@example.com", sso: "google", emailLink: true } },
      ],
      applied: [{ id: "pampas:env", changed: true, note: "wrote LEAK", ms: 12 }, { id: "management:env", changed: false, ms: 3 }],
    };
    const done = withOffsite.fold([answer("install", init), answer("links", { changed: true, links: [] }), answer("offsite", { changed: true, products: [] })]);
    expect(done).toEqual({
      ok: true,
      result: {
        ok: true,
        products: [
          { id: "pampas", name: "Pampas", url: "https://forms.example.com", healthy: true, tls: true, mailOff: true, signIn: { adminEmail: "ops@example.com", sso: null, shownOnTheBoxOnly: true } },
          { id: "management", name: "Admin", url: "https://admin.example.com", healthy: true, tls: true, signIn: { adminEmail: "ops@example.com", sso: "google", emailLink: true } },
        ],
        applied: [{ id: "pampas:env", changed: true }, { id: "management:env", changed: false }],
        links: { ok: true, changed: true },
        // This box sends no mail yet, so there was none to hand the new product.
        email: null,
        offsite: { ok: true, changed: true },
      },
    });
    expect(JSON.stringify(done)).not.toContain("LEAK");
    expect(JSON.stringify(done)).not.toContain("/etc/foxden");

    // Installed, but a later step failed: the install stands and the job says which step did not.
    const half = plan.fold([answer("install", init), answer("links", { ok: false, error: "foxden link: docker could not recreate Fennec.\n  → foxden link set" }, 1)]);
    expect(half).toMatchObject({ ok: false, result: { ok: false, links: { ok: false, error: "foxden link: docker could not recreate Fennec." }, offsite: null } });
    expect((half.result.products as unknown[]).length).toBe(2);

    // Init refused: its sentence, its kind, and the answers it lacks by name. Nothing was written.
    const small = plan.fold([answer("install", { ok: false, phase: "sizing", error: "foxden init: this box is too small for all 2 products; Pampas would not fit alongside the others.\n  Nothing has been written.\n  → foxden init --products management   install fewer", hints: ["foxden init --products management   install fewer"] }, 1)]);
    expect(small).toEqual({
      ok: false,
      result: { ok: false, error: "This server is too small to run Pampas beside what is already on it.", hints: ["foxden init --products management   install fewer"], reason: "sizing" },
    });
    const asks = plan.fold([answer("install", { ok: false, error: "foxden init: --non-interactive, but 1 required answer is missing:", missing: [{ id: "orgName", flag: "--org-name", envVar: "FOXDEN_ORG_NAME" }] }, 2)]);
    expect(asks.result).toMatchObject({ error: "Pampas needs the company's name set up on this server first.", reason: "answers", missing: ["orgName"], facts: ["ORG_NAME"] });
    // An answer no shared fact gives: said without its name.
    const gate = plan.fold([answer("install", { ok: false, error: "foxden init: --non-interactive, but 1 required answer is missing:", missing: [{ id: "basicAuthPass", flag: "--basic-auth-pass-file", envVar: "FOXDEN_BASIC_AUTH_PASS" }] }, 2)]);
    expect(gate.result).toMatchObject({ error: "Pampas cannot be added from here yet: installing it asks a question that is answered on the server itself.", reason: "answers", missing: ["basicAuthPass"] });
    // An install that began and failed says what the installer said, as a sentence.
    const broke = plan.fold([answer("install", { ok: false, phase: "apply", error: "foxden init: docker compose pull failed for Pampas (exit 1).\n  Nothing has been written.\n  → foxden init --resume   carry on" }, 1)]);
    expect(broke.result).toMatchObject({ error: "Pampas was not installed: docker compose pull failed for Pampas.", reason: "apply" });
    expect(plan.fold([answer("install", null, null as unknown as number)]).result).toMatchObject({ ok: false, error: "Pampas was not installed: nothing printed" });
  });

  test("a product added to a box that already sends mail is handed the key and the sender the others send with", async () => {
    // Pampas was added from the console, then held no mail key: the Connections card read "Missing in 1 of 4" (F35).
    const mail = "RESEND_API_KEY=re_HELD0123456789abcdef\n";
    const sending: Box = { installed: await installedOn(controlBox({ fennec: mail, admin: `${mail}RESEND_FROM_EMAIL=hello@example.com\n` })), adminEmail: "ops@example.com" };
    const plan = planOf(planOp("product-add", { product: "pampas" }, sending));
    expect(plan.steps.map((s) => [s.label, s.argv])).toEqual([
      ["install", ["init", "--products", "pampas,management", "--env-file", "-"]],
      ["links", ["link", "set"]],
      ["email", ["email", "sync"]],
    ]);
    const init = { ok: true, products: [{ id: "pampas", name: "Pampas", url: "https://forms.example.com", healthy: true, tls: true }], applied: [] };
    const done = plan.fold([answer("install", init), answer("links", { changed: true }), answer("email", { changed: true, plan: { products: [] } })]);
    expect(done).toMatchObject({ ok: true, result: { email: { ok: true, changed: true }, offsite: null } });
    // The install stands when the hand-over fails, and the job says which step did not work.
    const failed = plan.fold([answer("install", init), answer("links", { changed: true }), answer("email", { ok: false, error: "foxden email: docker could not recreate Pampas.\n  → foxden email sync   run it again" }, 1)]);
    expect(failed).toMatchObject({ ok: false, result: { email: { ok: false, error: "foxden email: docker could not recreate Pampas." } } });
    // Two products holding different keys is no answer: nothing is handed over.
    const apart: Box = { installed: await installedOn(controlBox({ fennec: mail, admin: "RESEND_API_KEY=re_OTHER0123456789abcdef\n" })), adminEmail: "ops@example.com" };
    expect(planOf(planOp("product-add", { product: "pampas" }, apart)).steps.map((s) => s.label)).toEqual(["install", "links"]);
  });

  test("product-add refuses, before anything runs, a product that is installed, not installable, unknown, or that the box cannot answer for", async () => {
    const b: Box = { ...(await box()), adminEmail: "ops@example.com" };
    expect(refusalOf(planOp("product-add", { product: "fennec" }, b))).toBe("Fennec is already installed on this box.");
    expect(refusalOf(planOp("product-add", { product: "admin" }, b))).toContain("already installed");
    expect(refusalOf(planOp("product-add", { product: "pulse" }, b))).toBe("foxden does not install Pulse; it only operates one that is already there.");
    expect(refusalOf(planOp("product-add", { product: "--force" }, b))).toContain("is not a product of the suite");
    expect(refusalOf(planOp("product-add", { product: "pampas,recall" }, b))).toContain("is not a product of the suite");
    expect(refusalOf(planOp("product-add", {}, b))).toContain("a product is required");
    expect(refusalOf(planOp("product-add", { product: "pampas", domain: "evil.example" }, b))).toContain('unknown parameter "domain"');
    const noEmail = refusalOf(planOp("product-add", { product: "pampas" }, await box()));
    expect(noEmail).toBe("this server no longer holds the email address it was set up with, which a new product starts from.");
    // An address out of the box's own files is still held to a shape before it is written anywhere.
    for (const adminEmail of ["ops@example.com\nFOXDEN_PRODUCTS=recall", "ops example.com", "'ops'@example.com", ""]) {
      expect(refusalOf(planOp("product-add", { product: "pampas" }, { ...b, adminEmail }))).toContain("no longer holds the email address it was set up with");
    }
    const noAdmin: Box = { installed: b.installed.filter((p) => p.manifest.id !== "management"), adminEmail: "ops@example.com" };
    expect(refusalOf(planOp("product-add", { product: "pampas" }, noAdmin))).toContain("this server has no Admin");
  });
});
