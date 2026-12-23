/** Exercise the installer's staged files with real Docker Compose.
 * bun scripts/coinstall-compose-smoke.ts [docker-binary]
 * No images pulled or services started. This proves configuration, not
 * fresh-server, sign-in or meeting acceptance. */
import assert from "node:assert/strict";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { buildMultiPlan, ingressComposeYaml, type ExecContext, type ProductPlanInput } from "../src/commands/init/plan.ts";
import { INSTALLABLE_IDS, UNTIL_LAUNCH, loadManifest } from "../src/manifest/load.ts";
import { appRow, appsCompose, BOX_UPDATER_COMPOSE, parseRow } from "../src/stack/box-updater.ts";
import { readEnvValues } from "../src/env/parse.ts";
import { RealFs } from "../src/ports/fs.ts";
import { composeBaseArgv, presentComposeFiles, readComposeEnv } from "../src/stack/compose.ts";

const docker = Bun.argv[2] ?? "docker";
const root = await mkdtemp(join(tmpdir(), "foxden-compose-"));
const fs = new RealFs();
const answers = { orgName: "Example", domain: "suite.example.test", adminEmail: "owner@example.test", basicAuthUser: "arctic", basicAuthPass: "smoke-test-only" };
const hash = await Bun.password.hash(answers.basicAuthPass, { algorithm: "bcrypt", cost: 4 });
const baseFacts = { dockerPresent: true, daemonJsonExists: true, journaldCapPresent: true, cronMarkersPresent: [], envExists: false, envValues: {}, tier: "baseline", passphraseFileExists: false };
interface Service {
  environment?: Record<string, string>;
  ports?: Array<{ host_ip?: string; published?: string; target?: number }>;
  network_mode?: string;
  networks?: Record<string, { aliases?: string[] }>;
}
interface Model { name: string; services: Record<string, Service>; volumes?: Record<string, { name: string }> }

async function compose(at: string, files: string[], env: Record<string, string>): Promise<Model> {
  const argv = composeBaseArgv(at, files);
  argv[0] = docker;
  // Never inherit a developer's TAG, COMPOSE_FILE, profiles or app secrets.
  const proc = Bun.spawn([...argv, "config", "--format", "json"], {
    env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", ...env }, stdout: "pipe", stderr: "pipe",
  });
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  // Diagnostics can contain interpolated values. Never print them.
  assert.equal(code, 0, `Compose rejected staged configuration in ${at}; diagnostics withheld (${err.length} bytes)`);
  return JSON.parse(out) as Model;
}

function context(): ExecContext {
  const safe = (p: string) => {
    assert.ok(resolve(p).startsWith(root + sep), "staging must stay in the temporary test directory");
    return p;
  };
  return {
    read: async (p) => await fs.exists(safe(p)) ? fs.readFile(p) : null,
    exists: async (p) => fs.exists(safe(p)),
    write: async (p, text, mode) => fs.writeFileAtomic(safe(p), text, mode),
    mkdir: async (p) => fs.mkdir(safe(p)),
    mutate: async (argv) => {
      // stage-files removes four obsolete files, only in our new directory.
      assert.deepEqual(argv.slice(0, 2), ["rm", "-f"]);
      for (const p of argv.slice(2)) await fs.unlink(safe(p));
      return { code: 0, stdout: "", stderr: "" };
    },
    probe: async () => { throw new Error("unexpected host probe"); },
    fetchImpl: (async () => { throw new Error("unexpected network request"); }) as unknown as typeof fetch,
    sleep: async () => { throw new Error("unexpected wait"); },
    shared: { basicAuthHash: hash },
  };
}

