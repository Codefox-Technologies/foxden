import type { ReceiveVideoResult } from "./types.js";

/**
 * The names Meet's "Receive resolution" setter looks for; meet.ts `setMeetReceiveVideo` does the clicking.
 * They come from Google's help article, so patterns ignore case and are anchored only where a looser match
 * would hit a neighbour. English only: another locale stops at "no-menu".
 */

export type ReceiveVideoMode = ReceiveVideoResult["mode"];

export const MEET_RECEIVE_VIDEO_NAMES = {
  /** Anchored: every participant tile has its own "More options for <name>". */
  moreOptions: /^\s*more options\s*$/i,
  /**
   * A Material icon's ligature text can be part of the name ("settings Settings"). Anchored so "Meeting
   * settings" never matches.
   */
  settingsItem: /^\s*(?:settings\s+)?settings\s*$/i,
  settingsDialog: /^\s*settings\b/i,
  /** The same icon text: "videocam Video". */
  videoTab: /^\s*(?:videocam\s+)?video\s*$/i,
  /** "Send resolution (maximum)" sits right above it. No end anchor: the name can carry the current value. */
  receiveControl: /^\s*receive resolution\b/i,
} as const;

export type ResolutionChoice =
  | { kind: "audio-only" }
  | { kind: "auto" }
  | { kind: "video"; height: number; oneAtATime: boolean };

/** Stripped first: a Material select's text is label and value together ("Receive resolution (maximum)\nAuto"). */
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
  // "Standard definition (360p), one video at a time" still receives video, so it is never audio only.
  if (/\baudio[\s-]*only\b/i.test(s)) return { kind: "audio-only" };
  if (/\bauto\b/i.test(s)) return { kind: "auto" };
  const height = definitionHeight(s);
  if (height === null) return null;
  return { kind: "video", height, oneAtATime: /\bone video at a time\b/i.test(s) };
}

/**
 * Line by line. Lines that disagree make the whole read null: text naming two choices is the list, not a
 * value, and must never pass for "already set".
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

/** False when either side could not be read. */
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

/** An index into `labels`, or -1. "auto" without an Auto option takes the one that receives the most video. */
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
