/**
 * Every argv the control service can cause, handed to the command that has to read it.
 *
 * The other control tests answer each `foxden` command with a document the test chose, so a plan whose argv the real
 * command refuses still passes them: `config-set` shipped that way, refused on every real server
 * because `--agent` appends three switches and `config set` read one of them as the value. Here nothing stands in
 * for the binary: each planned step goes through `runPlan` (which builds the argv, `control/jobs.ts`), then `main`
 * (which expands `--agent`), then the command's own `run`, against a box of files. What the command then does to
 * that box is not the subject; that it read its argv as the plan meant is.
 */
import { describe, expect, test } from "bun:test";
import { OPS, READS, type OpName, type ReadName } from "../../src/control/contract.ts";
import { CHILD_ENV, readBox } from "../../src/control/handler.ts";
import { runPlan } from "../../src/control/jobs.ts";
import { planOp, planRead, type Plan, type Planned, type Step } from "../../src/control/ops.ts";
import { LINKS } from "../../src/links.ts";
import { loadManifest } from "../../src/manifest/load.ts";
import { main, type CommandModule } from "../../src/main.ts";
import type { CommandRunner, RunOptions, RunResult } from "../../src/ports/runner.ts";
import { captureConsole } from "../support/capture.ts";
import { BIN, controlBox } from "../support/control-box.ts";
import type { FakeFs } from "../support/fake-runner.ts";
import { isolatedConfigHome } from "../support/isolated-env.ts";

/** The commands a plan may name, loaded as `main` loads them. A plan that names another fails here, by name. */
const MODULES: Record<string, () => Promise<unknown>> = {
  status: () => import("../../src/commands/status.ts"),
  doctor: () => import("../../src/commands/doctor.ts"),
  suite: () => import("../../src/commands/suite.ts"),
  link: () => import("../../src/commands/link.ts"),
  services: () => import("../../src/commands/services.ts"),
  config: () => import("../../src/commands/config.ts"),
  domain: () => import("../../src/commands/domain.ts"),
  backup: () => import("../../src/commands/backup.ts"),
  update: () => import("../../src/commands/update.ts"),
  restart: () => import("../../src/commands/restart.ts"),
  email: () => import("../../src/commands/email.ts"),
  init: () => import("../../src/commands/init/index.ts"),
};

/** What a usage failure says, whichever parser said it. */
const USAGE_FAILURE = /unknown option|unknown verb|unexpected extra argument|needs a value|takes no value|give one or the other|is not a SCREAMING_SNAKE_CASE key|usage:/i;
/** An exit 2 that is not about argv: `update` asks the registry for the newest build, and this machine has none. */
const NOT_ABOUT_ARGV = /did not answer without a login/;

interface Seen {
  /** The words after the binary, as the control service handed them over. */
  words: string[];
  code: number;
  doc: Record<string, unknown> | null;
  stdinGiven: boolean;
  stdinReads: number;
}

/**
 * A runner that is this binary for real: `[BIN, …words]` is `main` with those words. The command it reaches runs on
 * `fs`, on a machine where no other program works (every other argv exits 1) and with no network, so it gets as far
 * as its own judgement of argv and stdin and then fails or finishes on files alone.
 */
