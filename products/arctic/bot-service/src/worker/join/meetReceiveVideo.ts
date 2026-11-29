import type { ReceiveVideoResult } from "./types.js";

/**
 * The pure half of Meet's "Receive resolution" setter (#1463): the accessible
 * names the click-through looks for, and how it reads the labels it finds.
 * The page-driving half is `setMeetReceiveVideo` in meet.ts.
 *
 * None of these names has been seen on a live call yet. They follow Google's
 * help article ("Change video resolution": More options, Settings, Video,
 * "Receive resolution (maximum)") and the Material select Meet's settings are
 * built from, so every pattern is case-insensitive, and anchored only where a
 * looser match would land on a neighbour. English only: on another locale the
 * click-through stops at "no-menu" and says so in the log.
 */

export type ReceiveVideoMode = ReceiveVideoResult["mode"];

export const MEET_RECEIVE_VIDEO_NAMES = {
  /** The toolbar's three-dot button. Anchored: every participant tile carries
   * its own "More options for <name>". */
  moreOptions: /^\s*more options\s*$/i,
  /** Meet's menu rows carry a Material icon whose ligature text is the row's
   * own word, so on a build that does not aria-hide it the row's name reads
   * "settings Settings". Anchored so a "Meeting settings" row never matches. */
  settingsItem: /^\s*(?:settings\s+)?settings\s*$/i,
  settingsDialog: /^\s*settings\b/i,
  /** Same icon-ligature allowance as `settingsItem` ("videocam Video"). */
  videoTab: /^\s*(?:videocam\s+)?video\s*$/i,
  /** Anchored at the start: "Send resolution (maximum)" sits right above it
   * with the same options minus "Audio only". A Material select's name can
   * carry its current value after the label, hence no end anchor. */
  receiveControl: /^\s*receive resolution\b/i,
} as const;

/** Is this accessible name or label the receive control (and not its send twin)? */
export function isReceiveResolutionLabel(label: string): boolean {
  return MEET_RECEIVE_VIDEO_NAMES.receiveControl.test(label);
}

/** One entry of the receive-resolution dropdown, as far as the bot cares. */
export type ResolutionChoice =
  | { kind: "audio-only" }
  | { kind: "auto" }
  | { kind: "video"; height: number; oneAtATime: boolean };

/** The control's own label, stripped before the value is classified. A Material
 * select's text is label and value together ("Receive resolution (maximum)\nAuto"). */
const CONTROL_LABEL = /\b(?:receive|send)\s+resolution\b(?:\s*\(max(?:imum)?\))?/gi;

function definitionHeight(s: string): number | null {
  const p = /\b(\d{3,4})\s*p\b/i.exec(s);
  if (p) return Number(p[1]);
  if (/\bhigh definition\b/i.test(s)) return 720;
  if (/\bstandard definition\b/i.test(s)) return 360;
  return null;
}

function classifyLine(line: string): ResolutionChoice | null {
  const s = line.replace(CONTROL_LABEL, " ").trim();
  if (!s) return null;
  // Order matters only for odd single-line labels; the real options each
  // match exactly one of these. "Standard definition (360p), one video at a
  // time" still receives video, so it is a video choice, never audio only.
  if (/\baudio[\s-]*only\b/i.test(s)) return { kind: "audio-only" };
  if (/\bauto\b/i.test(s)) return { kind: "auto" };
  const height = definitionHeight(s);
  if (height === null) return null;
  return { kind: "video", height, oneAtATime: /\bone video at a time\b/i.test(s) };
}

/**
 * Read an option label, or the control's displayed value, as a choice. Each
 * line is classified on its own (icon ligatures and the control's label land
 * on lines of their own and classify as nothing), and lines that disagree make
 * the whole read null: text that names two choices at once is a container of
 * the option list, not one value, and must never pass for "already set".
 */
export function classifyResolutionLabel(text: string): ResolutionChoice | null {
  let found: ResolutionChoice | null = null;
  for (const line of text.split(/\r?\n/)) {
    const choice = classifyLine(line);
    if (!choice) continue;
    if (found && !sameResolutionChoice(found, choice)) return null;
    found = choice;
  }
  return found;
}

/** Same entry of the dropdown? False when either side could not be read. */
export function sameResolutionChoice(
  a: ResolutionChoice | null,
  b: ResolutionChoice | null,
): boolean {
  if (!a || !b || a.kind !== b.kind) return false;
  if (a.kind !== "video" || b.kind !== "video") return true;
  return a.height === b.height && a.oneAtATime === b.oneAtATime;
}

function moreVideo(
  a: Extract<ResolutionChoice, { kind: "video" }>,
  b: Extract<ResolutionChoice, { kind: "video" }>,
): boolean {
  if (a.height !== b.height) return a.height > b.height;
  return !a.oneAtATime && b.oneAtATime;
}

/**
 * Which option to click for `mode`, as an index into `labels` (the open
 * dropdown's options in order), or -1 when there is none to click.
 * "audio-only" takes only the Audio only option. "auto" takes Auto and, on a
 * build without one, the option that receives the most video: restoring is
 * about giving the profile back its video, and that is the nearest thing.
 */
export function pickReceiveOption(labels: readonly string[], mode: ReceiveVideoMode): number {
  const choices = labels.map(classifyResolutionLabel);
  const exact = choices.findIndex((c) => c?.kind === mode);
  if (exact >= 0 || mode === "audio-only") return exact;
  let best = -1;
  choices.forEach((c, i) => {
    if (c?.kind !== "video") return;
    const current = best >= 0 ? choices[best] : null;
    if (current?.kind !== "video" || moreVideo(c, current)) best = i;
  });
  return best;
}
