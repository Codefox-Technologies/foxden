export type ChannelMode = "both" | "customer" | "heard";

type Side<T> = { disconnect(): void; connect(node: T, output: number, input: number): unknown };

/**
 * Plays each side in both ears: "both" mixes the caller and what they heard, a solo plays one side. "both"
 * used to keep the channel map, so the caller sat in the left ear and the agent in the right, swapping as they took
 * turns. `sides` are the two channels after their level (`sideGain`).
 */
export function routeChannels<T>(sides: [Side<T>, Side<T>], merger: T, mode: ChannelMode) {
  for (const side of sides) side.disconnect();
  for (const c of mode === "customer" ? [0] : mode === "heard" ? [1] : [0, 1]) {
    sides[c].connect(merger, 0, 0);
    sides[c].connect(merger, 0, 1);
  }
}

/**
 * How much to lift one side (a quiet caller played back barely audible). Its speech should peak near
 * -6 dBFS: read from its loud buckets (the 95th percentile, so one click does not decide it), never turned down, and
 * lifted at most ×4 (+12 dB), past which it is line noise being raised.
 */
export function sideGain(loudness: Float32Array | undefined): number {
  if (!loudness) return 1;
  const heard = [...loudness].filter(v => v > 0.02).sort((a, b) => a - b);
  if (!heard.length) return 1;
  const loud = heard[Math.min(heard.length - 1, Math.floor(heard.length * 0.95))];
  return Math.min(4, Math.max(1, 0.5 / loud));
}

/** A plain player for a recording, mixed into both ears (the console's caller-history key). Null without Web Audio. */
export function bothEars(audio: HTMLAudioElement): AudioContext | null {
  if (typeof AudioContext === "undefined") return null;
  const context = new AudioContext(), splitter = context.createChannelSplitter(2), merger = context.createChannelMerger(2);
  const sides: [GainNode, GainNode] = [context.createGain(), context.createGain()];
  context.createMediaElementSource(audio).connect(splitter);
  sides.forEach((side, c) => splitter.connect(side, c));
  routeChannels<AudioNode>(sides, merger, "both");
  merger.connect(context.destination);
  return context;
}