function realFoxden(fs: FakeFs) {
  const seen: Seen[] = [];
  const env = { ...isolatedConfigHome("control-argv"), ...CHILD_ENV };
  const nothingWorks: CommandRunner = { run: async () => ({ code: 1, stdout: "", stderr: "not on this machine" }) };
  const runner: CommandRunner = {
    async run(argv: string[], opts: RunOptions = {}): Promise<RunResult> {
      if (argv[0] !== BIN) throw new Error(`control-argv: unexpected command ${JSON.stringify(argv)}`);
      const entry: Seen = { words: argv.slice(1), code: -1, doc: null, stdinGiven: opts.stdin !== undefined, stdinReads: 0 };
      seen.push(entry);
      const io = captureConsole({ eol: true });
      try {
        entry.code = await main(["bun", "foxden", ...argv.slice(1)], {
          env,
          load: async (name) => {
            const load = MODULES[name];
            if (load === undefined) throw new Error(`control-argv: a plan names \`foxden ${name}\`, which this test does not load; add it to MODULES`);
            const mod = (await load()) as { run: (args: string[], deps: Record<string, unknown>) => Promise<number> };
            return {
              run: (args, deps) =>
                mod.run(args, {
                  ...deps,
                  fs,
                  localFs: fs,
                  runner: nothingWorks,
                  platform: "linux",
                  interactive: false,
                  sleep: async () => undefined,
                  fetchImpl: (async () => {
                    throw new Error("no network in this test");
                  }) as unknown as typeof fetch,
                  spawnInherit: async () => 1,
                  readStdin: async () => {
                    entry.stdinReads += 1;
                    return opts.stdin ?? "";
                  },
                }),
            } satisfies CommandModule;
          },
        });
      } finally {
        io.restore();
      }
      const out = io.out.join("");
      const line = out.trim().split("\n").filter((l) => l.startsWith("{")).pop();
      entry.doc = line === undefined ? null : (JSON.parse(line) as Record<string, unknown>);
      return { code: entry.code, stdout: out, stderr: io.err.join("") };
    },
  };
  return { runner, seen };
}

/** The control tests' box, laid out as an install leaves it: each product's compose files and backup script beside
 * its `.env`, and a mail key in each (`email set --from` alone keeps the key every product holds). */
function installedBox(): FakeFs {
  const mail = "RESEND_API_KEY=re_HELD0123456789abcdef\n";
  const fs = controlBox({ fennec: mail, admin: mail, corsac: mail });
  for (const id of ["fennec", "management", "corsac"]) {
    const manifest = loadManifest(id);
    for (const file of manifest.stack.composeFiles) fs.seed(`${manifest.installDir}/${file}`, "services: {}\n");
    if (manifest.backup !== undefined) fs.seed(`${manifest.installDir}/${manifest.backup.script}`, "#!/bin/sh\n", 0o755);
  }
  return fs;
}

/** The box above with Pampas on it too, for the operations only a product that reads a captcha takes. */
function pampasBox(): FakeFs {
  const fs = installedBox();
  const manifest = loadManifest("pampas");
  fs.seed(`${manifest.installDir}/.env`, "BASE_URL=https://forms.example.com\n", 0o600);
  for (const file of manifest.stack.composeFiles) fs.seed(`${manifest.installDir}/${file}`, "services: {}\n");
  if (manifest.backup !== undefined) fs.seed(`${manifest.installDir}/${manifest.backup.script}`, "#!/bin/sh\n", 0o755);
  return fs;
}

const KEYS = { accessKeyId: "AKIASENTINEL0000KEYID", secretAccessKey: "SENTINELsecret/Key+0123456789abcdef" };

/** A request for every read and every operation, and one for each shape of argv an operation can plan. */
const READ_SAMPLES: ReadonlyArray<[ReadName, string | undefined]> = [
  ["status", undefined],
  ["status", "fennec"],
  ["doctor", undefined],
  ["doctor", "corsac"],
  ["suite", undefined],
  ["backups", undefined],
  ["backups", "fennec"],
  ["links", undefined],
  ["services", undefined],
  ["services", "corsac"],
  ["config", "fennec"],
  ["updates", undefined],
  ["updates", "fennec"],
  ["installable", undefined],
  ["redirects", undefined],
  ["redirects", "fennec"],
];

