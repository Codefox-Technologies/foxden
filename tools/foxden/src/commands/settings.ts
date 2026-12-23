/**
 * `foxden settings`: the address, email and every other setting, in one place. On its own it says how things are set and
 * offers to change them. Most of it is easier in Admin, which this says first; here it is for a script, and for a server
 * whose Admin cannot be reached. The engines are `domain`, `email`, `config`, `suite`, `link` and `console`.
 */
import { SUITE_PROJECTED_KEYS } from "@codefox/shared/env/suite.ts";
import { wordsAt } from "../app-words.ts";
import { ADMIN_APP_ID, canonicalProductId, displayWord, fullName, plainName } from "../catalog.ts";
import { seedEnv, type SeedOp } from "../env/seed.ts";
import { BOX_KEY_PATH, ensureBoxKey, planLinks } from "../links.ts";
import { addressOf } from "../overview.ts";
import { planAdopt, planSuite, readSuiteRecord } from "../suite-record.ts";
import { resolveTarget } from "../target.ts";
import { cancelled, clackAsk, confirmGate, type Choice } from "../term/ask.ts";
import type { Capabilities, Env } from "../term/capabilities.ts";
import { captureJson, emitJson, failJson, help, note } from "../term/json.ts";
import { paint } from "../term/render.ts";
import { emitHelp, flagFailure, GLOBAL_FLAGS, truncateArg, wantsHelp, wantsJson } from "../term/usage.ts";
import type { OperateDeps } from "./deps.ts";
import { currentBase, installedOn, recreateAll, type Installed } from "./domain.ts";
import { emailOps, heldMail } from "./email.ts";
import { contractRows } from "./config.ts";
import { refuseOnLaptop } from "./laptop.ts";
import { linkProducts } from "./link.ts";
import { withRunnerGuard } from "./runner-failure.ts";
import { suiteProducts, writeSuiteRecord } from "./suite.ts";
import { AUTO_UPDATE_KEY, settingOf } from "./update-auto.ts";

const NAME = "foxden settings";

const HELP = [
  "foxden settings: usage: foxden settings [app | domain | email | set | get | unset | list | edit | import | about | sync | remote]",
  "",
  "How your server is set up, and how to change it. Admin, in your browser, does the same with forms; this is for a script, or for a server whose Admin you cannot reach.",
  "",
  "  foxden settings                     how things are set, and what can be changed",
  "  foxden settings domain example.com  move every app to your own domain (--dry-run shows what would change)",
  "  foxden settings email               send mail from your own address: the address, then a key from resend.com",
  "",
  "One setting at a time",
  "  foxden settings customers           every setting of one app",
  "  foxden settings set KEY value       change one; an app is named after it when several have it:",
  "                                      foxden settings set KEY value customers",
  "  foxden settings set KEY             ask for the value; a secret is never typed on the command line",
  "  foxden settings get KEY             what it is now (--reveal shows a secret)",
  "  foxden settings unset KEY           back to the app's own default",
  "  foxden settings about KEY           what it is for, and where its value comes from",
  "  foxden settings edit customers      the whole file in your editor, checked before it is saved",
  "  foxden settings import file customers",
  "                                      many at once, from KEY=value lines (- reads them from stdin)",
  "",
  "Rarely needed",
  "  foxden settings sync                give every app what they share, and connect them to each other again",
  "  foxden settings remote on|off       whether Admin, in the browser, may change this server",
  "",
  "Options",
  "  --stdin                             set: read the value from stdin",
  "  --from, --resend-key-file, --resend-key-stdin",
  "                                      email: the address, and the key, without being asked",
  "  --skip-dns-check, --no-redirect     domain: do not wait for the DNS record; do not keep the old addresses answering",
  "  --dry-run, --yes, --json, --force, --absent, --reveal, --raw, --install-dir <dir>",
].join("\n");

const VALUED: ReadonlySet<string> = new Set([...GLOBAL_FLAGS.valued, "--from", "--resend-key-file", "--install-dir", "--domain", "--products"]);

