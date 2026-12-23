/**
 * `foxden backup`: every app's backups at once. On its own it says when each was last backed up and offers what can be
 * done; `now`, `check`, `list`, `restore` and `offsite` are those things by name. One app's own run is `backup.ts`'s, one
 * restore is `restore.ts`'s and the copy kept elsewhere is `offsite.ts`'s; the flags `backup` took before still go there.
 */
import { appIds, wordsAt } from "../app-words.ts";
import { LocalRunner } from "../adapters/local-runner.ts";
import { canonicalProductId, displayWord, fullName, plainName } from "../catalog.ts";
import type { Manifest } from "../manifest/schema.ts";
import { resolveTarget, serverWords } from "../target.ts";
import { cancelled, clackAsk, type Choice } from "../term/ask.ts";
import type { Capabilities, Env } from "../term/capabilities.ts";
import { ago, formatBytes, sentenceList } from "../term/format.ts";
import { captureJson, emitJson, failJson, help, note } from "../term/json.ts";
import { statusLine } from "../term/live.ts";
import { columns, paint, symbol } from "../term/render.ts";
import { stripEscapes } from "../term/untrusted.ts";
import { emitHelp, flagFailure, GLOBAL_FLAGS, truncateArg, wantsHelp } from "../term/usage.ts";
import { artifactPrefixOf, listBackupArtifacts, run as engine, type BackupDeps, type SpawnInherit } from "./backup.ts";
import { refuseOnLaptop } from "./laptop.ts";
import { resolveProducts } from "./resolve-product.ts";
import { withRunnerGuard } from "./runner-failure.ts";

const NAME = "foxden backup";

const HELP = [
  "foxden backup: usage: foxden backup [now | check | list | restore | offsite] [app...]",
  "",
  "Every app is backed up every night, encrypted, on your server. This says when that last worked, and does it now, puts one back, or keeps a copy somewhere else.",
  "",
  "  foxden backup                       when each app was last backed up, and what can be done",
  "  foxden backup now                   back everything up now; name an app for only that one",
  "  foxden backup check                 put the newest backups back into a spare database, to prove they work",
  "  foxden backup list                  the backups that are here",
  "  foxden backup restore               put one back: pick the app, then the backup",
  "  foxden backup restore <file>        put this one back, as list names it; --dry-run says what would happen",
  "  foxden backup offsite               where a copy of every backup goes, so that losing the server loses nothing;",
  "                                      `foxden backup offsite --help` sets it",
  "",
  "A backup can only be opened with this server's backup passphrase, kept in /etc/foxden. Keep a copy of that file",
  "somewhere else: without it no backup opens.",
  "",
  "Options",
  "  --yes, --dry-run, --json, --install-dir <dir>",
  "  restore: --from-remote <remote:path>, --allow-foreign-archive",
].join("\n");

const VERBS = ["now", "check", "list", "restore", "offsite"] as const;
type Verb = (typeof VERBS)[number];
const isVerb = (word: string): word is Verb => (VERBS as readonly string[]).includes(word);
const VALUED: ReadonlySet<string> = new Set([...GLOBAL_FLAGS.valued, "--install-dir", "--from-remote", "--provider", "--bucket", "--prefix", "--endpoint", "--region"]);

type Deps = BackupDeps & { caps: Capabilities; env: Env };

