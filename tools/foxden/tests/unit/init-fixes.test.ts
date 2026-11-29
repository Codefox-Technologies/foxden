// Phase 2 adversarial-review fixes (init orchestration): placeholder seeding,
// template ordering, hoisted firewall, ingress merge + caddy restart, path
// routes, per-product cron markers, per-product backup passphrases.
import { readFileSync } from "node:fs";
import * as path from "node:path";
import { describe, expect, test } from "bun:test";
import {
  buildFirewallStep,
  commandFailure,
  dockerAptFlavour,
  isSshSession,
  mustMutate,
  osReleaseCodename,
  parseSshdPorts,
  resolveSshPorts,
  sshPortFromEnv,
  buildIngressSteps,
  buildMultiPlan,
  defaultPassphraseFile,
  ingressCaddyfile,
  ingressSiteFor,
  type ExecContext,
} from "../../src/commands/init/plan.ts";
import { stepsForSelection } from "../../src/commands/init/steps.ts";
import { parseEnv } from "../../src/env/parse.ts";
import { loadManifest } from "../../src/manifest/load.ts";
import { ANSWERS, seedOps, secretsFor, seededValues } from "../support/seed-ops.ts";
import { fakeCtx } from "../support/exec-ctx.ts";
import { planInput } from "../support/plan-inputs.ts";
import { ok } from "../support/ops-box.ts";

const fennec = loadManifest("fennec");
const management = loadManifest("management");
const pampas = loadManifest("pampas");
const recall = loadManifest("recall");

const CRM_EXAMPLE = readFileSync(path.join(import.meta.dir, "../../../../products/crm/.env.example"), "utf8");
const AUTH_EXAMPLE = readFileSync(
  path.join(import.meta.dir, "../../../../products/admin/apps/auth/.env.example"),
  "utf8",
);
const PAMPAS_EXAMPLE = readFileSync(path.join(import.meta.dir, "../../../../products/pampas/.env.example"), "utf8");
const RECALL_EXAMPLE = readFileSync(path.join(import.meta.dir, "../fixtures/env/env.prod.example"), "utf8");

function kvOf(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of parseEnv(text)) if (line.kind === "kv") out[line.key] = line.value;
  return out;
}

// Finding 1: placeholder APP_SECRET survives; GOOGLE_PROVIDER is pinned whatever the example says