const OP_SAMPLES: ReadonlyArray<[OpName, Record<string, unknown>]> = [
  ["suite-set", { values: { ORG_NAME: "Acme Ltd" } }],
  ["suite-set", { values: { ORG_NAME: "Acme Ltd" }, force: true }],
  ["email-set", { apiKey: "re_SENTINEL0123456789abcdef", from: "Acme <hello@example.com>" }],
  ["email-set", { apiKey: "re_SENTINEL0123456789abcdef" }],
  ["email-set", { from: "hello@example.com" }],
  ["domain-set", { domain: "example.org" }],
  ["link-set", {}],
  ["link-set", { only: [LINKS[0]!.id], force: true }],
  ["config-set", { product: "fennec", key: "SEED_ORG_NAME", value: "Acme Ltd" }],
  ["config-unset", { product: "fennec", key: "SEED_ORG_NAME" }],
  ["restart", { product: "fennec" }],
  ["update", { product: "fennec" }],
  ["update", { product: "all" }],
  ["update-auto", { product: "corsac", on: true }],
  ["update-auto", { product: "all", on: false }],
  ["backup-run", { product: "fennec" }],
  ["backup-run", { product: "all" }],
  ["people-to-admin", { product: "fennec" }],
  ["backup-offsite-set", { provider: "s3", bucket: "acme-backups", prefix: "prod", endpoint: "https://acct.r2.cloudflarestorage.com", region: "auto", ...KEYS }],
  ["backup-offsite-set", { provider: "b2", bucket: "acme-b2-copies", ...KEYS, force: true, dryRun: true }],
  ["backup-offsite-clear", {}],
  ["product-add", { product: "pampas" }],
  ["captcha-set", { product: "pampas", provider: "turnstile", siteKey: "0x4AAAASITEKEY", secret: "0x4AAASENTINELSECRET" }],
  ["captcha-clear", { product: "pampas" }],
];

/** The box a sample is planned and run on: Pampas is on it for the captcha operations, and off it for `product-add`. */
const boxFor = (name: string): FakeFs => (name.startsWith("captcha-") ? pampasBox() : installedBox());

interface Sample {
  name: string;
  mode: "read" | "op";
  planned: Planned | null;
}

async function samples(): Promise<Sample[]> {
  // As `readBox` reads it, with what `product-add` plans every one of its steps on: the address the box was
  // installed with, and an off-site destination.
  const box = { ...(await readBox(installedBox())), adminEmail: "ops@example.com", offsite: true };
  return [
    ...READ_SAMPLES.map(([name, product]) => ({ name, mode: "read" as const, planned: planRead(name, product, box) })),
    ...(await Promise.all(OP_SAMPLES.map(async ([name, params]) => ({
      name,
      mode: "op" as const,
      planned: planOp(name, params, name.startsWith("captcha-") ? { ...(await readBox(boxFor(name))), adminEmail: "ops@example.com", offsite: true } : box),
    })))),
  ];
}

function planOf(sample: Sample): Plan {
  if (sample.planned === null) throw new Error(`${sample.name}: not a name on the list`);
  if (!sample.planned.ok) throw new Error(`${sample.name}: the sample request was refused: ${sample.planned.error}`);
  return sample.planned.plan;
}

interface Ran {
  sample: Sample;
  step: Step;
  seen: Seen;
}

/** Every step of every sample through the real binary, each plan on a fresh box. A later step runs even when an
 * earlier one failed (nothing on this machine works), because each step's argv is the subject. */
async function ranAll(): Promise<Ran[]> {
  const out: Ran[] = [];
  for (const sample of await samples()) {
    const plan = planOf(sample);
    const fox = realFoxden(boxFor(sample.name));
    await runPlan({ ...plan, stopOnFailure: false }, sample.mode, { runner: fox.runner, bin: BIN, childEnv: CHILD_ENV });
    expect(fox.seen).toHaveLength(plan.steps.length);
    plan.steps.forEach((step, i) => out.push({ sample, step, seen: fox.seen[i]! }));
  }
  return out;
}

const said = (r: Ran): string => `${r.sample.name}: foxden ${r.seen.words.join(" ")}`;