export interface SettingsDeps extends OperateDeps {
  caps: Capabilities;
  env: Env;
}

export async function run(args: string[], deps: SettingsDeps): Promise<number> {
  const { caps } = deps;
  const at = wordsAt(args, VALUED);
  const verb = at.length === 0 ? undefined : args[at[0]!]!;
  // The three that ask more than one thing have a page of their own.
  if (wantsHelp(args) && !["domain", "email", "remote"].includes(verb ?? "")) return emitHelp(args, "settings", HELP, caps);
  const rest = verb === undefined ? args : [...args.slice(0, at[0]), ...args.slice(at[0]! + 1)];
  const words = at.slice(1).map((i) => args[i]!);
  switch (verb) {
    case undefined:
      return withRunnerGuard(NAME, args, caps, () => overview(args, deps));
    case "domain":
      return (await import("./domain.ts")).run(words.length > 0 && words[0] !== "set" ? ["set", ...rest] : rest, deps);
    case "email": {
      const sets = words.length > 0 || caps.interactive || rest.some((a) => a.startsWith("--from") || a.startsWith("--resend-key"));
      return (await import("./email.ts")).run(sets && words[0] !== "set" && words[0] !== "show" ? ["set", ...rest] : rest, deps);
    }
    case "remote":
      return (await import("./console.ts")).run(rest, deps);
    case "sync":
      return withRunnerGuard(NAME, args, caps, () => sync(rest, deps));
    case "about":
      return (await import("./env.ts")).run(rest, deps);
    case "list":
    case "edit":
    case "import":
    case "get":
    case "set":
    case "unset":
      return withRunnerGuard(NAME, args, caps, () => one(verb, words, rest, deps));
    default: {
      const id = canonicalProductId(verb);
      if (id !== null) return (await import("./config.ts")).run(["list", "--product", id, ...rest], deps);
      return failJson(wantsJson(args), `${NAME}: "${truncateArg(verb)}" is neither an app nor something this does.\n  → ${NAME} --help`, { caps });
    }
  }
}

/** The server this run is for, and what is installed on it; or the exit code of the refusal. */
async function onServer(args: readonly string[], deps: SettingsDeps) {
  const { caps, env } = deps;
  const target = resolveTarget(args, env, caps.platform);
  const json = wantsJson(args);
  const refused = refuseOnLaptop({ command: NAME, target, injectedRunner: deps.runner !== undefined, json, caps, env });
  if (refused !== null) return refused;
  const fs = deps.fs ?? target.fs;
  const installed = await installedOn(fs);
  if (installed.length === 0) return failJson(json, `${NAME}: nothing is installed on this server yet.\n  → foxden install`, { caps, code: 3, extra: { installed: false } });
  return { fs, runner: deps.runner ?? target.runner, installed, json, host: target.host };
}

/** `set`, `get`, `unset`, `list`, `edit`, `import`: one app's settings, or one the apps share. The app is the last word,
 * and only needed when several have the setting. */