export async function run(args: string[], deps: Deps): Promise<number> {
  const { caps } = deps;
  const at = wordsAt(args, VALUED);
  const verb = at.length === 0 ? undefined : args[at[0]!]!;
  const rest = verb === undefined ? args : [...args.slice(0, at[0]), ...args.slice(at[0]! + 1)];
  if (verb === "offsite") return (await import("./offsite.ts")).run(rest, deps);
  if (wantsHelp(args)) return emitHelp(args, "backup", HELP, caps);
  // What `backup` took before, and the one app a script or Admin asks about, are the engine's.
  if (args.some((a) => ["--now", "--verify", "--schedule", "--product", "--install-dir"].includes(a)) && verb !== "restore") {
    const mode = verb === "now" ? ["--now"] : verb === "check" ? ["--verify"] : [];
    return engine([...(verb !== undefined && !isVerb(verb) ? args : rest), ...mode], deps);
  }
  if (verb !== undefined && !isVerb(verb)) {
    const id = canonicalProductId(verb);
    if (id !== null) return engine(["--schedule", "--product", id, ...rest], deps);
    return failJson(caps.json, `${NAME}: "${truncateArg(verb)}" is neither an app nor something this does.\n  → ${NAME} --help`, { caps });
  }
  const words = at.slice(1).map((i) => args[i]!);
  if (verb === "restore") return withRunnerGuard(NAME, args, caps, () => restore(words, rest, deps));
  if (caps.json && verb === undefined) return engine(["--schedule", ...rest], deps);
  const badFlag = flagFailure(NAME, args, caps, { boolean: ["--verbose"], positionals: () => 99 });
  if (badFlag !== null) return badFlag;
  return withRunnerGuard(NAME, args, caps, async () => {
    const named = appIds(words);
    if ("problem" in named) return failJson(caps.json, `${NAME}: ${named.problem}`, { caps });
    const box = await onServer(args, deps, named.ids);
    if (typeof box === "number") return box;
    if (verb === "now" || verb === "check") return each(verb, box, deps);
    if (verb === "list") return list(box, deps);
    return overview(args, box, deps);
  });
}

interface Box {
  target: ReturnType<typeof resolveTarget>;
  /** The words that name it, for the engine. */
  named: string[];
  apps: Manifest[];
}

async function onServer(args: readonly string[], deps: Deps, only: readonly string[]): Promise<Box | number> {
  const { caps, env } = deps;
  const target = resolveTarget(args, env, caps.platform);
  const refused = refuseOnLaptop({ command: NAME, target, injectedRunner: deps.runner !== undefined, json: caps.json, caps, env });
  if (refused !== null) return refused;
  const all = await resolveProducts([], deps.fs ?? target.fs, {}, deps.runner ?? target.runner);
  const installed = all.ok && !all.defaulted ? all.manifests : [];
  const apps = installed.filter((m) => only.length === 0 || only.includes(m.id));
  const missing = only.filter((id) => !installed.some((m) => m.id === id));
  if (apps.length === 0 || missing.length > 0) {
    const what = missing.length > 0 ? `${sentenceList(missing.map(plainName))} ${missing.length === 1 ? "is" : "are"} not installed on this server` : "nothing is installed on this server yet";
    return failJson(caps.json, `${NAME}: ${what}.\n  → foxden install${missing.map((id) => ` ${displayWord(id)}`).join("")}`, { caps, code: 3, extra: { installed: false } });
  }
  return { target, named: serverWords(args), apps };
}

interface AppState {
  id: string;
  latest: { mtimeMs: number; bytes: number | null } | null;
  scheduled: boolean;
  offsite: boolean;
  notBackedUp: string | null;
}

/** Each app's own answer to `backup --json`, asked together. */
async function states(box: Box, deps: Deps): Promise<AppState[]> {
  return Promise.all(
    box.apps.map(async ({ id }): Promise<AppState> => {
      const docs: Array<Record<string, unknown>> = [];
      const quiet = { ...deps, caps: { ...deps.caps, json: true, quiet: true, interactive: false }, quiet: true, emit: (d: unknown) => void docs.push(d as Record<string, unknown>) };
      await engine(["--schedule", "--json", "--product", id, ...box.named], quiet).catch(() => 1);
      const doc = docs[0] ?? {};
      return {
        id,
        latest: (doc.latest as AppState["latest"]) ?? null,
        scheduled: doc.scheduled === true,
        offsite: typeof doc.offsiteRemote === "string",
        notBackedUp: (doc.notBackedUp as { what: string } | null)?.what ?? null,
      };
    }),
  );
}

