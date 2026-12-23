/**
 * highpass removes rumble below speech. loudnorm levels quiet and loud speakers; its single-pass mode is the
 * one a live capture can use.
 * No denoiser on purpose: a heavy one is known to hurt speech recognition. Add one only if a benchmark shows
 * it helps.
 */
export function audioFilterArgs(enabled: boolean): string[] {
  if (!enabled) return [];
  return ["-af", "highpass=f=80,loudnorm=I=-16:TP=-1.5:LRA=11"];
}