async function one(verb: string, words: readonly string[], rest: readonly string[], deps: SettingsDeps): Promise<number> {
  const { caps } = deps;
  const config = async (id: string, args: readonly string[]): Promise<number> =>
    (await import("./config.ts")).run([verb, ...args, "--product", id], deps);
  // The app, wherever it was said: `--app`, or a last word that is one (`set KEY value customers`).
  const last = words.at(-1);
  const named = last === undefined || rest.includes("--product") || (verb !== "list" && verb !== "edit" && words.length < 2) ? null : canonicalProductId(last);
  if (rest.includes("--product")) return (await import("./config.ts")).run([verb, ...rest], deps);
  if (named !== null) return config(named, rest.filter((_, i) => i !== rest.lastIndexOf(last!)));

  const box = await onServer(rest, deps);
  if (typeof box === "number") return box;
  const only = box.installed.length === 1 ? box.installed[0]!.manifest.id : null;
  if (verb === "list" || verb === "edit" || verb === "import") {
    if (only !== null) return config(only, rest);
    const id = await whichApp(box.installed, `Which app's settings?`, `${NAME} ${verb}`, deps, box.json);
    return typeof id === "number" ? id : config(id, rest);
  }
  const key = words[0];
  if (key === undefined) return failJson(box.json, `${NAME} ${verb}: which setting?\n  → ${NAME} ${verb} KEY\n  → ${NAME} customers   every setting of one app`, { caps });
  if (only !== null) return config(only, rest);
  // A setting the apps share is changed for all of them at once.
  if (verb === "set" && (SUITE_PROJECTED_KEYS as readonly string[]).includes(key)) return (await import("./suite.ts")).run(["set", ...rest], deps);
  const holders = box.installed.filter(({ manifest, env }) => env.has(key) || contractRows(manifest, []).some((r) => r.key === key));
  if (holders.length === 1) return config(holders[0]!.manifest.id, rest);
  if (holders.length === 0) return failJson(box.json, `${NAME} ${verb}: no app here has a setting called ${truncateArg(key)}.\n  → ${NAME} customers   every setting of one app`, { caps });
  const id = await whichApp(holders, `Several apps have ${key}. Which one?`, `${NAME} ${verb} ${key}`, deps, box.json);
  return typeof id === "number" ? id : config(id, rest);
}

async function whichApp(apps: readonly Installed[], message: string, command: string, deps: SettingsDeps, json: boolean): Promise<string | number> {
  const { caps } = deps;
  if (!caps.interactive || json) {
    return failJson(json, `${command}: which app? ${apps.map((a) => plainName(a.manifest.id)).join(", ")} have it.\n  → ${command} ${displayWord(apps[0]!.manifest.id)}`, {
      caps,
      extra: { apps: apps.map((a) => a.manifest.id) },
    });
  }
  const picked = await (deps.ask ?? clackAsk).select({ message, options: apps.map((a) => ({ value: a.manifest.id, label: fullName(a.manifest.id) })) });
  return cancelled(picked) ? 130 : picked;
}

/** What one engine answers under `--json`. */
async function asked(run: (args: string[]) => Promise<number>, args: string[]): Promise<Record<string, unknown> | null> {
  const [, docs] = await captureJson(() => run([...args, "--json"]), { hush: true }).catch(() => [1, []] as [number, unknown[]]);
  const doc = docs[0] as Record<string, unknown> | undefined;
  return doc?.ok === false ? null : (doc ?? null);
}

interface Row {
  label: string;
  value: string;
  /** `foxden settings <words>`, or another command, that changes it. */
  change: string[];
  ask: string;
}