describe("the argv the control service builds, read by the command it names", () => {
  test("there is a sample request for every read and every operation of the contract", async () => {
    const all = await samples();
    const named = (mode: "read" | "op") => [...new Set(all.filter((s) => s.mode === mode).map((s) => s.name))].sort();
    expect(named("read")).toEqual([...READS].sort());
    expect(named("op")).toEqual([...OPS].sort());
    for (const sample of all) expect(planOf(sample).steps.length).toBeGreaterThan(0);
  });

  test("every planned step is accepted by its command's own parser: a document, and no usage failure", async () => {
    const all = await ranAll();
    expect(all.length).toBeGreaterThan(READ_SAMPLES.length + OP_SAMPLES.length);
    for (const r of all) {
      const op = r.sample.mode === "op";
      // `--agent` first, then `--yes` for a change and never for a read: what `control/jobs.ts` promises.
      expect(r.seen.words, said(r)).toEqual(["--agent", ...(op ? ["--yes"] : []), ...r.step.argv]);
      expect(r.seen.doc, `${said(r)} printed no document`).not.toBeNull();
      const error = typeof r.seen.doc!.error === "string" ? r.seen.doc!.error : "";
      expect(error, said(r)).not.toMatch(USAGE_FAILURE);
      // Exit 2 is "the command was wrong". The one other thing it says on this machine is the registry's refusal.
      if (r.seen.code === 2) expect(error, said(r)).toMatch(NOT_ABOUT_ARGV);
    }
  });

  test("a value a request carried is read from stdin by the command, once; a step that carries none reads none", async () => {
    const all = await ranAll();
    for (const r of all) {
      expect(r.seen.stdinGiven, said(r)).toBe(r.step.stdin !== undefined);
      expect(r.seen.stdinReads, said(r)).toBe(r.step.stdin === undefined ? 0 : 1);
    }
    // config-set, people-to-admin's two keys, suite-set, the mail key, the off-site key pair, init's answers.
    expect(all.filter((r) => r.step.stdin !== undefined).length).toBeGreaterThan(8);
  });

  test("config-set writes the value stdin held, under the key the request named", async () => {
    const fs = installedBox();
    const planned = planOp("config-set", { product: "fennec", key: "SEED_ORG_NAME", value: "Acme Ltd" }, await readBox(fs));
    const fox = realFoxden(fs);
    const outcome = await runPlan(planOf({ name: "config-set", mode: "op", planned }), "op", { runner: fox.runner, bin: BIN, childEnv: CHILD_ENV });
    expect(outcome).toMatchObject({ ok: true, result: { ok: true, key: "SEED_ORG_NAME", changed: true } });
    expect(await fs.readFile("/opt/codefox-crm/.env")).toContain("SEED_ORG_NAME=Acme Ltd\n");
  });

  test("captcha-set writes the three keys together, and captcha-clear empties all three", async () => {
    const fs = pampasBox();
    const run = async (name: OpName, params: Record<string, unknown>) => {
      const fox = realFoxden(fs);
      const plan = planOf({ name, mode: "op", planned: planOp(name, params, await readBox(fs)) });
      // The save alone: the restart has no stack to restart on this machine.
      return runPlan({ ...plan, steps: plan.steps.slice(0, 1) }, "op", { runner: fox.runner, bin: BIN, childEnv: CHILD_ENV });
    };
    expect(await run("captcha-set", { product: "pampas", provider: "hcaptcha", siteKey: "site-1", secret: "secret-1" })).toMatchObject({ ok: true });
    const env = await fs.readFile("/opt/pampas/.env");
    expect(env).toContain("CAPTCHA_PROVIDER=hcaptcha\n");
    expect(env).toContain("CAPTCHA_SITE_KEY=site-1\n");
    expect(env).toContain("CAPTCHA_SECRET=secret-1\n");
    expect(await run("captcha-clear", { product: "pampas" })).toMatchObject({ ok: true });
    expect(await fs.readFile("/opt/pampas/.env")).not.toMatch(/^CAPTCHA_[A-Z_]+=\S/m);
  });
});
