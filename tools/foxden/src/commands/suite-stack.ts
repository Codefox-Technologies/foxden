/**
 * `foxden suite join` and `foxden suite leave`: move one installed product into the suite's one compose project
 * (`/opt/foxden`, project `foxden`; src/stack/suite.ts) or back out to a project of its own.
 *
 * Nothing moves but containers. The product's files, `.env`, volumes, networks and database stay where they are and
 * keep their names; join renders its compose files into the suite, removes the product's containers from its old
 * project and starts the same services under `foxden`, waits for the app to answer, then points its row in the box
 * updater at the suite. If the new containers do not come up healthy, the old project is started again on the same
 * volumes and the suite's files are put back. `leave` is the same, the other way.
 *
 * Every side effect is an argv through the runner or a write through FsPort.
 */
import { pullPair } from "../adapters/ghcr.ts";
import { waitHealthy } from "../adapters/health.ts";
import { readEnvValues } from "../env/parse.ts";
import { seedEnv } from "../env/seed.ts";
import type { Manifest } from "../manifest/schema.ts";
import type { FsPort } from "../ports/fs.ts";
import type { CommandRunner } from "../ports/runner.ts";
import { productOrRefuse } from "../product.ts";
import { appRow, applyBoxUpdater, boxUpdaterUpArgv, planBoxUpdater, planRecreates, suiteAppRow } from "../stack/box-updater.ts";
import { composeBaseArgv, composeEnv, presentComposeFiles } from "../stack/compose.ts";
import {
  legacyProject,
  readSuiteMembers,
  RENDER_CONFIG_ARGS,
  renderedServices,
  renderProduct,
  rootCompose,
  SUITE_COMPOSE,
  SUITE_ENV,
  SUITE_PRODUCTS_DIR,
  suiteComposeArgv,
  suiteEnv,
  suiteProductPath,
  suiteTagVar,
  SUITE_DIR,
  type RenderedProduct,
  type SuiteMember,
} from "../stack/suite.ts";
import { clackAsk, confirmGate } from "../term/ask.ts";
import { processCapabilities, type Capabilities, type Env } from "../term/capabilities.ts";
import { emitJson, failJson, note } from "../term/json.ts";
import { boxBusy, sleep } from "../updater/enable.ts";
import { TAG_PATTERN } from "../updater/client.ts";
import { resolveProduct, rootedAt } from "./resolve-product.ts";
import { refuseOnLaptop } from "./laptop.ts";
import type { SuiteDeps } from "./suite.ts";

export const SUITE_STACK_VERBS = ["join", "leave"] as const;

export interface SuiteStackDeps extends SuiteDeps {
  fetchImpl?: typeof fetch;
  pollIntervalMs?: number;
  now?: () => number;
  /** How long the app may take to answer after it starts (default 5 min). */
  healthTimeoutMs?: number;
}

interface Ctx {
  fs: FsPort;
  runner: CommandRunner;
  caps: Capabilities;
  json: boolean;
  dryRun: boolean;
  manifest: Manifest;
  installDir: string;
  env: Map<string, string>;
  deps: SuiteStackDeps;
  fetchImpl: typeof fetch;
  host: string | null;
}

const HEALTH_TIMEOUT_MS = 5 * 60_000;

export async function runSuiteStack(verb: (typeof SUITE_STACK_VERBS)[number], args: string[], deps: SuiteStackDeps): Promise<number> {
  const env: Env = deps.env ?? {};
  const caps: Capabilities = deps.caps ?? processCapabilities(args, env);
  const json = args.includes("--json");
  const product = productOrRefuse(args, caps, env);
  if (!product) return 2;
  const refused = refuseOnLaptop({
    command: `foxden suite ${verb}`,
    target: product.target,
    injectedRunner: deps.runner !== undefined,
    json,
    platform: deps.platform ?? caps.platform,
    caps,
    env,
  });
  if (refused !== null) return refused;
  const fs = deps.fs ?? product.target.fs;
  const resolved = await resolveProduct(args, fs, env, caps.interactive && !json ? (deps.ask ?? clackAsk) : undefined, deps.runner ?? product.target.runner);
  if (!resolved.ok) {
    if (resolved.cancelled) return 130;
    return failJson(json, resolved.error, { caps });
  }
  const manifest = rootedAt(resolved.manifest);
  const installDir = manifest.installDir;
  if (!(await fs.exists(`${installDir}/.env`))) {
    return failJson(json, `foxden suite ${verb}: ${manifest.title} is not installed here (no ${installDir}/.env).\n  → foxden install   install it first`, { caps, code: 3 });
  }
  if (manifest.updater === undefined) {
    return failJson(json, `foxden suite ${verb}: ${manifest.title} has no updater row, so it cannot be updated inside the suite.`, { caps });
  }
  const ctx: Ctx = {
    fs,
    runner: deps.runner ?? product.target.runner,
    caps,
    json,
    dryRun: args.includes("--dry-run"),
    manifest,
    installDir,
    env: readEnvValues(await fs.readFile(`${installDir}/.env`)),
    deps,
    fetchImpl: deps.fetchImpl ?? product.target.fetchImpl,
    host: product.target.host ?? null,
  };
  try {
    return verb === "join" ? await join(ctx) : await leave(ctx);
  } catch (error) {
    return failJson(json, `foxden suite ${verb}: ${(error as Error).message}`, { caps, code: 1 });
  }
}

