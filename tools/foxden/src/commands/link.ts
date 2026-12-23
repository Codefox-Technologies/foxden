/**
 * `foxden link`: the data links between the products on a box, wired from one box key. `foxden settings sync` does this and the shared settings in one go.
 *
 * `foxden install` wires the links between the products it installs in one run. This is the same wiring for a box that is
 * already installed (a product added later, or a box from before links were derived): `link` says which links exist
 * and what each holds, and `link set` writes the missing halves and recreates what changed. What is derived, and what
 * stays the operator's, is in `src/links.ts`.
 *
 * A value an operator set by hand is never overwritten without `--force`. No secret is printed or put in argv: this
 * command's output names keys, never values.
 */
import { effectiveValue } from "../env/parse.ts";
import { seedEnv } from "../env/seed.ts";
import { ensureBoxKey, BOX_KEY_PATH, LINKS, planLinks, type LinkPlan, type LinkProduct, type LinkState } from "../links.ts";
import { publicOriginKey } from "../manifest/keys.ts";
import type { FsPort } from "../ports/fs.ts";
import type { CommandRunner } from "../ports/runner.ts";
import { productOrRefuse } from "../product.ts";
import { clackAsk, confirmGate } from "../term/ask.ts";
import { processCapabilities, type Capabilities, type Env } from "../term/capabilities.ts";
import { emitJson, failJson, help, note } from "../term/json.ts";
import { columns, paint } from "../term/render.ts";
import { flagFailure, truncateArg } from "../term/usage.ts";
import type { OperateDeps } from "./deps.ts";
import { installedOn, recreateAll, type Installed } from "./domain.ts";
import { refuseOnLaptop } from "./laptop.ts";
import { withRunnerGuard } from "./runner-failure.ts";

const WORDS: Record<LinkState, string> = {
  wired: "wired",
  written: "will be wired",
  operator: "set by hand (agrees)",
  mismatch: "ends differ: left alone",
  unpaired: "other app not installed",
  skipped: "not asked for: left as it is",
  "no-origin": "keys match, but the sender has no address for the other app",
};

export type LinkDeps = OperateDeps;

/** The installed products as the planner reads them: effective values and public origin. */
export function linkProducts(installed: readonly Installed[]): LinkProduct[] {
  return installed.map(({ manifest, env }) => {
    const key = publicOriginKey(manifest);
    const origin = key === null ? "" : effectiveValue(env.get(key) ?? "");
    return {
      id: manifest.id,
      env: Object.fromEntries([...env].map(([k, v]) => [k, effectiveValue(v)])),
      origin: origin === "" ? null : origin,
    };
  });
}

function io(fs: FsPort) {
  return {
    read: async (p: string) => ((await fs.exists(p)) ? fs.readFile(p) : null),
    write: (p: string, c: string, mode: number) => fs.writeFileAtomic(p, c, mode),
    mkdir: (p: string) => fs.mkdir(p, 0o700),
  };
}

export async function run(args: string[], deps: LinkDeps): Promise<number> {
  return withRunnerGuard("foxden settings sync", args, deps.caps ?? processCapabilities(args, deps.env ?? {}), () => runLink(args, deps));
}

async function runLink(args: string[], deps: LinkDeps): Promise<number> {
  const env: Env = deps.env ?? {};
  const caps: Capabilities = deps.caps ?? processCapabilities(args, env);
  const badFlag = flagFailure("foxden settings sync", args, caps, { boolean: ["--dry-run", "--force", "--yes", "-y"], valued: ["--only"], positionals: () => 1 });
  if (badFlag !== null) return badFlag;
  const json = args.includes("--json");
  const product = productOrRefuse(args, caps, env);
  if (!product) return 2;
  const verb = product.rest.find((a) => !a.startsWith("-"));
  if (verb !== undefined && verb !== "set" && verb !== "show") {
    return failJson(json, `foxden link: unknown verb "${truncateArg(verb)}": show, or set.\n  → foxden settings --help`, { caps });
  }
  const refused = refuseOnLaptop({
    command: "foxden settings sync",
    target: product.target,
    injectedRunner: deps.runner !== undefined,
    json,
    platform: deps.platform ?? caps.platform,
    caps,
    env,
  });
  if (refused !== null) return refused;
  const fs = deps.fs ?? product.target.fs;
  const installed = await installedOn(fs);
  if (installed.length === 0) {
    return failJson(json, "foxden settings sync: nothing is installed on this server yet.\n  → foxden install   install an app first", { caps, code: 3, extra: { installed: false } });
  }
  const runner = deps.runner ?? product.target.runner;
  const dryRun = args.includes("--dry-run");
  if (verb === "set") return set(args, installed, { caps, json, fs, runner, deps, dryRun, host: product.target.host });
  return show(installed, fs, caps, json);
}

/** The plan with the box key if the box has one; with none, the key is not made, and no link reads as wired. */
async function planFor(installed: readonly Installed[], fs: FsPort, force: boolean, only?: readonly string[]): Promise<{ plan: LinkPlan; keyed: boolean }> {
  const held = (await io(fs).read(BOX_KEY_PATH))?.trim();
  // A throwaway key stands in when the box has none yet: every pair then reads as "will be wired", and its derived
  // values are never written anywhere (show and a dry run only).
  return { plan: planLinks(held || "no-box-key-yet", linkProducts(installed), { force, only }), keyed: Boolean(held) };
}

function nameOf(installed: readonly Installed[], id: string): string {
  return installed.find((p) => p.manifest.id === id)?.manifest.name ?? id;
}