async function overview(args: string[], box: Box, deps: Deps): Promise<number> {
  const { caps } = deps;
  const pulse = statusLine(caps, "looking at your backups", {});
  const all = await states(box, deps).finally(() => pulse.stop());
  const now = Date.now();
  const rows = all.map((s) => [
    `  ${plainName(s.id)}`,
    s.latest === null
      ? paint(caps, s.scheduled ? "none yet: the first runs tonight" : "none, and none is planned", s.scheduled ? "dim" : "error")
      : `${ago(now - s.latest.mtimeMs)}${s.latest.bytes === null ? "" : paint(caps, `, ${formatBytes(s.latest.bytes)}`, "dim")}`,
  ]);
  help(columns(rows, caps.columns).join("\n"), caps);
  help("", caps);
  const unplanned = all.filter((s) => !s.scheduled).map((s) => s.id);
  if (unplanned.length > 0) help(paint(caps, `  ${sentenceList(unplanned.map(plainName))} ${unplanned.length === 1 ? "is" : "are"} not backed up every night. foxden install ${unplanned.map(displayWord).join(" ")} --reapply puts that right.`, "error"), caps);
  const away = all.every((s) => s.offsite);
  help(away ? "  A copy of each goes somewhere else too." : `  ${paint(caps, "They are kept on this server only: if it is lost, so are they.", "warn")}`, caps);
  // Said once there is a copy somewhere else: until then nothing here leaves the server.
  for (const s of all) if (away && s.notBackedUp !== null) help(paint(caps, `  Except ${plainName(s.id)}: ${s.notBackedUp} stay on this server only.`, "warn"), caps);
  if (!caps.interactive) return unplanned.length === 0 ? 0 : 1;

  help("", caps);
  const any = all.some((s) => s.latest !== null);
  const options: Choice[] = [
    { value: "nothing", label: "Nothing, thanks" },
    { value: "now", label: "Back everything up now" },
    ...(any
      ? [
          { value: "check", label: "Check that the newest ones can be put back" },
          { value: "restore", label: "Put one back" },
        ]
      : []),
    { value: "offsite", label: away ? "Look at the copy kept somewhere else" : "Keep a copy somewhere else" },
  ];
  const picked = await (deps.ask ?? clackAsk).select({ message: "What do you want to do?", options });
  if (cancelled(picked) || picked === "nothing") return 0;
  if (picked === "now" || picked === "check") return each(picked, box, deps);
  if (picked === "restore") return restore([], args, deps);
  return (await import("./offsite.ts")).run(away ? args : ["set", ...args], deps);
}

/** A run of the engine's script whose own output is kept back, to be shown only when it fails. */
function keptBack(deps: Deps): { spawnInherit: SpawnInherit; show: () => void } {
  let said = "";
  return {
    spawnInherit:
      deps.spawnInherit ??
      (async (argv, opts) => {
        const res = await new LocalRunner(deps.env).run(argv, { ...(opts?.env ? { env: opts.env } : {}), timeoutMs: 2 * 3_600_000 });
        said = `${res.stdout}\n${res.stderr}`;
        return res.code;
      }),
    show: () => {
      const tail = stripEscapes(said).trim().split("\n").filter(Boolean).slice(-6);
      if (tail.length > 0) note(paint(deps.caps, tail.map((l) => `      ${l}`).join("\n"), "dim"), undefined, deps.caps);
    },
  };
}