/** The product's own compose argv (its files, its old project), as it ran alone. */
async function ownCompose(ctx: Ctx): Promise<{ argv: string[]; env: Record<string, string> }> {
  const files = await presentComposeFiles(ctx.fs, ctx.installDir, ctx.manifest);
  if (!files.installed) throw new Error(`${ctx.manifest.title}'s compose file is not in ${ctx.installDir}.`);
  return {
    argv: [...composeBaseArgv(ctx.installDir, files.present), "-p", legacyProject(ctx.manifest, ctx.env)],
    env: composeEnv(ctx.env),
  };
}

/** The values the rendered file must never carry: the product's secrets, as its `.env` holds them. */
function secretValues(manifest: Manifest, env: ReadonlyMap<string, string>): string[] {
  const keys = new Set<string>([manifest.updater!.secretEnv, "UPDATER_REGISTRY_TOKEN", "RECALL_REGISTRY_TOKEN"]);
  for (const row of manifest.env as Array<{ key: string; secret?: boolean }>) if (row.secret === true) keys.add(row.key);
  return [...keys].map((k) => (env.get(k) ?? "").trim()).filter((v) => v.length >= 8);
}

async function render(ctx: Ctx): Promise<RenderedProduct> {
  const own = await ownCompose(ctx);
  // The old project's `-p` is not wanted for a config read: drop it, the model is the same.
  const argv = [...own.argv.slice(0, -2), ...RENDER_CONFIG_ARGS];
  const res = await ctx.runner.run(argv, { env: own.env });
  if (res.code !== 0) throw new Error(`docker compose could not read ${ctx.manifest.title}'s compose files: ${res.stderr.trim().split("\n").pop() ?? ""}`);
  let model: unknown;
  try {
    model = JSON.parse(res.stdout);
  } catch {
    throw new Error(`docker compose printed something other than JSON for ${ctx.manifest.title}'s files.`);
  }
  return renderProduct({
    manifest: ctx.manifest,
    model,
    profiles: (ctx.env.get("COMPOSE_PROFILES") ?? "").split(",").map((p) => p.trim()),
    project: legacyProject(ctx.manifest, ctx.env),
    secrets: secretValues(ctx.manifest, ctx.env),
  });
}

