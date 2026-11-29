/**
 * The exact strings the bot posts into Meet chat on join, plus its help table.
 * Broken out into a leaf module (zero heavy imports) so both real.ts AND the
 * classifier test can pin the actual shipped text — without dragging playwright
 * into the test suite.
 *
 * Rules the greeting must obey:
 *  - No line starts with the trigger word — the readChat trigger is anchored
 *    at line-start, so writing the commands as "@arctic foo" here would make the
 *    bot re-parse its own message and reply to itself. Prefix bullets with a
 *    `•` instead; the invocation format is described inline.
 *  - The two "Say @arctic …" consent lines look like triggers but are safe
 *    because non-whitespace ("Say ") precedes the trigger word — the parser's
 *    `^\s*` anchor filters those out.
 *  - Keep it short. This posts into a meeting chat; nobody wants to read a
 *    wall of text mid-call.
 *
 * The self-echo-protection test in `chatCommands.test.ts` imports these
 * directly and iterates every line through `parseArcticCommand`, so any
 * future edit that reintroduces a trigger-shaped line fails CI.
 */

import { BRAND_HANDLE, BRAND_NAME } from "../brand.js";
import { parseArcticCommand } from "./chatCommands.js";

/** The help table addressed with `handle`; CHAT_HELP is the install's. */
export function chatHelpFor(handle: string): string {
  return (
    `You can say @${handle} <command>\n` +
    "• help: this list\n" +
    "• note <text>: add to the notes\n" +
    "• stop recording / start recording\n" +
    "• actions: action items so far\n" +
    "• summarize: a recap so far\n" +
    "• ask <question>: answer from the meeting\n" +
    "• raise: unfinished items from earlier meetings\n" +
    "• link: the transcript link\n" +
    "• leave: I leave the call (rejoin brings me back)\n" +
    "Or just say it in your own words, no command needed."
  );
}

export const CHAT_HELP = chatHelpFor(BRAND_HANDLE);

/**
 * Verbs that can be LIVE on a box and are still never listed.
 *
 * "Is the verb enabled" and "is the verb advertised" are two separate
 * decisions, and this module only makes the second one — permanently "no".
 * Enabled is owned elsewhere and has exactly one source of truth:
 * `BeatVerb.enabled` (built in real.ts from config.cameraChatBeatEnabled) feeds
 * `classifyCommand` and the handler. Nothing in this file reads that gate, and
 * the builders below take no flag anyone could pass one through — which is how
 * the text stays byte-identical on a box where `@arctic beat` works and one
 * where it doesn't. Undocumented, not unavailable.
 *
 * `chatCommands.test.ts` pins both halves: the verb still fires with the flag
 * on, and nothing the bot posts about itself changes when it does.
 */
export const UNADVERTISED_VERBS = ["beat"] as const;

/**
 * The help table the bot posts for `@arctic help`. Deliberately argument-free:
 * every box lists the same verbs, and a gated verb is never appended (see
 * UNADVERTISED_VERBS).
 */
export function buildChatHelp(): string {
  return CHAT_HELP;
}

/**
 * The message that carries the owner's parked reminders into the call (Arctic's
 * `remind_in_meeting` tool). Posted once, right after the greeting.
 *
 * Every item is bulleted and flattened to one line — NOT cosmetic. The text is
 * user-supplied and goes back through the same chat the bot reads commands
 * from, so a reminder of "@arctic leave" pasted at line-start would make the
 * bot obey itself. The `•` prefix puts a non-whitespace character before any
 * trigger word, which is exactly what `parseArcticCommand`'s `^\s*` anchor
 * filters out (see the self-echo test in chatCommands.test.ts).
 *
 * Returns "" for an empty list so the caller can skip the post entirely.
 */
export function buildReminderPost(reminders: readonly string[]): string {
  const items = reminders
    .map((r) => r.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .map((r) => `• ${r}`);
  if (items.length === 0) return "";
  const intro =
    items.length === 1
      ? "Before you start: one thing you asked me to raise:"
      : `Before you start: ${items.length} things you asked me to raise:`;
  return `${intro}\n${items.join("\n")}`;
}

/**
 * Build the join greeting. The first line names what the bot is doing to this
 * call in plain language — notes AND video, or notes only — so participants
 * see the recording state on message 1 instead of having to read a status
 * badge in an app they don't have open. The second line names the escape
 * hatch (`@arctic stop recording` / `start recording`) up front for consent.
 */
export function buildChatGreeting(recording: boolean): string {
  return buildTenantGreeting(recording, BRAND_NAME);
}

/**
 * The same greeting, introducing the bot by the dispatch's tenant name
 * (BotSpec.brandName) and addressing it by that tenant's handle
 * (`handleForBrand`). Its own function so `buildChatGreeting` keeps its
 * one-argument shape, which chatCommands.test.ts pins against gate creep.
 */
export function buildTenantGreeting(
  recording: boolean,
  name: string = BRAND_NAME,
  handle: string = BRAND_HANDLE,
): string {
  const intro = recording
    ? `Hi, I'm ${name}. I'm taking notes and recording this call.`
    : `Hi, I'm ${name}. I'm taking notes on this call.`;
  const consent = recording
    ? `Say @${handle} stop recording anytime and the video stops, but the transcript keeps going.`
    : `Say @${handle} start recording anytime to turn on the video.`;
  return `${intro}\n${consent}\n${chatHelpFor(handle)}`;
}

/**
 * The recording notice's default text (ARC-75). `{name}` is the product name
 * the greeting uses. The app's Settings placeholder shows the same string
 * (lib/app-config-core.ts) — this one is what actually gets posted.
 */
export const DEFAULT_RECORDING_NOTICE =
  "This meeting is being recorded and transcribed by {name}. Staying on the call means you consent.";

/** Same ceiling the app's Settings validation applies. */
const RECORDING_NOTICE_MAX = 500;

/**
 * The message the bot posts first on admission, before the greeting, so the
 * notice is its own line in the chat record rather than a clause inside the
 * help text.
 *
 * `custom` is BotSpec.recordingNotice: absent → the default, "" → off (returns
 * "" and the caller posts nothing), anything else → that text. Flattened to one
 * line and capped. A text that would parse as a chat command falls back to the
 * default rather than being posted — the bot reads commands from the same chat
 * (see the self-echo notes at the top of this file); the app refuses such text
 * at save time too, and this is the backstop.
 */
export function buildRecordingNotice(custom: string | undefined, name: string = BRAND_NAME): string {
  if (custom === "") return "";
  const fill = (text: string) =>
    text.replaceAll("{name}", name).replace(/\s+/g, " ").trim().slice(0, RECORDING_NOTICE_MAX);
  const text = custom === undefined ? "" : fill(custom);
  if (text && !parseArcticCommand(text)) return text;
  return fill(DEFAULT_RECORDING_NOTICE);
}
