/**
 * `foxden server`: which server foxden works on, from a computer that is not one. Saved once
 * (`~/.config/foxden/connection.json`), and every command after that works there. Adding one is `connect.ts`, renting and
 * giving one back `cloud.ts`; switching and forgetting only change that file, never the server. The old words `use` and
 * `disconnect` come here too, with the documents they always printed.
 */
import { hostname as osHostname } from "node:os";
import { wordsAt } from "../app-words.ts";
import { cloudDir, listServers } from "../cloud/workspace.ts";
import { clearConnection, forgetBox, readBoxes, savedAge, splitBox, useBox, type SavedBoxes } from "../connection.ts";
import { withDetectedBox } from "../local-box.ts";
import { RealFs, type FsPort } from "../ports/fs.ts";
import { splitTarget } from "../target.ts";
import { cancelled, clackAsk, type Ask, type Choice } from "../term/ask.ts";
import type { Capabilities, Env } from "../term/capabilities.ts";
import { emitJson, failJson, help, note } from "../term/json.ts";
import { paint, symbol } from "../term/render.ts";
import { emitHelp, flagFailure, GLOBAL_FLAGS, truncateArg, wantsHelp, wantsJson } from "../term/usage.ts";
import { localIsServer } from "./laptop.ts";

const HELP = [
  "foxden server: usage: foxden server [add <address> | use <name> | forget <name> | rent | delete <name>]",
  "",
  "foxden can look after a server from your own computer. Say which server once, and every command after that works there; the first line of each says so. On the server itself there is nothing to set.",
  "",
  "  foxden server                  which server is in use, and the others you saved",
  "  foxden server add 203.0.113.7  a server you have: save it, and use it",
  "  foxden server use <name>       use another one you saved",
  "  foxden server forget <name>    take one off the list (--all: every one); nothing on the server changes",
  "  foxden server rent             rent a new one in your own cloud account, and use it",
  "  foxden server rent --list      the clouds, their places, sizes and prices",
  "  foxden server delete <name>    give back a server you rented: it and everything on it are gone",
  "",
  "  foxden status --server <name>  another server, for one command",
  "",
  "Options",
  "  add      foxden server add --help",
  "  rent     foxden server rent --help",
  "  use, forget, or on its own: --json",
].join("\n");

export interface ServerDeps {
  caps: Capabilities;
  env: Env;
  fs?: FsPort;
  ask?: Ask;
  now?: () => Date;
}

export async function run(args: string[], deps: ServerDeps): Promise<number> {
  const { caps, env } = deps;
  const at = wordsAt(args, new Set([...GLOBAL_FLAGS.valued, "--name", "--identity", "--jump"]))[0];
  const verb = at === undefined ? undefined : args[at];
  const rest = at === undefined ? args : [...args.slice(0, at), ...args.slice(at + 1)];
  if (wantsHelp(args) && !["add", "connect", "rent", "delete"].includes(verb ?? "")) return emitHelp(args, "server", HELP, caps);
  switch (verb) {
    case undefined:
    case "list":
      return show(rest, deps, verb === undefined);
    case "add":
    case "connect":
      return (await import("./connect.ts")).run(rest, { caps, env });
    case "use":
    case "switch":
      return use(rest, deps);
    case "forget":
    case "remove":
      return forget(rest, deps);
    case "rent":
      return (await import("./cloud.ts")).run(rest.includes("--list") ? ["providers", ...rest.filter((a) => a !== "--list")] : rest, { caps, env });
    case "delete":
      return (await import("./cloud.ts")).run(["destroy", ...rest], { caps, env });
    default:
      // `foxden server root@203.0.113.7`: an address on its own can only mean one thing.
      if (/[@.:]/.test(verb)) return (await import("./connect.ts")).run(args, { caps, env });
      return failJson(wantsJson(args), `foxden server: "${truncateArg(verb)}" is not something it does.\n  → foxden server --help`, { caps });
  }
}