/** How things are set, in five lines, and on a terminal what to change. */
async function overview(args: string[], deps: SettingsDeps): Promise<number> {
  const { caps } = deps;
  const badFlag = flagFailure(NAME, args, caps, { positionals: 0 });
  if (badFlag !== null) return badFlag;
  const box = await onServer(args, deps);
  if (typeof box === "number") return box;
  const { installed } = box;
  const quiet = { ...deps, fs: box.fs, runner: box.runner, caps: { ...caps, quiet: true, interactive: false } };
  // One after the other: a captured document is the process's one, so two at a time would mix.
  const offsite = await asked(async (a) => (await import("./offsite.ts")).run(a, quiet), []);
  const remote = installed.some((p) => p.manifest.id === ADMIN_APP_ID) ? await asked(async (a) => (await import("./console.ts")).run(a, quiet), []) : null;
  const domains = [...new Set(installed.map(currentBase).filter((d) => d !== null))];
  const mail = heldMail(installed);
  const smtp = installed.some((p) => (p.env.get("SMTP_URL") ?? "") !== "");
  const updating = installed.filter((p) => p.manifest.updater !== undefined);
  const auto = updating.filter((p) => settingOf(p.env, AUTO_UPDATE_KEY) === "1");
  const admin = installed.find((p) => p.manifest.id === ADMIN_APP_ID);
  const away = offsite?.configured === true;
  if (box.json) {
    emitJson({
      domains,
      email: { from: mail.from ?? null, sending: mail.key !== undefined || smtp },
      updates: { automatic: auto.map((p) => p.manifest.id), byHand: updating.filter((p) => !auto.includes(p)).map((p) => p.manifest.id) },
      backups: { offServer: away },
      remote: remote?.state ?? null,
      apps: installed.map((p) => ({ product: p.manifest.id, name: plainName(p.manifest.id), address: addressOf(p) })),
    });
    return 0;
  }
  const rows: Row[] = [
    { label: "Address", value: domains.join(", ") || "none", change: ["settings", "domain"], ask: "Move to another domain" },
    {
      label: "Email",
      value: mail.key !== undefined || smtp ? `sent${mail.from ? ` from ${mail.from}` : ""}` : "not set up, so nothing is sent: invitations, notices, sign-in links",
      change: ["settings", "email"],
      ask: mail.key !== undefined ? "Change where email is sent from" : "Set up email",
    },
    {
      label: "Updates",
      value: auto.length === updating.length ? "automatic" : auto.length === 0 ? "only when you run foxden update" : `automatic for ${auto.map((p) => plainName(p.manifest.id)).join(", ")}`,
      change: ["update", "--auto", auto.length === updating.length ? "off" : "on"],
      ask: auto.length === updating.length ? "Turn automatic updates off" : "Turn automatic updates on",
    },
    {
      label: "Backups",
      value: away ? "every night, with a copy somewhere else" : "every night, kept on this server only",
      change: ["backup", "offsite", ...(away ? [] : ["set"])],
      ask: away ? "Look at the copy kept somewhere else" : "Keep a copy somewhere else",
    },
  ];
  if (remote !== null) {
    rows.push({
      label: "Admin",
      value: remote?.state === "on" ? "may change this server from the browser" : remote?.state === "off" ? "may not change this server" : "may change this server, but is not answering",
      change: ["settings", "remote", remote?.state === "on" ? "off" : "on"],
      ask: remote?.state === "on" ? "Stop Admin changing this server" : "Let Admin change this server",
    });
  }
  const width = Math.max(...rows.map((r) => r.label.length)) + 3;
  help(rows.map((r) => `  ${paint(caps, r.label.padEnd(width), "dim")}${r.value}`).join("\n"), caps);
  const url = admin === undefined ? null : addressOf(admin);
  if (url !== null) help(`\n  People, sign-in, AI and the rest are in Admin: ${paint(caps, url, "url")}`, caps);
  if (!caps.interactive) return 0;
  help("", caps);
  const options: Choice[] = [
    { value: "nothing", label: "Nothing, thanks" },
    ...rows.map((r, i) => ({ value: String(i), label: r.ask })),
    { value: "app", label: "See or change one app's own settings" },
  ];
  const picked = await (deps.ask ?? clackAsk).select({ message: "What do you want to change?", options });
  if (cancelled(picked) || picked === "nothing") return 0;
  if (picked === "app") return one("edit", [], args, deps);
  const [command, ...words] = rows[Number(picked)]!.change;
  if (command === "settings") return run([...words, ...args], deps);
  if (command === "update") return (await import("./update.ts")).run([...words, "--all", ...args], deps);
  return (await import("./offsite.ts")).run([...words.slice(1), ...args], deps);
}

/** Every setting the apps share written into each that lacks it, the mail key and sender with it, and the connections
 * between them: one plan, one question, and each app that changes restarts once. */
