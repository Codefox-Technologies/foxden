/**
 * Every word foxden answers to, once. `foxden help`, tab completion, the agent guide and the docs portal's command page
 * are all drawn from here.
 *
 * Thirteen words, each one a person would guess, in the order they need them. A command on its own shows how things
 * are and, on a terminal, offers what can be done; an app is a plain word after it (`foxden logs customers`).
 *
 * `OLD_WORDS` is every word foxden had earlier. Each still runs exactly as it did, for the scripts, deploy
 * workflows and the control service that type it, and is never shown.
 */
import { wrap } from "./term/render.ts";

/** How a command takes the app named after it: with words of its own behind it (`logs customers worker`), or alone.
 * `install`, `update` and `settings` read their own words. */
type TakesApp = "one" | "only";

export interface Command {
  word: string;
  group: "apps" | "server";
  /** What may follow the word, as help prints it. */
  takes?: string;
  /** One line, in the words of somebody who has never used it. */
  line: string;
  /** It works on a server: this machine, the saved one, or the one named. */
  onServer?: true;
  /** Runs on this computer whatever server is saved: the saved one is never added to its words. */
  local?: true;
  app?: TakesApp;
  /** Its own second words. */
  subcommands?: readonly string[];
  /** Words with which it is about this computer or only looks something up, and needs no server. */
  anywhere?: readonly string[];
}

export const COMMANDS: readonly Command[] = [
  { word: "install", group: "apps", takes: "[app]", line: "install Foxden, or add an app", onServer: true, anywhere: ["--list", "--answers", "--template"] },
  { word: "status", group: "apps", takes: "[app]", line: "is everything running, backed up and up to date?", onServer: true, app: "only" },
  { word: "update", group: "apps", takes: "[app]", line: "get the newest version of everything", onServer: true, anywhere: ["foxden"] },
  {
    word: "backup",
    group: "apps",
    line: "back up now, see the last ones, or put one back",
    onServer: true,
    subcommands: ["now", "list", "check", "restore", "offsite"],
  },
  {
    word: "settings",
    group: "apps",
    takes: "[app]",
    line: "the address, email and every other setting",
    onServer: true,
    subcommands: ["domain", "email", "set", "get", "unset", "list", "edit", "import", "about", "sync", "remote"],
    anywhere: ["about"],
  },
  { word: "logs", group: "apps", takes: "[app]", line: "what an app is saying, and its errors", onServer: true, app: "one" },
  { word: "restart", group: "apps", takes: "[app]", line: "start an app again", onServer: true, app: "one" },
  { word: "admin", group: "server", line: "Admin's address, and the link that signs the owner in", onServer: true },
  {
    word: "server",
    group: "server",
    line: "which server this works on: add one, switch, rent one",
    local: true,
    subcommands: ["list", "add", "use", "forget", "rent", "delete"],
  },
  {
    word: "assistant",
    group: "server",
    line: "let Claude or another assistant use your apps",
    subcommands: ["add", "status", "remove"],
  },
  { word: "support", group: "server", line: "one file that says what is wrong, to send for help", onServer: true, app: "only" },
];

export interface OldWord {
  /** What it is called now. */
  now: string;
  /** Second words that did not move: they keep their name and their own `--help`. */
  keeps?: readonly string[];
  onServer?: true;
  local?: true;
}

export const OLD_WORDS: Readonly<Record<string, OldWord>> = {
  init: { now: "install", onServer: true },
  list: { now: "install --list" },
  env: { now: "install --answers", local: true },
  checkup: { now: "status", onServer: true },
  doctor: { now: "status --full", onServer: true },
  restore: { now: "backup restore", onServer: true },
  config: { now: "settings", onServer: true },
  suite: { now: "settings", keeps: ["join", "leave"], onServer: true },
  link: { now: "settings sync", onServer: true },
  services: { now: "settings" },
  domain: { now: "settings domain", onServer: true },
  email: { now: "settings email", onServer: true },
  console: { now: "settings remote", onServer: true },
  db: { now: "update --database", onServer: true },
  "self-update": { now: "update foxden", local: true },
  "support-bundle": { now: "support", onServer: true },
  connect: { now: "server add", local: true },
  use: { now: "server use", local: true },
  disconnect: { now: "server forget", local: true },
  cloud: { now: "server rent", local: true },
  mcp: { now: "assistant" },
  try: { now: "", local: true },
  login: { now: "", local: true },
  logout: { now: "", local: true },
  completion: { now: "", local: true },
  version: { now: "--version", local: true },
};

/** An old command's second word that runs another old command: `connect use`, `connect forget`. */
export const OLD_VERBS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  connect: { use: "use", forget: "disconnect" },
};

/** The facts of a word, new or old. */
export function facts(word: string): Pick<Command, "onServer" | "local" | "app" | "anywhere"> | null {
  return COMMANDS.find((c) => c.word === word) ?? (Object.hasOwn(OLD_WORDS, word) ? OLD_WORDS[word]! : null);
}

/** `help`'s column: the longest command as a person types it, and three spaces. */
const COLUMN = 24;

const row = (left: string, right: string): string => `  ${left.padEnd(COLUMN)}${right}`;

/** `foxden help`: one screen, no paging. `apps` are the words an app goes by. */
export function helpText(version: string, apps: readonly string[]): string {
  const block = (group: Command["group"]): string[] =>
    COMMANDS.filter((c) => c.group === group).map((c) => row(`foxden ${c.word}${c.takes ? ` ${c.takes}` : ""}`, c.line));
  return [
    `Foxden ${version}: your company's apps, on your own server. https://codefox.ai`,
    "",
    row("foxden", "start here: install, or see how your server is doing"),
    "",
    "Your apps",
    ...block("apps"),
    "",
    "Your server, and help",
    ...block("server"),
    row("foxden help [command]", "more about one command"),
    "",
    ...wrap(`An app goes by its plain name: ${apps.join(", ")}.`, 78, 0).map((l) => `  ${l}`),
    "  For scripts, assistants and every option: foxden help options",
  ].join("\n");
}