/** The saved servers and the rented ones; on a terminal, then what to do about them. */
async function show(args: string[], deps: ServerDeps, offers: boolean): Promise<number> {
  const { caps } = deps;
  const badFlag = flagFailure("foxden server", args, caps, { positionals: 0 });
  if (badFlag !== null) return badFlag;
  const fs = deps.fs ?? new RealFs();
  const env = await withDetectedBox(deps.env, caps.platform, fs);
  const here = localIsServer(caps.platform, env);
  const saved = await readBoxes(fs, env, caps);
  const dir = cloudDir(env);
  const rented = dir === null ? [] : (await listServers(fs, dir)).filter((s) => s.status !== "destroyed");
  if (wantsJson(args)) {
    emitJson({
      here,
      active: saved.active,
      servers: saved.boxes.map((b) => ({ name: b.name, host: b.host, active: b.name === saved.active, savedAt: b.connectedAt || null })),
      rented: rented.map((s) => ({ name: s.name, provider: s.provider, status: s.status })),
    });
    return 0;
  }
  if (saved.boxes.length === 0) {
    help(here ? `  This is the server (${osHostname()}). foxden works on it directly.` : "  No server yet: foxden does not know which one to work on.", caps);
  } else {
    const now = (deps.now ?? (() => new Date()))();
    const width = Math.max(...saved.boxes.map((b) => b.name.length)) + 3;
    help(saved.boxes.map((b) => `  ${b.name.padEnd(width)}${b.host}   ${b.name === saved.active ? paint(caps, "in use", "ok") : paint(caps, `added ${savedAge(b.connectedAt, now).words}`, "dim")}`).join("\n"), caps);
  }
  if (rented.length > 0) help(paint(caps, `  Rented with foxden: ${rented.map((s) => s.name).join(", ")}`, "dim"), caps);
  if (!offers || !caps.interactive || here) return 0;

  const others = saved.boxes.filter((b) => b.name !== saved.active);
  const options: Choice[] = [
    ...(saved.boxes.length > 0 ? [{ value: "nothing", label: "Nothing, thanks" }] : []),
    ...others.map((b) => ({ value: `use:${b.name}`, label: `Use ${b.name}`, hint: b.host })),
    { value: "add", label: saved.boxes.length === 0 ? "Add a server I have" : "Add another server" },
    { value: "rent", label: "Rent a new one", hint: "in your own cloud account" },
  ];
  help("", caps);
  const picked = await (deps.ask ?? clackAsk).select({ message: "What do you want to do?", options });
  if (cancelled(picked) || picked === "nothing") return 0;
  note("", undefined, caps);
  if (picked.startsWith("use:")) return use([picked.slice(4)], deps);
  if (picked === "add") return (await import("./connect.ts")).run([], { caps, env });
  return (await import("./cloud.ts")).run([], { caps, env });
}

/** The saved server a command is about: a word, or `--server <name>`. `--host` is an address for one command, so with it
 * the wrong server would be switched to or forgotten: refused. */
function namedIn(command: string, args: string[], caps: Capabilities, flags: readonly string[] = []): { name: string | undefined } | number {
  const { box, rest } = splitBox(args);
  const badFlag = flagFailure(command, rest, caps, { positionals: 1, boolean: flags });
  if (badFlag !== null) return badFlag;
  const word = rest[wordsAt(rest)[0] ?? -1];
  if (splitTarget(rest).host !== undefined || (word !== undefined && box !== undefined && word !== box)) {
    return failJson(wantsJson(args), `${command}: name one saved server.\n  → foxden server   the ones that are saved`, { caps });
  }
  return { name: word ?? box };
}

function notSaved(command: string, name: string, saved: SavedBoxes, args: string[], caps: Capabilities): number {
  const names = saved.boxes.map((b) => b.name).join(", ");
  return failJson(wantsJson(args), `${command}: there is no saved server "${truncateArg(name)}"${names === "" ? ", and no other" : `; there is ${names}`}.\n  → foxden server add <address>`, { caps });
}