describe("fresh install seeds generated + fixed rows even over shipped placeholders", () => {
  const current = kvOf(CRM_EXAMPLE);
  const secrets = secretsFor(fennec);
  const byKey = seededValues({ manifest: fennec, secrets, current, fresh: true });

  test("the crm example ships APP_SECRET blank (the 38-char placeholder passed min(32)) and names no Google provider", () => {
    // Blank with the example's own `# generate:` trailer, which the parser keeps as the value.
    expect((current.APP_SECRET ?? "").replace(/\s*#.*$/, "").trim()).toBe("");
    // It shipped `mock` earlier: a customer's box must never run the sample-data provider.
    expect(current.GOOGLE_PROVIDER).toBe("");
  });

  test("APP_SECRET is replaced with this run's generated secret, not left as change-me", () => {
    expect(byKey.APP_SECRET).toBe(secrets.APP_SECRET!);
  });

  test("the fixed GOOGLE_PROVIDER=google applies over the example's blank", () => {
    expect(byKey.GOOGLE_PROVIDER).toBe("google");
  });

  test("a fixed row whose shipped value is already correct is not reflowed", () => {
    // MCP_HTTP_PORT=3100 in the example matches the manifest constant.
    expect(byKey.MCP_HTTP_PORT).toBeUndefined();
  });
});

describe("re-run: a value byte-identical to the example is a placeholder, an operator value is data", () => {
  const exampleValues = kvOf(CRM_EXAMPLE);
  const secrets = secretsFor(fennec);
  const seed = (current: Record<string, string>) => seededValues({ manifest: fennec, secrets, current, exampleValues });

  test("a surviving placeholder APP_SECRET is regenerated; a blank GOOGLE_PROVIDER is pinned to google", () => {
    const byKey = seed({ ...exampleValues });
    expect(byKey.APP_SECRET).toBe(secrets.APP_SECRET!);
    expect(byKey.GOOGLE_PROVIDER).toBe("google");
  });

  test("a real operator secret and a hand-set value are never touched", () => {
    const byKey = seed({
      ...exampleValues,
      APP_SECRET: "a".repeat(64),
      POSTGRES_PASSWORD: "operator-pass",
      GOOGLE_PROVIDER: "workspace-custom",
    });
    expect(byKey.APP_SECRET).toBeUndefined();
    expect(byKey.POSTGRES_PASSWORD).toBeUndefined();
    expect(byKey.GOOGLE_PROVIDER).toBeUndefined();
    // …and the template reads the operator's live password.
    expect(byKey.DATABASE_URL).toBe("postgres://crm:operator-pass@db:5432/codefox_crm");
  });
});

describe("recall byte-parity: the new rules change nothing for the blank-key example", () => {
  const current = kvOf(RECALL_EXAMPLE);
  const ops = seedOps({
    manifest: recall,
    answers: { ...ANSWERS, domain: "meet.example.com", basicAuthUser: "arctic", basicAuthPass: "pw", backupPassphraseFile: "/etc/foxden/arctic-backup.pass" },
    basicAuthHash: "$2a$14$hash",
    current,
    fresh: true,
  });
  const keys = new Set(ops.map((o) => o.key));

  test("already-correct fixed lines (inline comments included) are never rewritten", () => {
    // The stack-internal URLs and the SQLite path moved into docker-compose.yml
    // (2026-09-08); the manifest no longer has a row to write for them.
    for (const key of ["BOT_SERVICE_URL", "ARCTIC_UPDATER_URL", "DATABASE_PATH", "PUBLIC_BASE_URL", "AUTH_URL"]) {
      expect(keys.has(key), key).toBe(false);
    }
    expect(keys.has("STACK_NAME")).toBe(false);
    expect(keys.has("COMPOSE_PROFILES")).toBe(true);
  });

  test("on a re-run over a real .env no generated secret is regenerated", () => {
    const real = { ...current, AUTH_SECRET: "b".repeat(64), BOT_SERVICE_SECRET: "c".repeat(64), ARCTIC_UPDATER_SECRET: "d".repeat(64), CRON_SECRET: "e".repeat(64) };
    const rerun = seedOps({
      manifest: recall,
      answers: { ...ANSWERS, domain: "meet.example.com", basicAuthUser: "arctic", basicAuthPass: "pw" },
      basicAuthHash: "$2a$14$hash",
      current: real,
      exampleValues: current,
    });
    for (const key of ["AUTH_SECRET", "BOT_SERVICE_SECRET", "ARCTIC_UPDATER_SECRET", "CRON_SECRET"]) {
      expect(rerun.some((o) => o.key === key), key).toBe(false);
    }
  });
});

// Finding 2 — pampas DATABASE_URL empty password / template ordering

describe("template rows resolve AFTER this run's generated rows", () => {
  test("full pampas seed: POSTGRES_PASSWORD non-empty and DATABASE_URL carries the same value", () => {
    const current = kvOf(PAMPAS_EXAMPLE);
    const byKey = seededValues({ manifest: pampas, answers: { ...ANSWERS, domain: "forms.example.com" }, current, fresh: true });
    expect(byKey.POSTGRES_PASSWORD).toBeDefined();
    expect(byKey.POSTGRES_PASSWORD).not.toBe("");
    expect(byKey.DATABASE_URL).toBe(`postgres://pampas:${byKey.POSTGRES_PASSWORD}@db:5432/pampas`);
    expect(byKey.DATABASE_URL).not.toContain("pampas:@db");
  });

  test("a placeholder POSTGRES_PASSWORD in the file never leaks into the template", () => {
    const secrets = secretsFor(fennec);
    const byKey = seededValues({
      manifest: fennec,
      secrets,
      current: { POSTGRES_PASSWORD: "change-me" },
      exampleValues: { POSTGRES_PASSWORD: "change-me" },
    });
    expect(byKey.POSTGRES_PASSWORD).toBe(secrets.POSTGRES_PASSWORD!);
    expect(byKey.DATABASE_URL).toBe(`postgres://crm:${secrets.POSTGRES_PASSWORD}@db:5432/codefox_crm`);
  });
});

// Admin tenant identity — the derived shapes the manifest now declares

describe("management derived rows: HOME_ORG_ID (org-id) and SIGNIN_ALLOWED_DOMAINS (email-domain)", () => {
  test("ops@acme.io → org_acme_io and acme.io, overwriting the example's codefox identity", () => {
    const current = kvOf(AUTH_EXAMPLE);
    const byKey = seededValues({
      manifest: management,
      answers: { ...ANSWERS, domain: "admin.example.com", adminEmail: "ops@acme.io" },
      current,
      fresh: true,
    });
    expect(byKey.HOME_ORG_ID).toBe("org_acme_io");
    expect(byKey.SIGNIN_ALLOWED_DOMAINS).toBe("acme.io");
    expect(byKey.BOOTSTRAP_ADMIN_EMAIL).toBe("ops@acme.io");
  });

  test("a re-run keeps what an earlier run or the operator set from the admin email, and moves the origins", () => {
    const example = kvOf(AUTH_EXAMPLE);
    const current = {
      ...example,
      HOME_ORG_ID: "org_acme_io",
      SIGNIN_ALLOWED_DOMAINS: "acme.io,acme.com",
      APP_ORIGIN: "https://admin.old.example",
    };
    const byKey = seededValues({
      manifest: management,
      answers: { ...ANSWERS, domain: "admin.new.example", adminEmail: "boss@acme.com" },
      current,
      exampleValues: example,
    });
    expect(byKey.HOME_ORG_ID).toBeUndefined();
    expect(byKey.SIGNIN_ALLOWED_DOMAINS).toBeUndefined();
    expect(byKey.APP_ORIGIN).toBe("https://admin.new.example");
    // Retirement must survive reruns. A typo is corrected with config set.
    expect(byKey.BOOTSTRAP_ADMIN_EMAIL).toBeUndefined();
  });

  test("a re-run moves Arctic's admin list keys' single-address siblings too", () => {
    const current = { ADMIN_EMAILS: "ops@acme.io", ARCTIC_ACME_EMAIL: "ops@acme.io", ALLOWED_EMAIL_DOMAINS: "acme.io" };
    const byKey = seededValues({
      manifest: recall,
      answers: { ...ANSWERS, domain: "meet.acme.io", adminEmail: "boss@acme.io" },
      current,
    });
    expect(byKey.ARCTIC_ACME_EMAIL).toBe("boss@acme.io");
    // The lists an operator widens stay theirs.
    expect(byKey.ADMIN_EMAILS).toBeUndefined();
    expect(byKey.ALLOWED_EMAIL_DOMAINS).toBeUndefined();
  });
});

// Finding 3 — the hoisted firewall

// FL-10 / FL-54: `--org-name "Larkmoor Test"` reached Culpeo but not Admin, whose home organization took the email's
// domain, so every product reading the name from Admin showed `larkmoor.test`.
describe("management ORG_NAME: the company name init is given reaches Admin", () => {
  test("the orgName answer is written to Admin's .env, which names the home organization on its first sign-in", () => {
    const byKey = seededValues({
      manifest: management,
      answers: { ...ANSWERS, domain: "admin.example.com", adminEmail: "owner@larkmoor.test", orgName: "Larkmoor Test" },
      current: kvOf(AUTH_EXAMPLE),
      fresh: true,
    });
    expect(byKey.ORG_NAME).toBe("Larkmoor Test");
  });

  test("Admin alone still has the step, worked out from the owner's email unless a name is given", () => {
    const step = stepsForSelection([management]).find((s) => s.id === "orgName");
    expect(step?.quiet).toBe(true);
    expect(step?.derive?.({ adminEmail: "owner@larkmoor.test" })).toBe("larkmoor.test");
  });
});

describe("buildFirewallStep — port union, one step for the whole box", () => {
  test("unions every manifest's ports and adds 80/443 when the ingress is on the box", () => {
    const step = buildFirewallStep([recall, fennec], true, false, null, {});
    expect(step.preview.join("\n")).toContain("80/tcp");
    expect(step.preview.join("\n")).toContain("443/tcp");
  });

  test("a box with no ufw gets it installed before the first rule, and one that has it is left alone", async () => {
    // It runs before any product's OS packages: on a box without ufw the
    // first command of every install was `ufw: command not found`.
    const bare = fakeCtx();
    const probe = bare.ctx.probe;
    bare.ctx.probe = async (argv, opts) => (argv[0] === "ufw" ? { code: 127, stdout: "", stderr: "ufw: not found" } : probe(argv, opts));
    await buildFirewallStep([fennec], true, false, 22, {}).execute(bare.ctx);
    const argvs = bare.mutations.map((m) => m.argv.join(" "));
    const install = argvs.findIndex((a) => a.startsWith("apt-get install") && a.endsWith(" ufw"));
    expect(install).toBeGreaterThan(-1);
    expect(install).toBeLessThan(argvs.findIndex((a) => a.startsWith("ufw ")));

    const ready = fakeCtx();
    await buildFirewallStep([fennec], true, false, 22, {}).execute(ready.ctx);
    expect(ready.mutations.some((m) => m.argv[0] === "apt-get")).toBe(false);
  });

  test("without a shared ingress only the manifests' own ports open", () => {
    const step = buildFirewallStep([fennec], false, false, null, {});
    expect(step.preview.join("\n")).not.toContain("80/tcp");
  });

  test("a crm+admin multi-plan issues exactly one ufw reset, before any product step", () => {
    const multi = buildMultiPlan([fennec, management].map((m) => planInput(m)), { ...ANSWERS, domain: "example.com" });
    // Per-product firewall steps are gone; the box-wide one exists once.
    const productIds = multi.products.flatMap((p) => p.plan.steps.map((s) => s.id));
    expect(productIds.filter((id) => id.endsWith(":firewall"))).toEqual([]);
    expect(multi.firewallStep.preview.join("\n")).toContain("80/tcp, 443/tcp");
  });
});

// Findings 4 + 5 — ingress merge, caddy restart, path routes

describe("ingressCaddyfile — path routes ahead of the default upstream", () => {
  test("fennec's manifest route lands as handle /mcp* → 3011 before the app's default", () => {
    const site = ingressSiteFor(fennec, "example.com");
    expect(site.routes).toEqual([{ pathPrefix: "/mcp", upstreamPort: 3011 }]);
    const caddyfile = ingressCaddyfile([site], "ops@example.com");
    const mcp = caddyfile.indexOf("handle /mcp* {");
    const app = caddyfile.indexOf("reverse_proxy 127.0.0.1:3010");
    expect(mcp).toBeGreaterThan(-1);
    expect(caddyfile).toContain("reverse_proxy 127.0.0.1:3011");
    expect(mcp).toBeLessThan(app);
  });

  test("a site without routes keeps the plain single-line block", () => {
    const caddyfile = ingressCaddyfile([{ host: "admin.example.com", upstreamPort: 3020 }], "ops@example.com");
    expect(caddyfile).toContain("admin.example.com {\n\timport foxden_not_answering\n\treverse_proxy 127.0.0.1:3020\n}");
    expect(caddyfile).not.toMatch(/^\thandle /m);
  });
});

describe("ingress steps — union with installed products, restart on change", () => {
  const answers = { ...ANSWERS, domain: "example.com", adminEmail: "ops@example.com" };

  test("adding pampas to a box running crm+admin keeps all three sites", async () => {
    const multi = buildMultiPlan(
      [planInput(pampas)],
      answers,
      { installedShared: [fennec, management], ingressInstalled: true },
    );
    const { ctx, files } = fakeCtx({ "/opt/foxden/ingress/Caddyfile": "stale" });
    await multi.ingressSteps![0]!.execute(ctx);
    const caddyfile = files["/opt/foxden/ingress/Caddyfile"]!;
    for (const host of ["forms.example.com", "crm.example.com", "admin.example.com"]) {
      expect(caddyfile).toContain(`${host} {`);
    }
    expect(ctx.shared.ingressChanged).toBe(true);
  });

  test("ingress:up restarts a running caddy when the Caddyfile changed", async () => {
    const steps = buildIngressSteps([fennec], answers);
    const { ctx, mutations } = fakeCtx();
    ctx.shared.ingressChanged = true;
    ctx.probe = async (argv) =>
      argv.includes("ps") ? { code: 0, stdout: "cid123\n", stderr: "" } : ok();
    const outcome = await steps[1]!.execute(ctx);
    expect(mutations.some((m) => m.argv.includes("restart") && m.argv.includes("caddy"))).toBe(true);
    expect(outcome.note).toContain("caddy restarted");
  });

  test("ingress:up does NOT restart when nothing changed, or when caddy was not running", async () => {
    const steps = buildIngressSteps([fennec], answers);

    const unchanged = fakeCtx();
    unchanged.ctx.shared.ingressChanged = false;
    unchanged.ctx.probe = async () => ({ code: 0, stdout: "cid123\n", stderr: "" });
    await steps[1]!.execute(unchanged.ctx);
    expect(unchanged.mutations.some((m) => m.argv.includes("restart"))).toBe(false);

    const fresh = fakeCtx();
    fresh.ctx.shared.ingressChanged = true;
    await steps[1]!.execute(fresh.ctx); // probe returns no container id
    expect(fresh.mutations.some((m) => m.argv.includes("restart"))).toBe(false);
  });
});

// Finding 6 — per-product cron markers

describe("backup cron markers are install-dir-qualified", () => {
  test("two products' backup crons both install on one box", async () => {
    const multi = buildMultiPlan([fennec, management].map((m) => planInput(m)), { ...ANSWERS, domain: "example.com" });
    const { ctx } = fakeCtx();
    const outcomes = [];
    for (const product of multi.products) {
      const backup = product.plan.steps.find((s) => s.id.endsWith(":backup-install"))!;
      outcomes.push(await backup.execute(ctx));
    }
    expect(outcomes.every((o) => o.changed)).toBe(true);
    // The final crontab carries BOTH absolute script paths.
    const crontab = (await ctx.probe(["crontab", "-l"])).stdout;
    expect(crontab).toContain(`${fennec.installDir}/deploy/backup.sh`);
    expect(crontab).toContain(`${management.installDir}/deploy/backup.sh`);
  });
});

// Finding 7 — per-product backup passphrases for the suite path

describe("suite installs get per-product encrypted backups", () => {
  const multi = buildMultiPlan([fennec, management].map((m) => planInput(m)), { ...ANSWERS, domain: "example.com" });

  test("each product's backup step generates /etc/foxden/<id>-backup.pass at 0600", async () => {
    const { ctx, writes } = fakeCtx();
    for (const product of multi.products) {
      const backup = product.plan.steps.find((s) => s.id.endsWith(":backup-install"))!;
      await backup.execute(ctx);
    }
    for (const id of ["fennec", "management"]) {
      const write = writes.find((w) => w.path === defaultPassphraseFile(id));
      expect(write, id).toBeDefined();
      expect(write!.mode).toBe(0o600);
      expect(write!.content.trim()).toMatch(/^[0-9a-f]{64}$/);
    }
  });

  test("BACKUP_PASSPHRASE_FILE is seeded into each product's .env (the scripts' own key)", async () => {
    const { ctx, files } = fakeCtx({
      [`${fennec.installDir}/.env.example`]: CRM_EXAMPLE,
      [`${management.installDir}/.env.example`]: AUTH_EXAMPLE,
    });
    for (const product of multi.products) {
      const envSeed = product.plan.steps.find((s) => s.id.endsWith(":env-seed"))!;
      await envSeed.execute(ctx);
    }
    for (const [id, dir] of [
      ["fennec", fennec.installDir],
      ["management", management.installDir],
    ] as const) {
      const env = files[`${dir}/.env`]!;
      const line = env.split("\n").find((l) => l.startsWith("BACKUP_PASSPHRASE_FILE="));
      expect(line, id).toBe(`BACKUP_PASSPHRASE_FILE=${defaultPassphraseFile(id)}`);
    }
  });

  test("recall's wizard-answered path is untouched by the defaulting", () => {
    const solo = buildMultiPlan(
      [planInput(recall)],
      {
        ...ANSWERS,
        domain: "meet.example.com",
        basicAuthUser: "arctic",
        basicAuthPass: "pw",
        backupPassphraseFile: "/etc/foxden/arctic-backup.pass",
      },
    );
    const backup = solo.products[0]!.plan.steps.find((s) => s.id.endsWith(":backup-install"))!;
    expect(backup.preview.join("\n")).toContain("/etc/foxden/arctic-backup.pass");
    expect(backup.preview.join("\n")).not.toContain("recall-backup.pass");
  });

  // H15 F4: the wizard's answer is Arctic's (the question is asked only when Arctic is selected), and a combined install
  // used to give it to every product, so the hand-over listed Arctic's file as the only key to each one's backups.
  test("the passphrase answer is Arctic's alone: beside it, every other product gets its own file", async () => {
    const answers = { ...ANSWERS, domain: "example.com", backupPassphraseFile: "/etc/foxden/arctic-backup.pass" };
    const combined = buildMultiPlan([fennec, management].map((m) => planInput(m)), answers);
    expect(combined.products.map((p) => [p.id, p.backupPassphraseFile])).toEqual([
      ["fennec", defaultPassphraseFile("fennec")],
      ["management", defaultPassphraseFile("management")],
    ]);
    const { ctx, writes, files } = fakeCtx({
      [`${fennec.installDir}/.env.example`]: CRM_EXAMPLE,
      [`${management.installDir}/.env.example`]: AUTH_EXAMPLE,
    });
    for (const product of combined.products) {
      for (const id of [":backup-install", ":env-seed"]) await product.plan.steps.find((s) => s.id.endsWith(id))!.execute(ctx);
    }
    expect(writes.map((w) => w.path).filter((p) => p.endsWith(".pass")).sort()).toEqual([defaultPassphraseFile("fennec"), defaultPassphraseFile("management")].sort());
    expect(files[`${fennec.installDir}/.env`]).toContain(`BACKUP_PASSPHRASE_FILE=${defaultPassphraseFile("fennec")}`);
    expect(files[`${management.installDir}/.env`]).not.toContain("arctic-backup.pass");
  });

  test("a re-run keeps the file a product's .env names (an install from before F4, or an operator's): a key that moved would strand its backups", () => {
    const answers = { ...ANSWERS, domain: "example.com", backupPassphraseFile: "/etc/foxden/arctic-backup.pass" };
    const before = planInput(fennec, { envExists: true, envValues: { BACKUP_PASSPHRASE_FILE: "/etc/foxden/arctic-backup.pass" } });
    const rerun = buildMultiPlan([before, planInput(management)], answers);
    expect(rerun.products.map((p) => p.backupPassphraseFile)).toEqual(["/etc/foxden/arctic-backup.pass", defaultPassphraseFile("management")]);
  });
});

// Audit 20.F1 — docker apt repo hard-coded to Ubuntu; doctor certifies Debian.

describe("the docker apt repo is chosen from /etc/os-release, not assumed", () => {
  const debian = 'ID=debian\nVERSION_ID="12"\nVERSION_CODENAME=bookworm\n';
  const ubuntu = 'ID=ubuntu\nID_LIKE=debian\nVERSION_CODENAME=noble\nUBUNTU_CODENAME=noble\n';

  test("Debian gets linux/debian — the ubuntu path 404s on bookworm, mid-install", () => {
    expect(dockerAptFlavour(debian)).toBe("debian");
    expect(osReleaseCodename(debian)).toBe("bookworm");
  });

  test("Ubuntu is unchanged: linux/ubuntu, noble", () => {
    expect(dockerAptFlavour(ubuntu)).toBe("ubuntu");
    expect(osReleaseCodename(ubuntu)).toBe("noble");
  });

  test("a derivative is placed by ID_LIKE rather than falling to the default", () => {
    expect(dockerAptFlavour("ID=raspbian\nID_LIKE=debian\n")).toBe("debian");
    expect(dockerAptFlavour("ID=pop\nID_LIKE=ubuntu debian\n")).toBe("ubuntu");
  });

  test("an unreadable /etc/os-release keeps install.sh's own assumption, and names no codename", () => {
    expect(dockerAptFlavour(null)).toBe("ubuntu");
    expect(osReleaseCodename(null)).toBeNull();
    // Quoted/blank/missing codename must read absent: an empty pin 404s silently.
    expect(osReleaseCodename('ID=debian\nVERSION_CODENAME=""\n')).toBeNull();
  });
});

// Audit 20.F2 — three mutating steps discarded their own exit code

describe("a mutating command that fails ends the run instead of being ticked", () => {
  function failingCtx(code: number, stderr: string): ExecContext {
    const { ctx } = fakeCtx();
    ctx.mutate = async () => ({ code, stdout: "", stderr });
    return ctx;
  }

  test("mustMutate throws on a non-zero exit — `apt-get install` used to return {changed:true} anyway", async () => {
    const ctx = failingCtx(100, "E: Unable to locate package rclone");
    await expect(mustMutate(ctx, ["apt-get", "install", "-y", "rclone"])).rejects.toThrow(
      /apt-get install -y rclone` failed \(exit 100\)/,
    );
  });

  test("and the message is framed and attributed, with a resume remedy — not a raw dump", async () => {
    const ctx = failingCtx(1, "ERROR: problem running ufw-init");
    const message = await mustMutate(ctx, ["ufw", "--force", "enable"]).then(
      () => "no throw",
      (err: Error) => err.message,
    );
    expect(message).toContain("    ERROR: problem running ufw-init");
    expect(message).toContain("→ fix what it names on the box, then run `foxden init --resume`");
  });

  test("a zero exit is passed straight back, so a step can still read its stdout", async () => {
    const { ctx } = fakeCtx();
    ctx.mutate = async () => ({ code: 0, stdout: "-----BEGIN PGP PUBLIC KEY BLOCK-----\n", stderr: "" });
    expect((await mustMutate(ctx, ["curl", "-fsSL", "https://example.invalid/gpg"])).stdout).toContain("BEGIN PGP");
  });

  test("commandFailure indents the tool's own words instead of running them into foxden's", () => {
    const framed = commandFailure(
      "docker could not start this stack",
      { code: 1, stdout: "", stderr: "network foo declared as external" },
      "foxden doctor   what is stopping the containers",
      "docker said",
    );
    expect(framed.split("\n")[0]).toBe("foxden init: docker could not start this stack (exit 1).");
    expect(framed).toContain("  docker said:\n    network foo declared as external");
    expect(framed).toContain("  → foxden doctor");
  });
});

// Audit 20.F5 (UNVERIFIED, needs sshd off 22) — `ufw enable` behind a non-22
// sshd locked the operator out of their own install.

describe("the firewall step will not close the door it came in through", () => {
  test("SSH_CONNECTION's fourth field is the port sshd answered on", () => {
    expect(sshPortFromEnv({ SSH_CONNECTION: "198.51.100.9 51234 203.0.113.7 2222" })).toBe(2222);
    // The older three-field variant names the server port last.
    expect(sshPortFromEnv({ SSH_CLIENT: "198.51.100.9 51234 2222" })).toBe(2222);
    expect(sshPortFromEnv({ SSH_CONNECTION: "garbage" })).toBeNull();
    expect(sshPortFromEnv({})).toBeNull();
  });

  test("`sshd -T` yields every port it listens on, not just the first", () => {
    expect(parseSshdPorts("port 22\nport 2222\naddressfamily any\n")).toEqual([22, 2222]);
    expect(parseSshdPorts("permitrootlogin yes\n")).toEqual([]);
  });

  test("a console session with no sshd opens nothing extra — install.sh's behaviour, unchanged", async () => {
    const { ctx } = fakeCtx();
    ctx.probe = async () => ({ code: 1, stdout: "", stderr: "sshd: not found" });
    expect(await resolveSshPorts(ctx, null, {})).toEqual([]);
    expect(isSshSession({})).toBe(false);
  });

  test("an SSH session on 2222 keeps 2222, whether the environment or sshd says so", async () => {
    const { ctx } = fakeCtx();
    ctx.probe = async () => ({ code: 1, stdout: "", stderr: "" });
    expect(await resolveSshPorts(ctx, null, { SSH_CONNECTION: "198.51.100.9 51234 203.0.113.7 2222" })).toEqual([2222]);

    const dumped = fakeCtx();
    dumped.ctx.probe = async () => ({ code: 0, stdout: "port 2222\n", stderr: "" });
    expect(await resolveSshPorts(dumped.ctx, null, { SSH_TTY: "/dev/pts/0" })).toEqual([2222]);
  });

  test("over SSH with nothing able to name the port, the step refuses — a lockout needs a console to undo", async () => {
    const { ctx } = fakeCtx();
    ctx.probe = async () => ({ code: 1, stdout: "", stderr: "sshd: not found" });
    await expect(resolveSshPorts(ctx, null, { SSH_TTY: "/dev/pts/0" })).rejects.toThrow(
      /refusing to enable the firewall/,
    );
  });

  test("a port the operator already told foxden (`--host box:2222`) is trusted over any probe", async () => {
    const { ctx } = fakeCtx();
    ctx.probe = async () => {
      throw new Error("no probe should be needed");
    };
    expect(await resolveSshPorts(ctx, 2222, {})).toEqual([2222]);
  });

  test("the multi-product firewall step allows the session's port before enabling ufw", async () => {
    const step = buildFirewallStep([recall], true, false, null, {
      SSH_CONNECTION: "198.51.100.9 51234 203.0.113.7 2222",
    });
    const { ctx, mutations } = fakeCtx();
    await step.execute(ctx);
    const argvs = mutations.map((m) => m.argv.join(" "));
    expect(argvs).toContain("ufw allow 2222/tcp");
    expect(argvs.indexOf("ufw allow 2222/tcp")).toBeLessThan(argvs.indexOf("ufw --force enable"));
  });
});
