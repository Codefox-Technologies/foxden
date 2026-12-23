import type { Page } from "playwright";
import type { ChatMessage, JoinModule } from "./join/types.js";
import { sleep } from "./async.js";
import { BRAND_HANDLE } from "../brand.js";

/**
 * "arctic" and "recall" work on every install: chat habits outlive a rename. Matched only at the start of a
 * line, so "let's recall what we discussed" does not fire.
 */
const ALIASES = ["arctic", "recall"];

/**
 * The install's handle and aliases, plus a tenant's own handle and product name, so "@acmemeet help" and
 * "@acme meet help" both work.
 */
function triggerFor(extra: readonly string[]): RegExp {
  const words = [...new Set([BRAND_HANDLE, ...ALIASES, ...extra.map((w) => w.trim().toLowerCase())])]
    .filter(Boolean)
    .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+"))
    .join("|");
  // `(?!\w)`, not `\b`: a word boundary needs the handle to end in a word character, and "a.c+" does not.
  return new RegExp(
    `^\\s*(?:@(?:${words})|hey[,\\s]+(?:${words}))(?!\\w)[,:]?\\s*(\\w+)?\\s*(.*)$`,
    "i",
  );
}

const TRIGGER = triggerFor([]);
const tenantTriggers = new Map<string, RegExp>();

export interface ParsedCommand {
  command: string;
  arg: string;
}

/** No command means "help"; null when the line is not a trigger. `extra` adds the tenant's words. */
export function parseArcticCommand(line: string, extra: readonly string[] = []): ParsedCommand | null {
  let trigger = TRIGGER;
  if (extra.length > 0) {
    const key = extra.join("\n");
    trigger = tenantTriggers.get(key) ?? triggerFor(extra);
    tenantTriggers.set(key, trigger);
  }
  const match = trigger.exec(line);
  if (!match) return null;
  return { command: (match[1] || "help").toLowerCase(), arg: (match[2] || "").trim() };
}

/** "rejoin" and "app" both go to the app; "rejoin" also leaves the call once the app confirms the new dispatch. */
export type CommandKind =
  | "help"
  | "leave"
  | "rejoin"
  | "link"
  | "record-start"
  | "record-stop"
  | "record-status"
  | "app"
  | "beat"
  | "unknown";

/**
 * Verbs that exist only when their flag is on. Off, the word is "unknown" like any typo, so a call cannot
 * discover it. On, it is still never advertised.
 */
export interface CommandGates {
  beat?: boolean;
}

const LEAVE_COMMANDS = new Set(["leave", "bye", "end", "getout"]);
const REJOIN_COMMANDS = new Set(["rejoin", "restart", "reconnect"]);
const LINK_COMMANDS = new Set(["link", "transcript"]);
const APP_COMMANDS = new Set(["summarize", "actions", "ask", "note"]);
const RECORDING_ARG = /^rec(?:ord(?:ing)?)?\b/i;

/**
 * The parser takes one word, so "get out" arrives as command "get" and arg "out". Anything that starts with
 * "get out" leaves.
 */
export function classifyCommand(command: string, arg: string = "", gates: CommandGates = {}): CommandKind {
  if (command === "help") return "help";
  // `stop` alone means leave; it stops the recording only when the arg names the recording. Leading punctuation
  // is stripped, or "@arctic stop, recording" would make the bot leave.
  const argWord = arg.trim().replace(/^[\s:,.;!?-]+/, "");
  if ((command === "start" || command === "resume") && (RECORDING_ARG.test(argWord) || command === "resume")) {
    return "record-start";
  }
  if ((command === "stop" || command === "pause") && (RECORDING_ARG.test(argWord) || command === "pause")) {
    return "record-stop";
  }
  if (command === "record" || command === "recording") {
    // Word-boundary anchors, so `record stopping now` does not match.
    const sub = argWord.toLowerCase();
    if (/^(start|resume)\b/.test(sub)) return "record-start";
    if (/^(stop|pause)\b/.test(sub)) return "record-stop";
    return "record-status";
  }
  if (LEAVE_COMMANDS.has(command) || command === "stop") return "leave";
  if (REJOIN_COMMANDS.has(command)) return "rejoin";
  if (command === "get" && /^out\b/i.test(arg.trim())) return "leave";
  if (LINK_COMMANDS.has(command)) return "link";
  if (APP_COMMANDS.has(command)) return "app";
  // Last, and only when its flag is open (CommandGates).
  if (gates.beat && command === "beat") return "beat";
  return "unknown";
}

/**
 * The trust boundary between the model and the worker. Anything it invents becomes "help"; "app", "beat" and
 * "unknown" are unreachable on purpose, so the agent can neither loop back to the app nor reach a gated verb.
 */