/** Which one of several, asked of a person who named none. */
async function askWhich(message: string, saved: SavedBoxes, ask: Ask): Promise<string | null> {
  const picked = await ask.select({ message, options: saved.boxes.map((b) => ({ value: b.name, label: b.name, hint: `${b.host}${b.name === saved.active ? ", in use" : ""}` })), maxItems: 12 });
  return cancelled(picked) ? null : picked;
}

/** `foxden server use [name]`: works there from now on. Nothing is reached. */
async function use(args: string[], deps: ServerDeps): Promise<number> {
  const { caps, env } = deps;
  const named = namedIn("foxden server use", args, caps);
  if (typeof named === "number") return named;
  const fs = deps.fs ?? new RealFs();
  const saved = await readBoxes(fs, env, caps);
  let { name } = named;
  if (name === undefined) {
    if (wantsJson(args)) {
      emitJson({ active: saved.active, boxes: saved.boxes.map((b) => ({ name: b.name, host: b.host, identity: b.identity ?? null, connectedAt: b.connectedAt || null, active: b.name === saved.active })) });
      return 0;
    }
    if (!caps.interactive || saved.boxes.length === 0) return show(args, deps, false);
    const picked = await askWhich("Which server should foxden work on?", saved, deps.ask ?? clackAsk);
    if (picked === null) return 130;
    name = picked;
  }
  const now = await useBox(fs, env, caps, name);
  if (now === null) return notSaved("foxden server use", name, saved, args, caps);
  if (wantsJson(args)) emitJson({ active: now.name, host: now.host });
  else note(`${paint(caps, symbol(caps, "ok"), "ok")} foxden works on ${paint(caps, now.name, "heading")} now (${now.host}).`, undefined, caps);
  return 0;
}

/** `foxden server forget [name] [--all]`: off this computer's list. The server, and the way in to it, stay as they are. */
async function forget(args: string[], deps: ServerDeps): Promise<number> {
  const { caps, env } = deps;
  const command = "foxden server forget";
  const named = namedIn(command, args, caps, ["--all"]);
  if (typeof named === "number") return named;
  const json = wantsJson(args);
  const fs = deps.fs ?? new RealFs();
  const saved = await readBoxes(fs, env, caps);
  const ok = paint(caps, symbol(caps, "ok"), "ok");
  if (args.includes("--all")) {
    if (named.name !== undefined) return failJson(json, `${command}: --all is every server, and "${truncateArg(named.name)}" is one. Say either.`, { caps });
    await clearConnection(fs, env);
    if (json) emitJson({ connected: false, was: saved.boxes.find((b) => b.name === saved.active)?.host ?? null, forgot: saved.boxes.map((b) => b.name) });
    else note(saved.boxes.length === 0 ? "No server is saved." : `${ok} Forgot ${saved.boxes.map((b) => b.name).join(", ")}. Nothing on them changed.`, undefined, caps);
    return 0;
  }
  let { name } = named;
  if (name === undefined && caps.interactive && !json && saved.boxes.length > 1) {
    const picked = await askWhich("Which one should it forget?", saved, deps.ask ?? clackAsk);
    if (picked === null) return 130;
    name = picked;
  }
  const { forgot, left } = await forgetBox(fs, env, caps, name);
  if (forgot === null && name !== undefined) return notSaved(command, name, saved, args, caps);
  if (json) {
    emitJson({ connected: left.active !== null, was: forgot?.host ?? null, forgot: forgot?.name ?? null });
    return 0;
  }
  const others = left.boxes.map((b) => b.name).join(", ");
  if (forgot === null) note(`No server is in use${others === "" ? ", and none is saved" : ""}.`, undefined, caps);
  else note(`${ok} Forgot ${forgot.name} (${forgot.host}). Nothing on it changed.${left.active === null ? "" : ` foxden works on ${left.active}.`}`, undefined, caps);
  if (left.active === null && others !== "") note(`  → foxden server use <name>   there is ${others}`, undefined, caps);
  return 0;
}
