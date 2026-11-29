import type { Page } from "playwright";
import type { ChatMessage, JoinModule } from "./join/types.js";
import { sleep } from "./async.js";
import { BRAND_HANDLE } from "../brand.js";

/**
 * Canonical in-meeting commands use "@<brand handle>" or "hey <brand handle>"
 * — "@arctic" on a default install. "arctic" and "recall" stay accepted on
 * every install: a renamed deployment gains its own word without breaking the
 * chat snippets and habits already in the wild — which is also why the former
 * Recall forms survived the Arctic rename.
 *
 * Anchoring (rather than matching anywhere in the message) keeps ordinary
 * sentences such as "let's recall what we discussed" from misfiring.
 */
const ALIASES = ["arctic", "recall"];

/**
 * The trigger for a set of extra words on top of the install's handle and the
 * aliases. A tenant-branded dispatch passes its own handle and product name
 * ("acmemeet", "Acme meet"), so both "@acmemeet help" and "@acme meet help" work
 * in that call. Whitespace inside a word matches any run of whitespace.
 */
function triggerFor(extra: readonly string[]): RegExp {
  const words = [...new Set([BRAND_HANDLE, ...ALIASES, ...extra.map((w) => w.trim().toLowerCase())])]
    .filter(Boolean)
    .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+"))
    .join("|");
  // `(?!\w)` rather than `\b`: a word boundary needs the handle to END in a word
  // character, so a handle like "a.c+" would never match the space after it. This
  // form means the same thing for "arctic" and keeps working for any handle.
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

/**
 * Pure parse: no command defaults to "help". Returns null when the line isn't
 * a trigger at all. `extra` adds this dispatch's tenant words (see triggerFor).
 */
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

/**
 * How a command should be handled, independent of any I/O — kept pure and tested here.
 *  - "rejoin" and "app" both round-trip through the app; the difference is that
 *    "rejoin" additionally leaves the current call once the app has confirmed the
 *    fresh dispatch (see handleChatCommand in real.ts).
 */
export type CommandKind =
  | "help"
  | "leave"
  | "rejoin"
  | "link"
  | "record-start"
  | "record-stop"
  | "record-status"
  | "app"
  | "raise"
  | "beat"
  | "unknown";

/**
 * Verbs that only exist when their flag is on. A closed gate is not a refusal:
 * the word classifies as "unknown" and answers exactly like any other typo, so
 * a call can't discover a verb this box hasn't enabled.
 *
 * An OPEN gate is not an advertisement either — it makes the verb dispatchable
 * and nothing more. What the bot lists is decided in chatGreeting.ts and never
 * consults this (see UNADVERTISED_VERBS there).
 */
export interface CommandGates {
  /** The camera-beat debug verb — config.cameraChatBeatEnabled. */
  beat?: boolean;
}

const LEAVE_COMMANDS = new Set(["leave", "bye", "end", "getout"]);
const REJOIN_COMMANDS = new Set(["rejoin", "restart", "reconnect"]);
const LINK_COMMANDS = new Set(["link", "transcript"]);
/** Commands the worker can't answer itself — it asks the app, which owns the transcript + AI. */
const APP_COMMANDS = new Set(["summarize", "actions", "ask", "note"]);
/**
 * "What should we know before we start" — answered by the app from Linear and
 * CI, not from the transcript (lib/raise.ts). Its own kind rather than an
 * APP_COMMANDS entry because the agent can name it: the agent path has no user
 * command word to forward, so the kind carries the verb instead.
 */
const RAISE_COMMANDS = new Set(["raise", "flag", "brief"]);
/** True when the argument is talking about the recording (`rec` / `record` / `recording`). */
const RECORDING_ARG = /^rec(?:ord(?:ing)?)?\b/i;

/**
 * The parser captures a single `\w+` as the command, so the two-word "get out"
 * arrives here as command="get" arg="out"; classify recognises both that pair
 * and the concatenated "getout" so users can type either. Same shape for
 * "get lost" / "get out of here" — anything that starts with "get out" leaves.
 * Kept in the classifier (not the parser) so the parser stays a dumb regex.
 */
export function classifyCommand(command: string, arg: string = "", gates: CommandGates = {}): CommandKind {
  if (command === "help") return "help";
  // Recording control. `stop` alone still means leave (legacy) — recording-stop
  // ONLY fires when the arg names the recording, so users typing "@arctic stop"
  // to exit the call keep the same behavior they've always had. Same for start:
  // `start` alone doesn't mean anything, so we route it to recording-start only
  // when the arg is present.
  //
  // Strip leading punctuation before matching the arg — natural typos like
  // "@arctic stop, recording" / "stop:recording" / "stop. recording" would
  // otherwise fall through to `stop` → leave, which is destructive (bot leaves
  // instead of pausing the video). Users intended "stop the recording".
  const argWord = arg.trim().replace(/^[\s:,.;!?-]+/, "");
  if ((command === "start" || command === "resume") && (RECORDING_ARG.test(argWord) || command === "resume")) {
    return "record-start";
  }
  if ((command === "stop" || command === "pause") && (RECORDING_ARG.test(argWord) || command === "pause")) {
    return "record-stop";
  }
  if (command === "record" || command === "recording") {
    // `@arctic record` alone → status; `@arctic record start|stop|status` →
    // routed through the arg. Word-boundary anchors so `record stopping now` /
    // `record startup` don't false-positive on the shared prefix.
    const sub = argWord.toLowerCase();
    if (/^(start|resume)\b/.test(sub)) return "record-start";
    if (/^(stop|pause)\b/.test(sub)) return "record-stop";
    return "record-status";
  }
  if (LEAVE_COMMANDS.has(command) || command === "stop") return "leave";
  if (REJOIN_COMMANDS.has(command)) return "rejoin";
  if (command === "get" && /^out\b/i.test(arg.trim())) return "leave";
  if (LINK_COMMANDS.has(command)) return "link";
  if (RAISE_COMMANDS.has(command)) return "raise";
  if (APP_COMMANDS.has(command)) return "app";
  // Gated last, and only when its flag is open — see CommandGates.
  if (gates.beat && command === "beat") return "beat";
  return "unknown";
}

/**
 * Map an action the app's free-form agent named back onto a kind this worker
 * already knows how to run. Closed by construction: anything the model invents
 * (or garbles) lands on "help", and "app"/"beat"/"unknown" are deliberately
 * unreachable — the agent must not be able to bounce a request back to the app
 * (a loop into the agent) or reach a gated debug verb. This is the whole trust boundary
 * between the model's intent and the worker's actions, which is why it's a
 * pure function tested next to the classifier.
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
    // Safe where "app" is not: `raise` reaches a FIXED app handler that answers
    // from Linear/CI without consulting the model, so naming it cannot bounce
    // the request back into the agent. The "no return to the app" rule exists
    // to prevent that loop, not to ban the round trip.
    case "raise":
      return "raise";
    default:
      // "none" included: the agent's own words are the entire answer.
      return "unknown";
  }
}

export interface BeatVerbOptions {
  /** Closed = the verb does not exist: it never fires and never answers. */
  enabled: boolean;
  /** Push the beat to the tile. True only when the page accepted it. */
  fireBeat: (kind: "join" | "sting") => Promise<boolean>;
}

