/**
 * Bare `foxden`: how the server is doing, and what can be done about it, for somebody who knows no command. With
 * nothing installed it is the installer. Every row runs one of the commands `foxden help` lists, so nothing here is a
 * second way of doing anything.
 */
import { displayWord } from "../catalog.ts";
import { foxBeside, foxMicroBlock } from "../fox/index.ts";
import { lookAt, type AppLook } from "../overview.ts";
import { resolveTarget, splitTarget } from "../target.ts";
import { cancelled, clackAsk, type Ask, type Choice } from "../term/ask.ts";
import { themeOf } from "../term/theme.ts";
import type { Capabilities, Env } from "../term/capabilities.ts";
import { ago, sentenceList } from "../term/format.ts";
import { help } from "../term/json.ts";
import { statusLine } from "../term/live.ts";
import { asciify, paint, symbol } from "../term/render.ts";
import { VERSION } from "../version.ts";
import { appsOf, stoppedRun } from "./init/state.ts";
import { localIsServer } from "./laptop.ts";

export interface HomeDeps {
  caps: Capabilities;
  env: Env;
  dispatch: (words: string[]) => Promise<number>;
  ask?: Ask;
  look?: () => Promise<Look>;
}

interface Look {
  apps: AppLook[];
  /** The apps of an install that stopped part way, by their plain names; empty when there is none. */
  unfinished: string[];
}

/** A backup older than this did not run last night. */
const STALE_BACKUP_MS = 48 * 3_600_000;

/** The commands after which how things are has changed. */
const CHANGES = new Set(["update", "restart", "backup"]);

export async function run(args: string[], deps: HomeDeps): Promise<number> {
  const { caps, env, dispatch } = deps;
  const { host } = splitTarget(args);
  if (host === undefined && !localIsServer(caps.platform, env)) return dispatch(["install", ...args]);
  const look = deps.look ?? (async () => {
    const target = resolveTarget(args, env, caps.platform);
    (await import("../elevate.ts")).currentElevation()?.throughout();
    const [apps, stopped] = await Promise.all([lookAt(target), stoppedRun(target.fs)]);
    return { apps, unfinished: stopped === null ? [] : appsOf(stopped) };
  });
  let { apps, unfinished } = await watched(caps, look);
  if (apps.length === 0) return dispatch(["install", ...args]);

  help(homeText(caps, apps, host ?? null, foxMicroBlock(caps, themeOf(args, env), null), unfinished), caps);

  const ask = deps.ask ?? clackAsk;
  for (let first = true; ; first = false) {
    const sick = apps.find((a) => a.state === "down");
    const picked = await ask.select({
      message: first ? "What do you want to do?" : "Anything else?",
      options: rows(sick, unfinished.length > 0),
      initialValue: unfinished.length > 0 ? "install" : sick ? "sick" : "nothing",
    });
    if (cancelled(picked) || picked === "nothing") return 0;
    const words = picked === "sick" ? ["status", displayWord(sick!.id)] : [picked];
    help("", caps);
    // An install ends by saying what comes next: nothing is asked under it.
    if (picked === "install") return dispatch([...words, ...args]);
    await dispatch([...words, ...args]);
    help("", caps);
    if (CHANGES.has(picked)) ({ apps, unfinished } = await watched(caps, look));
  }
}

function rows(sick: AppLook | undefined, unfinished: boolean): Choice[] {
  return [
    ...(unfinished ? [{ value: "install", label: "Finish the install", hint: "it goes on from where it stopped" }] : []),
    ...(sick ? [{ value: "sick", label: `Find out what is wrong with ${sick.name}`, recommended: true }] : []),
    { value: "nothing", label: "Nothing, thanks" },
    { value: "admin", label: "Sign in to Admin", hint: "people, sign-in, AI and settings, in your browser" },
    ...(unfinished ? [] : [{ value: "install", label: "Add an app" }]),
    { value: "update", label: "Update", hint: "the newest version of everything" },
    { value: "backup", label: "Back up", hint: "now, or put one back" },
    { value: "settings", label: "Change a setting", hint: "the address, email" },
    { value: "status", label: "Check everything", hint: "a closer look than the lines above" },
    { value: "logs", label: "See what an app is saying" },
    { value: "restart", label: "Restart an app" },
    { value: "support", label: "Get help", hint: "one file that says what is wrong, to send" },
  ];
}

/** How things are, in a few lines: one sentence beside the fox, then where each app is. */
export function homeText(caps: Capabilities, apps: readonly AppLook[], host: string | null, fox = "", unfinished: readonly string[] = []): string {
  const width = Math.max(...apps.map((a) => a.name.length)) + 3;
  const said = [`${paint(caps, "Foxden", "heading")} ${paint(caps, `${VERSION}${host === null ? "" : ` on ${host}`}`, "dim")}`, verdict(caps, apps, unfinished)];
  return asciify(
    caps,
    [
      "",
      ...foxBeside(fox, said),
      "",
      ...apps.map((a) => {
        const state = a.state === "running" ? "" : a.state === "starting" ? paint(caps, "   starting", "warn") : paint(caps, "   not running", "error");
        return `  ${a.name.padEnd(width)}${a.address === null ? "" : paint(caps, a.address, "url")}${state}`;
      }),
      "",
    ].join("\n"),
  );
}

/** One sentence for the whole server. */
export function verdict(caps: Capabilities, apps: readonly AppLook[], unfinished: readonly string[] = []): string {
  if (unfinished.length > 0) return paint(caps, `${symbol(caps, "warn")} The install of ${sentenceList(unfinished)} is not finished.`, "warn");
  const down = apps.filter((a) => a.state === "down").map((a) => a.name);
  const starting = apps.filter((a) => a.state === "starting").map((a) => a.name);
  if (down.length > 0) return paint(caps, `${symbol(caps, "fail")} ${sentenceList(down)} ${down.length === 1 ? "is" : "are"} not running.`, "error");
  if (starting.length > 0) return paint(caps, `${symbol(caps, "warn")} ${sentenceList(starting)} ${starting.length === 1 ? "is" : "are"} still starting.`, "warn");
  const never = apps.filter((a) => a.backupAgeMs === null);
  const oldest = Math.max(...apps.map((a) => a.backupAgeMs ?? 0));
  const backup =
    never.length === apps.length
      ? "The first backup runs tonight."
      : never.length > 0
        ? `${sentenceList(never.map((a) => a.name))} ${never.length === 1 ? "has" : "have"} no backup yet.`
        : `Last backup ${ago(oldest)}.`;
  const well = `${paint(caps, `${symbol(caps, "ok")} Everything is running.`, "ok")}`;
  return `${well} ${never.length === 0 && oldest > STALE_BACKUP_MS ? paint(caps, backup, "warn") : backup}`;
}

async function watched(caps: Capabilities, look: () => Promise<Look>): Promise<Look> {
  const pulse = statusLine(caps, "looking at your apps", {});
  try {
    return await look();
  } finally {
    pulse.stop();
  }
}