async function sync(args: string[], deps: SettingsDeps): Promise<number> {
  const { caps } = deps;
  const command = `${NAME} sync`;
  const badFlag = flagFailure(command, args, caps, { boolean: ["--dry-run", "--force"], positionals: 0 });
  if (badFlag !== null) return badFlag;
  const box = await onServer(args, deps);
  if (typeof box === "number") return box;
  const { fs, installed, json } = box;
  const force = args.includes("--force");

  const recorded = await readSuiteRecord(fs);
  const agreed = planAdopt(recorded, suiteProducts(installed)).take.map((t) => ({ key: t.key, value: t.value }));
  const record = { ...recorded, ...Object.fromEntries(agreed.map((o) => [o.key, o.value])) };
  const shared = planSuite(record, suiteProducts(installed), { force });
  let now = withOps(installed, shared.ops);
  const held = heldMail(now);
  const mail = held.key === undefined ? new Map<string, SeedOp[]>() : emailOps(now, undefined, undefined, held);
  now = withOps(now, mail);
  const keyed = (await fs.exists(BOX_KEY_PATH)) ? (await fs.readFile(BOX_KEY_PATH)).trim() : "";
  // With no key yet a throwaway one stands in: what it derives is counted, and never written.
  const links = (key: string) => planLinks(key, linkProducts(now), { force });
  const planned = [shared.ops, mail, links(keyed || "no-box-key-yet").ops];
  const changed = installed.filter((p) => planned.some((ops) => (ops.get(p.manifest.id)?.length ?? 0) > 0));
  const kept = shared.conflicts.map((c) => `${plainName(c.product)} has its own ${c.key}, and keeps it (--force replaces it)`);
  const apps = changed.map((p) => ({ product: p.manifest.id, keys: [...new Set(planned.flatMap((ops) => (ops.get(p.manifest.id) ?? []).map((o) => o.key)))] }));
  if (changed.length === 0) {
    if (json) emitJson({ changed: false, apps, conflicts: shared.conflicts });
    else help(["  Every app has what it needs from the others.", ...(force ? [] : kept.map((k) => paint(caps, `  ${k}`, "dim")))].join("\n"), caps);
    return 0;
  }
  if (!json) {
    help(`  ${changed.map((p) => plainName(p.manifest.id)).join(", ")} ${changed.length === 1 ? "lacks" : "lack"} something the others have. Each one that changes restarts once.`, caps);
    for (const a of apps) help(paint(caps, `  ${plainName(a.product)}: ${a.keys.join(", ")}`, "dim"), caps);
    if (!force) for (const k of kept) help(paint(caps, `  ${k}`, "dim"), caps);
  }
  if (args.includes("--dry-run")) {
    if (json) emitJson({ dryRun: true, apps, conflicts: shared.conflicts });
    else note("Nothing was changed: this only looked.", "dim", caps);
    return 0;
  }
  if (!caps.yes) {
    const gate = await confirmGate({
      canAsk: caps.interactive && !json,
      ask: deps.ask ?? clackAsk,
      question: "Write them now?",
      initialValue: true,
      declined: "Nothing was changed.",
      json,
      caps,
      refusal: `${command}: this restarts ${changed.map((p) => plainName(p.manifest.id)).join(", ")}`,
      extra: { apps },
    });
    if (gate !== "go") return gate;
  }
  if (agreed.length > 0) await writeSuiteRecord(fs, agreed);
  const key = await ensureBoxKey({
    read: async (p) => ((await fs.exists(p)) ? fs.readFile(p) : null),
    write: (p, c, mode) => fs.writeFileAtomic(p, c, mode),
    mkdir: (p) => fs.mkdir(p, 0o700),
  });
  const real = [shared.ops, mail, links(key.key).ops];
  for (const p of changed) {
    const ops = real.flatMap((m) => m.get(p.manifest.id) ?? []);
    if (ops.length > 0) await seedEnv(fs, `${p.manifest.installDir}/.env`, ops);
  }
  try {
    await recreateAll(box.runner, fs, changed.map((p) => p.manifest));
  } catch (err) {
    return failJson(json, `${command}: ${(err as Error).message}.\n  → ${command}   run it again: what is written stays`, { caps, code: 1, extra: { changed: true, apps } });
  }
  if (json) emitJson({ changed: true, apps, conflicts: shared.conflicts });
  else help("  Done.", caps);
  return 0;
}

/** `installed` as it reads once `ops` are written. */
function withOps(installed: readonly Installed[], ops: ReadonlyMap<string, readonly SeedOp[]>): Installed[] {
  return installed.map((p) => {
    const mine = ops.get(p.manifest.id);
    return mine === undefined ? p : { ...p, env: new Map([...p.env, ...mine.map((o) => [o.key, o.value] as [string, string])]) };
  });
}
