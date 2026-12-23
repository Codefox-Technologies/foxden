/**
 * No line may start with the trigger word: the bot reads commands from the same chat and would answer itself.
 * Bullets start with `•`, and "Say @arctic …" is safe because a word comes first. A test runs every line
 * through `parseArcticCommand`.
 */

import { BRAND_HANDLE, BRAND_NAME } from "../brand.js";
import { parseArcticCommand } from "./chatCommands.js";

export function chatHelpFor(handle: string): string {
  return (
    `You can say @${handle} <command>\n` +
    "• help: this list\n" +
    "• note <text>: add to the notes\n" +
    "• stop recording / start recording\n" +
    "• actions: action items so far\n" +
    "• summarize: a recap so far\n" +
    "• ask <question>: answer from the meeting\n" +
    "• link: the transcript link\n" +
    "• leave: I leave the call (rejoin brings me back)\n" +
    "Or just say it in your own words, no command needed."
  );
}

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
 * `{name}` is the product name. The app's Settings placeholder shows the same string (lib/app-config-core.ts);
 * this one is posted.
 */
export const DEFAULT_RECORDING_NOTICE =
  "This meeting is being recorded and transcribed by {name}. Staying on the call means you consent.";

/** The app's Settings validation applies the same limit. */
const RECORDING_NOTICE_MAX = 500;

/**
 * Posted first, before the greeting, so it is a line of its own in the chat record. Absent: the default. "":
 * off, nothing is posted. Text that would parse as a chat command falls back to the default, because the bot
 * reads the same chat; the app refuses it at save time too.
 */
export function buildRecordingNotice(custom: string | undefined, name: string = BRAND_NAME): string {
  if (custom === "") return "";
  const fill = (text: string) =>
    text.replaceAll("{name}", name).replace(/\s+/g, " ").trim().slice(0, RECORDING_NOTICE_MAX);
  const text = custom === undefined ? "" : fill(custom);
  if (text && !parseArcticCommand(text)) return text;
  return fill(DEFAULT_RECORDING_NOTICE);
}