/** The box Postgres snapshot driver, or why the product cannot join. */
function boxSnapshot(ctx: Ctx): string {
  const box = ctx.manifest.stack.boxPostgres;
  const server = (ctx.env.get("BOX_POSTGRES") ?? "").trim();
  const files = (ctx.env.get("COMPOSE_FILE") ?? "").split(":");
  if (box === undefined || server === "" || !files.some((f) => f.replace(/^\.\//, "") === box.overlay)) {
    throw new Error(
      `${ctx.manifest.title} runs on a database of its own, and the suite project holds apps on the shared Postgres.\n` +
        `  → move it to the shared Postgres first (packages/postgres/box, box-postgres.sh adopt), then join`,
    );
  }
  if (!/^[A-Za-z0-9_-]+$/.test(server)) throw new Error(`BOX_POSTGRES "${server}" is not a container name.`);
  return `pgbox:${server}:${box.database}:${box.owner}`;
}

interface Snapshot {
  root: string | null;
  env: string | null;
  product: string | null;
}

async function readOrNull(fs: FsPort, path: string): Promise<string | null> {
  return (await fs.exists(path)) ? fs.readFile(path) : null;
}

async function snapshotSuite(fs: FsPort, productPath: string): Promise<Snapshot> {
  return { root: await readOrNull(fs, SUITE_COMPOSE), env: await readOrNull(fs, SUITE_ENV), product: await readOrNull(fs, productPath) };
}

async function restoreSuite(fs: FsPort, productPath: string, s: Snapshot): Promise<void> {
  for (const [path, text, mode] of [[SUITE_COMPOSE, s.root, 0o644], [SUITE_ENV, s.env, 0o644], [productPath, s.product, 0o600]] as const) {
    if (text === null) await fs.unlink(path);
    else await fs.writeFileAtomic(path, text, mode);
  }
}

async function mustRun(runner: CommandRunner, argv: string[], what: string, env?: Record<string, string>): Promise<void> {
  const res = await runner.run(argv, env ? { env } : undefined);
  if (res.code !== 0) throw new Error(`${what}: ${res.stderr.trim().split("\n").pop() ?? `exit ${res.code}`}`);
}

/** The suite's compose calls never see a profile or a product's key from the caller's environment. */
const SUITE_ENV_SCRUBBED = { COMPOSE_PROFILES: "" };

async function waitForApp(ctx: Ctx): Promise<boolean> {
  const result = await waitHealthy(ctx.fetchImpl, ctx.manifest.health.url, ctx.manifest.health.versionField, {
    consecutive: 2,
    intervalMs: ctx.deps.pollIntervalMs ?? 3000,
    timeoutMs: ctx.deps.healthTimeoutMs ?? HEALTH_TIMEOUT_MS,
    fetchTimeoutMs: 5000,
    sleep,
    now: ctx.deps.now ?? Date.now,
  });
  return result.healthy;
}

/** Recreating the box updater stops whatever update it is running for any product: so only when none is. */
async function writeRow(ctx: Ctx, row: string): Promise<void> {
  const plan = await planBoxUpdater({ fs: ctx.fs, manifest: ctx.manifest, installDir: ctx.installDir, registry: pullPair(ctx.manifest, ctx.env).registry, tag: null, row });
  if (planRecreates(plan)) {
    const busy = await boxBusy(ctx.fs, ctx.runner, ctx.manifest, ctx.env);
    if (busy) throw new Error(`the updater is running an update (${busy.appId}); its row was not moved. Run this again once \`foxden status\` shows it finished.`);
  }
  await applyBoxUpdater(ctx.fs, plan);
  if (planRecreates(plan)) await mustRun(ctx.runner, boxUpdaterUpArgv(true), "the updater could not be restarted with its new files");
}

async function gate(ctx: Ctx, question: string, refusal: string, extra: Record<string, unknown>): Promise<"go" | number> {
  if (ctx.caps.yes) return "go";
  return confirmGate({
    canAsk: ctx.caps.interactive && !ctx.json,
    ask: ctx.deps.ask ?? clackAsk,
    question,
    initialValue: true,
    declined: "foxden suite: nothing was changed.",
    json: ctx.json,
    caps: ctx.caps,
    refusal,
    extra,
  });
}

async function join(ctx: Ctx): Promise<number> {
  const { fs, runner, manifest, installDir, caps, json } = ctx;
  const snapshot = boxSnapshot(ctx);
  const tag = (ctx.env.get("TAG") ?? "").trim();
  if (!TAG_PATTERN.test(tag)) {
    throw new Error(`${manifest.title}'s .env pins no build (TAG), so the suite cannot start the build it runs.\n  → foxden update ${manifest.word}   pin one first`);
  }
  const members = await readSuiteMembers(fs);
  const already = members.some((m) => m.id === manifest.id && m.installDir === installDir);
  const other = members.find((m) => m.id === manifest.id && m.installDir !== installDir);
  if (other) throw new Error(`the suite already holds ${manifest.title} from ${other.installDir}.`);
  const rendered = await render(ctx);
  const project = legacyProject(manifest, ctx.env);
  const doc = { product: manifest.id, project: "foxden", from: project, services: rendered.services, already };

  if (ctx.dryRun) {
    if (json) emitJson({ ...doc, dryRun: true });
    else {
      note(`foxden suite join --dry-run: ${manifest.title} on ${ctx.host ?? "this server"}`, undefined, caps);
      note(`  from  compose project ${project}`, undefined, caps);
      note(`  to    compose project foxden (${SUITE_DIR}), services ${rendered.services.join(", ")}`, undefined, caps);
      note(`  keeps every container, volume and network name; ${rendered.volumes.length} volumes adopted in place`, undefined, caps);
    }
    return 0;
  }
  const go = await gate(
    ctx,
    `Move ${manifest.title} into the suite project? Its containers restart once.`,
    `foxden suite join: this would restart ${manifest.title} on ${ctx.host ?? "this server"}`,
    doc,
  );
  if (go !== "go") return go;

  const busy = await boxBusy(fs, runner, manifest, ctx.env);
  if (busy) throw new Error(`an update (${busy.appId}) is running on this server; nothing was changed. Run this again once \`foxden status\` shows it finished.`);

  const productPath = `${SUITE_DIR}/${suiteProductPath(manifest)}`;
  const before = await snapshotSuite(fs, productPath);
  const next: SuiteMember[] = [...members.filter((m) => m.id !== manifest.id), { id: manifest.id, installDir }];
  await fs.mkdir(SUITE_PRODUCTS_DIR);
  await fs.writeFileAtomic(productPath, rendered.text, 0o600);
  await fs.writeFileAtomic(SUITE_COMPOSE, rootCompose(next), 0o644);
  await fs.writeFileAtomic(SUITE_ENV, suiteEnv(before.env, { [suiteTagVar(manifest)]: tag }), 0o644);

  // Every member must still render as one project before anything is stopped.
  const valid = await runner.run([...suiteComposeArgv(), "config", "-q"], { env: SUITE_ENV_SCRUBBED });
  if (valid.code !== 0) {
    await restoreSuite(fs, productPath, before);
    throw new Error(`the suite would not load with ${manifest.title} in it, so nothing was stopped: ${valid.stderr.trim().split("\n").pop() ?? ""}`);
  }

  // Volumes and networks are the ones on the box, external to the suite: make sure each exists.
  for (const net of rendered.networks) {
    if ((await runner.run(["docker", "network", "inspect", net.name])).code !== 0) {
      await mustRun(runner, ["docker", "network", "create", ...(net.internal ? ["--internal"] : []), net.name], `docker could not create network ${net.name}`);
    }
  }
  for (const vol of rendered.volumes) {
    if ((await runner.run(["docker", "volume", "inspect", vol])).code !== 0) {
      await mustRun(runner, ["docker", "volume", "create", vol], `docker could not create volume ${vol}`);
    }
  }

  const own = await ownCompose(ctx);
  const originals = rendered.services.map((s) => rendered.original[s]!);
  if (!already) {
    // Only the services the suite now runs: a stopped own-database container stays where it is (the way back, and
    // what the pre-migration backup reads the database's name from).
    await mustRun(runner, [...own.argv, "rm", "--stop", "--force", ...originals], `docker could not remove ${manifest.title}'s old containers`, own.env);
  }
  const up = await runner.run([...suiteComposeArgv(), "up", "-d", ...rendered.services], { env: SUITE_ENV_SCRUBBED });
  const healthy = up.code === 0 && (await waitForApp(ctx));
  if (!healthy) {
    // Back to where it was: the suite's containers out, the files back, the old project up on the same volumes.
    await runner.run([...suiteComposeArgv(), "rm", "--stop", "--force", ...rendered.services], { env: SUITE_ENV_SCRUBBED });
    await restoreSuite(fs, productPath, before);
    const back = already ? { code: 0, stderr: "" } : await runner.run([...own.argv, "up", "-d"], { env: own.env });
    const why = up.code !== 0 ? `docker compose could not start it (${up.stderr.trim().split("\n").pop() ?? ""})` : "its app did not answer healthy in time";
    const where = back.code === 0 ? `it runs in its own project (${project}) again` : `and restarting its own project failed too: run \`docker compose -p ${project} up -d\` in ${installDir}`;
    throw new Error(`${manifest.title} did not come up inside the suite: ${why}; ${where}.`);
  }

  await writeRow(ctx, suiteAppRow(manifest, installDir, { project, services: rendered.services, original: rendered.original, snapshot }));
  if (json) emitJson({ ...doc, changed: true });
  else note(`foxden suite join: ${manifest.title} runs in the suite project now (${rendered.services.length} services, same containers, volumes and data).`, undefined, caps);
  return 0;
}

async function leave(ctx: Ctx): Promise<number> {
  const { fs, runner, manifest, installDir, caps, json } = ctx;
  const members = await readSuiteMembers(fs);
  if (!members.some((m) => m.id === manifest.id && m.installDir === installDir)) {
    if (json) emitJson({ product: manifest.id, changed: false });
    else note(`foxden suite leave: ${manifest.title} is not in the suite project; nothing to do.`, undefined, caps);
    return 0;
  }
  const productPath = `${SUITE_DIR}/${suiteProductPath(manifest)}`;
  const services = renderedServices((await readOrNull(fs, productPath)) ?? "");
  const project = legacyProject(manifest, ctx.env);
  const suiteValues = readEnvValues((await readOrNull(fs, SUITE_ENV)) ?? "");
  const tag = (suiteValues.get(suiteTagVar(manifest)) ?? "").trim();
  const doc = { product: manifest.id, from: "foxden", to: project, services };
  if (ctx.dryRun) {
    if (json) emitJson({ ...doc, dryRun: true });
    else note(`foxden suite leave --dry-run: ${manifest.title} would run in its own project (${project}) again; ${services.join(", ")} restart once.`, undefined, caps);
    return 0;
  }
  const go = await gate(ctx, `Move ${manifest.title} out of the suite project? Its containers restart once.`, `foxden suite leave: this would restart ${manifest.title} on ${ctx.host ?? "this server"}`, doc);
  if (go !== "go") return go;
  const busy = await boxBusy(fs, runner, manifest, ctx.env);
  if (busy) throw new Error(`an update (${busy.appId}) is running on this server; nothing was changed. Run this again once \`foxden status\` shows it finished.`);

  // The build the suite ran it at becomes its own pin again.
  if (TAG_PATTERN.test(tag)) await seedEnv(fs, `${installDir}/.env`, [{ key: "TAG", value: tag }]);
  if (services.length > 0) {
    await mustRun(runner, [...suiteComposeArgv(), "rm", "--stop", "--force", ...services], `docker could not remove ${manifest.title}'s containers from the suite`, SUITE_ENV_SCRUBBED);
  }
  const rest = members.filter((m) => m.id !== manifest.id);
  if (rest.length === 0) {
    await fs.unlink(SUITE_COMPOSE);
    await fs.unlink(SUITE_ENV);
  } else {
    await fs.writeFileAtomic(SUITE_COMPOSE, rootCompose(rest), 0o644);
    await fs.writeFileAtomic(SUITE_ENV, suiteEnv(await readOrNull(fs, SUITE_ENV), {}, [suiteTagVar(manifest)]), 0o644);
  }
  await fs.unlink(productPath);
  ctx.env = readEnvValues(await fs.readFile(`${installDir}/.env`));
  const own = await ownCompose(ctx);
  await mustRun(runner, [...own.argv, "up", "-d"], `docker could not start ${manifest.title} in its own project`, own.env);
  if (!(await waitForApp(ctx))) throw new Error(`${manifest.title} is back in its own project (${project}) but its app has not answered healthy yet.\n  → foxden status ${manifest.word}`);
  await writeRow(ctx, appRow(manifest, installDir));
  if (json) emitJson({ ...doc, changed: true });
  else note(`foxden suite leave: ${manifest.title} runs in its own project (${project}) again.`, undefined, caps);
  return 0;
}

/**
 * After `foxden update` writes a member's new compose files: render its suite file again, prove the suite still loads,
 * and rewrite its row (the services an update recreates may have changed). Returns how to put the old file back, for
 * an update that does not land. Throws, with the old file in place, when the suite would not load.
 */
export async function refreshSuiteMember(input: {
  fs: FsPort;
  runner: CommandRunner;
  manifest: Manifest;
  installDir: string;
  envText: string;
}): Promise<() => Promise<void>> {
  const env = readEnvValues(input.envText);
  const ctx: Ctx = {
    fs: input.fs,
    runner: input.runner,
    caps: processCapabilities([], {}),
    json: true,
    dryRun: false,
    manifest: input.manifest,
    installDir: input.installDir,
    env,
    deps: {},
    // Nothing here waits for the app: the update that follows does.
    fetchImpl: (() => Promise.reject(new Error("no health wait in a refresh"))) as unknown as typeof fetch,
    host: null,
  };
  const productPath = `${SUITE_DIR}/${suiteProductPath(input.manifest)}`;
  const before = await readOrNull(input.fs, productPath);
  const rendered = await render(ctx);
  await input.fs.writeFileAtomic(productPath, rendered.text, 0o600);
  const restore = async () => {
    if (before === null) await input.fs.unlink(productPath);
    else await input.fs.writeFileAtomic(productPath, before, 0o600);
  };
  const valid = await input.runner.run([...suiteComposeArgv(), "config", "-q"], { env: SUITE_ENV_SCRUBBED });
  if (valid.code !== 0) {
    await restore();
    throw new Error(`the suite would not load with ${input.manifest.title}'s new compose files: ${valid.stderr.trim().split("\n").pop() ?? ""}`);
  }
  const row = suiteAppRow(input.manifest, input.installDir, {
    project: legacyProject(input.manifest, env),
    services: rendered.services,
    original: rendered.original,
    snapshot: boxSnapshot(ctx),
  });
  const plan = await planBoxUpdater({ fs: input.fs, manifest: input.manifest, installDir: input.installDir, registry: pullPair(input.manifest, env).registry, tag: null, row });
  await applyBoxUpdater(input.fs, { ...plan, files: plan.files.filter((f) => !f.recreates) });
  return restore;
}