export interface BeatVerb {
  /** Gate state — feed this to classifyCommand. The help table never asks. */
  readonly enabled: boolean;
  /** Fire (or decline) one beat and return the chat reply. Never throws. */
  run(): Promise<string>;
}

/**
 * The `@arctic beat` verb for ONE meeting. The page owns the useful gate: it
 * accepts another request as soon as the previous beat is actually finished,
 * and declines while loading or busy. There is no second wall-clock lockout in
 * chat, so participants can play through the library at the animation's pace.
 *
 * Fires a STING, not the join beat — deliberately the same kind the automatic
 * timer plays, so what a debug trigger shows is what a real call gets.
 */
export function createBeatVerb(opts: BeatVerbOptions): BeatVerb {
  let inFlight = false;
  const unavailable = "I couldn't replay the tile's motion: it may still be loading or already playing.";
  return {
    enabled: opts.enabled,
    async run(): Promise<string> {
      // Unreachable while classifyCommand holds the same gate — belt and braces
      // so a future call site can't wire the verb in without the flag.
      if (!opts.enabled) return "";
      // A second chat line must not race the first page call, but an unavailable
      // tile is asked again on the next chat request — the page's actual beat
      // state, rather than an arbitrary timer, decides when replay is useful.
      if (inFlight) return unavailable;
      inFlight = true;
      let accepted = false;
      try {
        accepted = await opts.fireBeat("sting");
      } catch {
        /* a dead page is the same user-visible answer as any other decline */
      } finally {
        inFlight = false;
      }
      if (!accepted) return unavailable;
      return "Replaying the tile's motion.";
    },
  };
}

