import { isEcho } from "../tab-capture/echo";
import type { TabChannel } from "../tab-capture/contract";
import type { SecretLine, SecretSpeaker } from "./contract";

export function int16ToFloat32(pcm: Int16Array): Float32Array<ArrayBuffer> {
  const out = new Float32Array(pcm.length);
  for (let i = 0; i < pcm.length; i++) out[i] = pcm[i] / 32_768;
  return out;
}

export const speakerOf = (channel: TabChannel): SecretSpeaker => (channel === "mic" ? "you" : "others");

const round = (n: number) => Math.round(n * 10) / 10;

/** Null when the model heard no words. */
export function buildLine(id: string, channel: TabChannel, start: number, end: number, text: string): SecretLine | null {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean) return null;
  return { id, speaker: speakerOf(channel), start: round(start), end: round(end), text: clean };
}

/** Heard from the speakers, not from the person. */
export function isMicEcho(line: SecretLine, lines: readonly SecretLine[]): boolean {
  if (line.speaker !== "you") return false;
  return isEcho(line, lines.filter((l) => l.speaker === "others"));
}

export const byStart = (lines: readonly SecretLine[]): SecretLine[] => [...lines].sort((a, b) => a.start - b.start || a.end - b.end);

/** In the person's own language and clock. */
export function defaultTitle(now: Date, locale?: string): string {
  const day = now.toLocaleDateString(locale, { day: "numeric", month: "short", year: "numeric" });
  const time = now.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" });
  return `Encrypted meeting, ${day}, ${time}`;
}