function rowsOf(installed: readonly Installed[], plan: LinkPlan, keyed: boolean) {
  return plan.reports.map((r) => ({
    link: r.id,
    from: nameOf(installed, r.from),
    to: nameOf(installed, r.to),
    state: !keyed && r.state === "wired" ? "written" : r.state,
    keys: r.writes,
  }));
}

async function show(installed: readonly Installed[], fs: FsPort, caps: Capabilities, json: boolean): Promise<number> {
  const { plan, keyed } = await planFor(installed, fs, false);
  const rows = rowsOf(installed, plan, keyed);
  const pending = rows.some((r) => r.state === "written" || r.state === "mismatch");
  const unaddressed = rows.some((r) => r.state === "no-origin");
  if (json) {
    emitJson({ boxKey: keyed, links: rows.map(({ keys: _keys, ...r }) => r), wired: !pending && !unaddressed });
    return 0;
  }
  const lines = [
    ...columns(rows.map((r) => [`  ${r.link}`, WORDS[r.state as LinkState] ?? r.state]), caps.columns),
    "",
    pending
      ? "  → foxden settings sync   wire the missing halves from the server key"
      : "  Nothing to wire. Pampas to Fennec is still yours to set.",
    ...(unaddressed ? ["  An app has no address for another: give it the other's <APP>_ORIGIN, or a CODEFOX_APEX both share."] : []),
  ];
  help(lines.join("\n"), caps);
  return 0;
}

interface SetCtx {
  caps: Capabilities;
  json: boolean;
  fs: FsPort;
  runner: CommandRunner;
  deps: LinkDeps;
  dryRun: boolean;
  host: string | null;
}

async function set(args: readonly string[], installed: readonly Installed[], ctx: SetCtx): Promise<number> {
  const { caps, json, fs, dryRun } = ctx;
  const force = args.includes("--force");
  const interactive = caps.interactive && !json;
  const ask = ctx.deps.ask ?? clackAsk;
  // Either spelling, as the flag check accepts either: read only the bare one and `--only=a` wired every link.
  const onlyAt = args.findIndex((a) => a === "--only" || a.startsWith("--only="));
  const onlyRaw = onlyAt === -1 ? undefined : args[onlyAt] === "--only" ? (args[onlyAt + 1] ?? "") : args[onlyAt]!.slice("--only=".length);
  const only = onlyRaw === undefined ? undefined : onlyRaw.split(",").map((id) => id.trim()).filter(Boolean);
  const unknown = (only ?? []).filter((id) => !LINKS.some((l) => l.id === id));
  if (only && (only.length === 0 || unknown.length > 0)) {
    const what = only.length === 0 ? "--only needs a link" : `no link is called ${unknown.join(", ")}`;
    return failJson(json, `foxden settings sync: ${what}.\n  Links: ${LINKS.map((l) => l.id).join(", ")}`, { caps, code: 2 });
  }
  const { plan, keyed } = await planFor(installed, fs, force, only);
  const rows = rowsOf(installed, plan, keyed);
  const changed = installed.filter((p) => plan.ops.has(p.manifest.id));
  if (!json) {
    note("", undefined, caps);
    note(`App links on ${ctx.host ?? "this server"}:`, undefined, caps);
    for (const r of rows) {
      const keys = Object.values(r.keys).flat();
      note(`  ${r.link}: ${WORDS[r.state as LinkState] ?? r.state}${keys.length > 0 ? ` (${[...new Set(keys)].join(", ")})` : ""}`, undefined, caps);
    }
    if (changed.length > 0) note(paint(caps, "  Each app that changes is recreated, so it is down for a moment.", "dim"), undefined, caps);
  }
  if (dryRun) {
    if (json) emitJson({ dryRun: true, boxKey: keyed, links: rows });
    else note("foxden settings sync: dry run: nothing was changed.", undefined, caps);
    return 0;
  }
  if (changed.length > 0 && !caps.yes) {
    const gate = await confirmGate({
      canAsk: interactive,
      ask,
      question: "Wire these links?",
      initialValue: true,
      declined: "foxden settings sync: nothing was changed.",
      json,
      caps,
      refusal: `foxden settings sync: this would recreate ${changed.map((p) => p.manifest.title).join(", ")} on ${ctx.host ?? "this server"}`,
      extra: { links: rows },
    });
    if (gate !== "go") return gate;
  }
  if (changed.length === 0) {
    if (json) emitJson({ changed: false, links: rows });
    else note("Already wired: nothing to change.", undefined, caps);
    return 0;
  }
  // The key is made only now, when there is something to write with it; the plan above used the real one if it existed.
  const key = await ensureBoxKey(io(fs));
  const real = planLinks(key.key, linkProducts(installed), { force, only });
  for (const p of changed) {
    const ops = real.ops.get(p.manifest.id);
    if (ops) await seedEnv(fs, `${p.manifest.installDir}/.env`, ops);
  }
  try {
    await recreateAll(ctx.runner, fs, changed.map((p) => p.manifest));
  } catch (err) {
    return failJson(json, `foxden settings sync: ${(err as Error).message}.\n  → foxden settings sync   run it again: what is already wired is left as it is`, { caps, code: 1, extra: { changed: true, links: rows } });
  }
  if (json) {
    emitJson({ changed: true, links: rowsOf(installed, real, true) });
    return 0;
  }
  note("", undefined, caps);
  const wired = only ? LINKS.filter((l) => only.includes(l.id)).length : LINKS.length;
  note(`Wired. ${wired} ${wired === 1 ? "link is" : "links are"} derived from the server key; no secret was shown or copied.`, undefined, caps);
  return 0;
}