async function scenario(label: string, ids: string[], vcpu: number, ramGb: number, bots: number): Promise<void> {
  const inputs: ProductPlanInput[] = ids.map((id) => {
    const manifest = loadManifest(id);
    return { manifest, facts: { ...baseFacts }, options: { installDir: join(root, label, manifest.stack.name), force: false, env: {}, boxKeyPath: join(root, label, "box.key") } };
  });
  const box = { vcpu, ramGb, freeDiskGb: 500 };
  const ctx = context();
  const plan = buildMultiPlan(inputs, answers, { box });
  const models = new Map<string, Model>();
  const volumeNames = new Set<string>();
  const published = new Set<string>();
  for (const product of plan.products) {
    for (const name of ["stage-files", "env-seed"]) await product.plan.steps.find((s) => s.id === `${product.id}:${name}`)!.execute(ctx);
    assert.equal((await stat(join(product.installDir, ".env"))).mode & 0o777, 0o600);
    const files = await presentComposeFiles(fs, product.installDir, loadManifest(product.id));
    const model = await compose(product.installDir, files.present, await readComposeEnv(fs, product.installDir));
    models.set(product.id, model);
    assert.ok(!model.services.caddy, "products must not claim the shared proxy ports");
    assert.ok(!model.services.updater, "only the shared box updater should run");
    assert.ok(product.plan.steps.some((s) => s.id === `${product.id}:box-updater`), "install must start the box updater");
    const manifest = loadManifest(product.id);
    const env = readEnvValues(await fs.readFile(join(product.installDir, ".env")));
    assert.ok(env.get(manifest.updater!.secretEnv), "updater needs its own secret");
    for (const service of Object.values(model.services)) {
      for (const port of service.ports ?? []) {
        assert.equal(port.host_ip, "127.0.0.1", "product ports must stay on loopback");
        assert.ok(!published.has(String(port.published)), "products must not collide on host ports");
        published.add(String(port.published));
      }
    }
    for (const volume of Object.values(model.volumes ?? {})) {
      assert.ok(!volumeNames.has(volume.name), "product data volumes must stay separate");
      volumeNames.add(volume.name);
    }
  }
  const rows = plan.products.map((p) => parseRow(appRow(loadManifest(p.id), p.installDir))!);
  const updaterDir = join(root, label, "foxden-updater");
  await fs.mkdir(updaterDir);
  await fs.writeFile(join(updaterDir, "compose.yml"), BOX_UPDATER_COMPOSE);
  await fs.writeFile(join(updaterDir, "apps.compose.yml"), appsCompose(rows));
  const boxModel = await compose(updaterDir, ["compose.yml", "apps.compose.yml"], { UPDATER_BOX_IMAGE: "updater:smoke" });
  assert.deepEqual(Object.keys(boxModel.services), ["updater"]);
  for (const row of rows) {
    assert.ok(boxModel.services.updater!.networks?.[`app-${row.project}`]?.aliases?.includes("updater"));
    if (row.drain) for (const kind of ["acks", "signal"]) {
      const mount = boxModel.volumes?.[`drain-${row.appId}-${kind}`];
      assert.ok(mount && volumeNames.has(mount.name), "updater drain volume must match the installed stack");
    }
  }
  const arctic = models.get("recall")!;
  assert.equal(Object.keys(arctic.services).filter((n) => /^bot-service(?:-\d+)?$/.test(n)).length, bots);
  const app = arctic.services.app!.environment!;
  const admin = models.get("management")!.services.app!.environment!;
  assert.equal(app.APP_URL, `https://meet.${answers.domain}`);
  assert.equal(admin.RECALL_ORIGIN, app.APP_URL);
  assert.equal(app.CODEFOX_AUTH_ISSUER, `https://admin.${answers.domain}`);
  assert.equal(app.CODEFOX_AUTH_FEED_SECRET, admin.FEED_SECRET_RECALL);
  assert.equal(app.MEMBERSHIP_ADMIN_URL, `${app.CODEFOX_AUTH_ISSUER}/people`);
  assert.equal(app.ARCTIC_SIGN_IN_MANAGED_BY, "Foxden server configuration");
  assert.notEqual(app.AUTH_SECRET, admin.APP_SECRET);
  assert.equal(app.ARCTIC_UPDATER_URL, "http://updater:9010/cgi-bin");
  for (const id of UNTIL_LAUNCH.filter((id) => models.has(id))) {
    const services = models.get(id)!.services;
    const runtime = services.app!.environment!;
    assert.equal(runtime.CODEFOX_AUTH_ISSUER, app.CODEFOX_AUTH_ISSUER);
    assert.ok(runtime.CODEFOX_AUTH_FEED_SECRET);
    assert.equal(runtime.CODEFOX_AUTH_FEED_SECRET, admin[`FEED_SECRET_${id.toUpperCase()}`]);
    assert.equal(runtime.BASE_URL, admin[`${id.toUpperCase()}_ORIGIN`]);
    const library = models.get("library")!.services.app!.environment!;
    assert.equal(runtime.LIBRARY_ORIGIN, library.BASE_URL);
    assert.ok(runtime.LIBRARY_FILES_SECRET);
    assert.equal(runtime.LIBRARY_FILES_SECRET, library[`FILES_SECRET_${id.toUpperCase()}`]);
    assert.equal(runtime.SEED_OWNER_EMAIL, answers.adminEmail);
    assert.ok(runtime.UPDATER_SECRET);
    assert.equal(runtime.UPDATER_URL, "http://updater:9010/cgi-bin");
    assert.ok(!services.worker!.environment!.UPDATER_SECRET);
    for (const svc of [services.app!, services.worker!]) {
      assert.ok(!svc.environment!.POSTGRES_PASSWORD && !svc.environment!.UPDATER_REGISTRY_TOKEN);
    }
  }

  // A larger host must not change the recorded capacity or credentials.
  const again = await Promise.all(inputs.map(async (i) => ({ ...i, facts: { ...i.facts, envExists: true,
    envValues: Object.fromEntries(readEnvValues(await fs.readFile(join(i.options.installDir, ".env")))) } })));
  const rerun = buildMultiPlan(again, answers, { box: { ...box, vcpu: 64, ramGb: 128 } });
  for (const product of rerun.products) {
    await product.plan.steps.find((s) => s.id === `${product.id}:env-seed`)!.execute(ctx);
    const files = await presentComposeFiles(fs, product.installDir, loadManifest(product.id));
    const model = await compose(product.installDir, files.present, await readComposeEnv(fs, product.installDir));
    assert.deepEqual(model, models.get(product.id), "rerun must preserve the effective Compose model");
  }
  if (bots < 4) {
    const product = plan.products.find((p) => p.id === "recall")!;
    const manifest = loadManifest("recall");
    const overlay = product.plan.composeFiles.find((f) => !manifest.stack.composeFiles.includes(f))!;
    await fs.unlink(join(product.installDir, overlay));
    await assert.rejects(presentComposeFiles(fs, product.installDir, manifest), /capacity file.*missing/);
    // This is why refusing matters: real Compose without the lost overlay
    // resolves all four bots, even though the saved plan allocated fewer.
    const fallback = await compose(product.installDir, manifest.stack.composeFiles, await readComposeEnv(fs, product.installDir));
    assert.equal(Object.keys(fallback.services).filter((n) => /^bot-service(?:-\d+)?$/.test(n)).length, 4);
  }
  console.log(`PASS ${label}: ${bots} bots, isolated volumes, loopback ports, Admin pairing, rerun unchanged`);
}

try {
  await scenario("one-bot", ["recall", "management"], 3, 8, 1);
  await scenario("two-bots", ["recall", "management", "fennec"], 4, 16, 2);
  const privateInstalls = INSTALLABLE_IDS.filter((id) => UNTIL_LAUNCH.includes(id));
  await scenario("suite", ["recall", "management", "fennec", "pampas", "corsac", "communications", "library", ...privateInstalls], 32, 64, 4);
  const edge = join(root, "ingress");
  await fs.mkdir(edge);
  await fs.writeFile(join(edge, "docker-compose.yml"), ingressComposeYaml());
  const ingress = await compose(edge, ["docker-compose.yml"], {});
  assert.deepEqual(Object.keys(ingress.services), ["caddy"]);
  assert.equal(ingress.services.caddy!.network_mode, "host");
  console.log("PASS shared edge: one host-network Caddy; no images pulled or services started");
} finally {
  await rm(root, { recursive: true, force: true });
}