/** One line per app; what its script said is shown only when it failed. */
async function each(what: "now" | "check", box: Box, deps: Deps): Promise<number> {
  const { caps } = deps;
  const docs: unknown[] = [];
  let failed = 0;
  for (const { id } of box.apps) {
    const name = plainName(id);
    const pulse = caps.json ? null : statusLine(caps, what === "now" ? `backing up ${name}` : `putting ${name}'s newest backup back into a spare database`, {});
    const script = keptBack(deps);
    const [code, own] = await captureJson(() =>
      engine([what === "now" ? "--now" : "--verify", "--json", "--product", id, ...box.named], {
        ...deps,
        caps: { ...caps, json: true, quiet: true, interactive: false },
        quiet: true,
        spawnInherit: script.spawnInherit,
      }), { hush: true });
    pulse?.stop();
    const doc = (own[0] ?? {}) as { error?: string; artifact?: { path: string } | null };
    docs.push({ product: id, ...doc });
    if (code !== 0) failed++;
    if (caps.json) continue;
    if (code === 0) note(`  ${paint(caps, symbol(caps, "ok"), "ok")} ${name} ${what === "now" ? "is backed up" : "can be put back"}`, undefined, caps);
    else {
      note(`  ${paint(caps, symbol(caps, "fail"), "error")} ${name}: ${doc.error?.split("\n")[0] ?? (what === "now" ? "the backup failed" : "its newest backup could not be put back")}`, undefined, caps);
      script.show();
    }
  }
  if (caps.json) emitJson({ ok: failed === 0, products: docs });
  return failed === 0 ? 0 : 1;
}

/** What can be put back is a database dump: the files archived beside it go with it, and are not a backup of their own. */
const DUMP = /\.(?:dump|pgdump|db)(?:\.gpg)?$/;
/** The copy a restore takes of what it is about to replace: how a restore is undone. */
const beforeRestore = (name: string): boolean => name.includes(".pre-restore-");

async function artifacts(box: Box, deps: Deps, app: Manifest) {
  const runner = deps.runner ?? box.target.runner;
  const fs = deps.fs ?? box.target.fs;
  const dir = `${app.installDir}/backups`;
  if (!(await fs.exists(dir))) return [];
  const stem = artifactPrefixOf(app).replace(/[-_.]+$/, "");
  const all = (await listBackupArtifacts(runner, fs, dir, stem, { companions: true })) ?? [];
  return all.filter((a) => DUMP.test(a.name)).sort((a, b) => b.mtimeMs - a.mtimeMs);
}

async function list(box: Box, deps: Deps): Promise<number> {
  const { caps } = deps;
  const all = await Promise.all(box.apps.map(async (app) => ({ app, files: await artifacts(box, deps, app) })));
  if (caps.json) {
    emitJson({ products: all.map(({ app, files }) => ({ product: app.id, backups: files.map((f) => ({ name: f.name, path: f.path, mtimeMs: f.mtimeMs, bytes: f.bytes })) })) });
    return 0;
  }
  const now = Date.now();
  for (const { app, files } of all) {
    help(`  ${paint(caps, plainName(app.id), "heading")}   ${paint(caps, files.length === 0 ? "none yet" : `in ${app.installDir}/backups`, "dim")}`, caps);
    const rows = files.map((f) => [`    ${ago(now - f.mtimeMs)}`, f.bytes === null ? "" : formatBytes(f.bytes), `${f.name}${beforeRestore(f.name) ? paint(caps, "  just before a restore", "dim") : ""}`]);
    if (rows.length > 0) help(columns(rows, caps.columns).join("\n"), caps);
  }
  return 0;
}