/**
 * The `@arctic link` reply, including who can open the link.
 *
 * Both levels are named, and they are named differently. Before this, only
 * "private" was called out and an org-visible meeting got a bare URL — so an
 * internal meeting read as if the bot had no opinion, and the only word the
 * chat ever showed for access was "private". Anyone who saw that word on a
 * routine internal call learned to read it as noise. Naming the internal case
 * too is what keeps "private" meaning something.
 *
 * "internal" (not "org", not "shared") because that is the audience in the
 * words people in the call use; the stored value's vocabulary stays out of the
 * chat, the same rule lib/access-ui.ts keeps for the app's own copy. The
 * organization is not named here — the bot spec doesn't carry a display name
 * for it, and inventing one in a meeting chat is worse than the generic.
 *
 * The middle rung says "restricted", not "admins only": the reply is posted
 * into the call, where the other participants can read it, and telling a room
 * of guests that a recording went to the host's admins is more than the host
 * chose to share. "Restricted" is true, and says enough for the people who can
 * actually open the link to know they can.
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
  /** Resolve one command to a chat reply. Should not throw — a rejection is reported generically. */
  runCommand: (command: string, arg: string) => Promise<string>;
  /**
   * This dispatch's own trigger words on top of the install's (see
   * triggerFor): a tenant-branded call answers to its handle and product name.
   */
  triggerWords?: readonly string[];
  /**
   * Receive every NON-command participant message the poll surfaces, so the
   * caller can persist the meeting's chat (issue #502). Command lines never
   * reach it (they're answered, not chat), and the bot's own lines were
   * already dropped by readChat. Fire-and-forget: must not throw, and must
   * not block the poll. Optional — omitting it keeps the loop command-only.
   */
  onChat?: (msg: ChatMessage) => void;
}

/**
 * Poll the in-call chat for Arctic commands and reply in-chat. A no-op
 * on platforms without readChat/sendChat (Meet, Teams and
 * Zoom all implement the pair).
 * Runs alongside transcription/auto-leave, not gating either — a stalled or
 * crashed poll here must never end the call.
 *
 * Instrumentation notes: silence used to mean "no way to tell if the loop is
 * even alive". Now: log a one-liner every time readChat surfaces messages,
 * log when a trigger fires and what it resolved to, and log every ~60s that
 * the loop is polling — so a live container log can distinguish "no commands
 * arrived" from "the loop died silently".
 */
export async function runChatCommandLoop(opts: ChatCommandLoopOptions): Promise<void> {
  const { page, mod, signal, runCommand, onChat, triggerWords = [] } = opts;
  if (!mod.readChat || !mod.sendChat) return;

  console.log("[chatCommands] loop started, polling every 2s");
  let polls = 0;
  const HEARTBEAT_EVERY = 30; // ~60s at 2s/poll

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
        // Counts and lengths only: meeting chat is meeting content, and
        // container logs are kept and read by people who never had the meeting.
        `[chatCommands] readChat surfaced ${messages.length} new line(s), lengths ` +
          messages.map((m) => m.text.length).join(", ")
      );
    }
    for (const msg of messages) {
      if (signal.aborted) return;
      const parsed = parseArcticCommand(msg.text, triggerWords);
      if (!parsed) {
        // Ordinary chat, not a command — hand it to the persistence sink.
        onChat?.(msg);
        continue;
      }
      console.log(`[chatCommands] trigger fired: command="${parsed.command}" arg="${parsed.arg}"`);
      const reply = await runCommand(parsed.command, parsed.arg).catch(
        (err) => `Sorry, that didn't work (${err instanceof Error ? err.message : "error"}).`
      );
      if (reply) {
        // Log failed replies so a broken chat panel doesn't look like the bot
        // is ignoring commands — same reason we don't silently .catch() on the
        // greeting in real.ts.
        const sent = await mod.sendChat(page, reply).catch(() => false);
        if (sent) console.log(`[chatCommands] reply sent for "${parsed.command}"`);
        else console.warn(`[chatCommands] reply to "${parsed.command}" not delivered`);
      }
    }
    await sleep(2000, signal);
  }
  console.log(`[chatCommands] loop exiting (aborted, ${polls} polls total)`);
}