export function agentActionKind(action: string | undefined): CommandKind {
  switch (action) {
    case "leave":
    case "rejoin":
    case "link":
    case "record-start":
    case "record-stop":
    case "record-status":
      return action;
    case "help":
      return "help";
    default:
      // "none" included: the agent's words are the whole answer.
      return "unknown";
  }
}

export interface BeatVerbOptions {
  /** Off: the verb never fires and never answers. */
  enabled: boolean;
  /** True only when the page accepted it. */
  fireBeat: (kind: "join" | "sting") => Promise<boolean>;
}

export interface BeatVerb {
  readonly enabled: boolean;
  /** Never throws. */
  run(): Promise<string>;
}

/**
 * The page decides whether a beat can run, so there is no second lockout here. Fires a sting, the kind the
 * timer plays.
 */
export function createBeatVerb(opts: BeatVerbOptions): BeatVerb {
  let inFlight = false;
  const unavailable = "I couldn't replay the tile's motion: it may still be loading or already playing.";
  return {
    enabled: opts.enabled,
    async run(): Promise<string> {
      // classifyCommand holds the same gate; this stops a later call site skipping it.
      if (!opts.enabled) return "";
      // A second chat line must not race the first page call.
      if (inFlight) return unavailable;
      inFlight = true;
      let accepted = false;
      try {
        accepted = await opts.fireBeat("sting");
      } catch {
        /* A dead page reads as any other decline. */
      } finally {
        inFlight = false;
      }
      if (!accepted) return unavailable;
      return "Replaying the tile's motion.";
    },
  };
}

/**
 * Both levels are named, so "private" does not read as noise. The words are the audience's ("internal"), not
 * the stored value. The middle rung says "restricted", never "admins only": guests in the call read this, and
 * who the recording went to is more than the host chose to share.
 */
export function linkReply(
  url: string,
  visibility?: "org" | "admins" | "private",
): string {
  const note =
    visibility === "private"
      ? "private: only you can open it"
      : visibility === "admins"
        ? "restricted: you and your managers can open it"
        : "internal: anyone at your organization can open it";
  return `Transcript + recording: ${url} (${note})`;
}

export interface ChatCommandLoopOptions {
  page: Page;
  mod: JoinModule;
  signal: AbortSignal;
  runCommand: (command: string, arg: string) => Promise<string>;
  triggerWords?: readonly string[];
  /** Never gets command lines or the bot's own. Must not throw and must not block the poll. */
  onChat?: (msg: ChatMessage) => void;
}

/**
 * Runs beside transcription and auto-leave: a crashed poll here must never end the call. It logs that it is
 * polling about every 60s, so a log can tell "no commands" from a dead loop.
 */
export async function runChatCommandLoop(opts: ChatCommandLoopOptions): Promise<void> {
  const { page, mod, signal, runCommand, onChat, triggerWords = [] } = opts;
  if (!mod.readChat || !mod.sendChat) return;

  console.log("[chatCommands] loop started, polling every 2s");
  let polls = 0;
  const HEARTBEAT_EVERY = 30;

  while (!signal.aborted) {
    polls++;
    if (polls % HEARTBEAT_EVERY === 0) {
      console.log(`[chatCommands] alive (${polls} polls, ~${polls * 2}s)`);
    }
    const messages = await mod.readChat(page).catch((err) => {
      console.warn("[chatCommands] readChat threw:", err instanceof Error ? err.message : err);
      return [];
    });
    if (messages.length > 0) {
      console.log(
        // Counts and lengths only: chat is meeting content, and container logs are read by people who were not in the
        // meeting.
        `[chatCommands] readChat surfaced ${messages.length} new line(s), lengths ` +
          messages.map((m) => m.text.length).join(", ")
      );
    }
    for (const msg of messages) {
      if (signal.aborted) return;
      const parsed = parseArcticCommand(msg.text, triggerWords);
      if (!parsed) {
        onChat?.(msg);
        continue;
      }
      console.log(`[chatCommands] trigger fired: command="${parsed.command}" arg="${parsed.arg}"`);
      const reply = await runCommand(parsed.command, parsed.arg).catch(
        (err) => `Sorry, that didn't work (${err instanceof Error ? err.message : "error"}).`
      );
      if (reply) {
        // Log failed replies, or a broken chat panel looks like the bot ignoring commands.
        const sent = await mod.sendChat(page, reply).catch(() => false);
        if (sent) console.log(`[chatCommands] reply sent for "${parsed.command}"`);
        else console.warn(`[chatCommands] reply to "${parsed.command}" not delivered`);
      }
    }
    await sleep(2000, signal);
  }
  console.log(`[chatCommands] loop exiting (aborted, ${polls} polls total)`);
}