/** A file, or an app whose backups are offered: whichever was named, and both are asked for when neither was. */
async function restore(words: readonly string[], rest: string[], deps: Deps): Promise<number> {
  const { caps } = deps;
  const command = `${NAME} restore`;
  const ids = words.map((w) => canonicalProductId(w)).filter((id) => id !== null);
  const file = words.find((w) => canonicalProductId(w) === null);
  const flags = rest.filter((a) => !words.includes(a));
  const { run: engineRun, archiveMatchesProduct } = await import("./restore.ts");
  const app = ids[0] === undefined ? [] : ["--product", ids[0]];
  if (flags.some((a) => a === "--from-remote" || a === "--product")) return engineRun([...(file === undefined ? [] : [file]), ...app, ...flags], deps);
  const box = await onServer(flags, deps, ids);
  if (typeof box === "number") return box;
  if (file !== undefined) {
    // Its name says which app it is of, and a name on its own is one of that app's own, as `backup list` prints them.
    const owner = box.apps.find((m) => archiveMatchesProduct(m, file));
    const found = file.includes("/") || owner === undefined ? undefined : (await artifacts(box, deps, owner)).find((f) => f.name === file);
    return engineRun([found?.path ?? file, ...(owner === undefined ? app : ["--product", owner.id]), ...flags], deps);
  }
  if (!caps.interactive || caps.json) {
    return failJson(caps.json, `${command}: which backup?\n  → foxden backup list   every backup that is here\n  → ${command} <file>`, { caps });
  }
  const ask = deps.ask ?? clackAsk;
  let manifest = box.apps.length === 1 ? box.apps[0]! : undefined;
  if (manifest === undefined) {
    const picked = await ask.select({ message: "Put back which app's data?", options: box.apps.map((m) => ({ value: m.id, label: fullName(m.id) })) });
    if (cancelled(picked)) return 130;
    manifest = box.apps.find((m) => m.id === picked)!;
  }
  const files = await artifacts(box, deps, manifest);
  if (files.length === 0) return failJson(false, `${command}: there is no backup of ${plainName(manifest.id)} on this server.\n  → ${command} --from-remote <remote:path>   one kept somewhere else`, { caps, code: 3 });
  const now = Date.now();
  const which = await ask.select({
    message: `Which one? ${plainName(manifest.id)} goes back to how it was then; anything newer is lost.`,
    options: files.slice(0, 30).map((f) => ({ value: f.path, label: `${ago(now - f.mtimeMs)}${beforeRestore(f.name) ? ", just before a restore" : ""}`, hint: f.name })),
    maxItems: 10,
  });
  if (cancelled(which)) return 130;
  if (flags.includes("--dry-run")) return engineRun([which, "--product", manifest.id, ...flags], deps);
  // This server's own backup: nothing moves house, so the engine's list of what to do by hand is left out.
  const name = plainName(manifest.id);
  const when = ago(now - files.find((f) => f.path === which)!.mtimeMs);
  if (!caps.yes) {
    const sure = await ask.confirm({ message: `Put ${name} back to how it was ${when}? It is away for a minute or two.`, initialValue: false });
    if (cancelled(sure)) return 130;
    if (sure !== true) {
      note("Nothing was changed.", undefined, caps);
      return 130;
    }
  }
  const pulse = statusLine(caps, `putting ${name} back to how it was ${when}`, {});
  const script = keptBack(deps);
  const [code, docs] = await captureJson(
    () => engineRun([which, "--product", manifest.id, "--yes", "--json", ...flags], { ...deps, caps: { ...caps, json: true, quiet: true, interactive: false }, spawnInherit: script.spawnInherit }),
    { hush: true },
  ).finally(() => pulse.stop());
  if (code === 0) {
    note(`${paint(caps, symbol(caps, "ok"), "ok")} ${name} is back to how it was ${when}`, undefined, caps);
    return 0;
  }
  const doc = (docs[0] ?? {}) as { error?: string; phase?: string };
  if (doc.phase === "doctor") {
    note(`${paint(caps, symbol(caps, "warn"), "warn")} ${name} is back to how it was ${when}, but something still needs a look\n  → foxden status ${displayWord(manifest.id)}`, undefined, caps);
    return code;
  }
  const why = doc.phase === "verify" ? "that backup could not be opened, so nothing was changed" : doc.phase === "restore" ? "putting it back stopped half way, so it may not be running" : (doc.error?.replace(/^foxden backup restore: /, "") ?? "it could not be put back");
  note(`${paint(caps, symbol(caps, "fail"), "error")} ${name}: ${why}`, undefined, caps);
  script.show();
  return code;
}
