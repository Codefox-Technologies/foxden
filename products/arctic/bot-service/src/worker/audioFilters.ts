/**
 * Capture-side audio conditioning before STT (ARC-164). One pure function:
 * given the kill switch, the exact ffmpeg args that clean the sink-monitor
 * input before the segment muxer writes each WAV chunk. Spawn, scheduling and
 * teardown stay in audio.ts; the ffmpeg run itself is VPS-verified, so only
 * the args are unit-tested.
 *
 * The chain, in the same ffmpeg process that already resamples:
 *
 *   highpass=f=80          room rumble, HVAC hum and mic thump below the
 *                          speech band; the cheapest accuracy win on meeting
 *                          audio and effectively free.
 *   loudnorm (single-pass, dynamic mode)
 *                          levels quiet and loud speakers toward I=-16 LUFS
 *                          (TP=-1.5 dBTP, LRA=11), speech-friendly broadcast
 *                          values. Dynamic mode is streaming-safe: no first
 *                          pass over the whole file, which a live capture
 *                          cannot have. It adds a short lookahead buffer and
 *                          upsamples internally; the output still lands at
 *                          16 kHz mono through the -ac/-ar output options.
 *
 * NO denoiser, on purpose: ARC-164 says add one only if the benchmark shows
 * it helps, and heavy denoise is known to hurt ASR. The bench set does not
 * exist yet (ARC-161's baseline is pending audio retention), so the decision
 * is deferred. When it is made, adding `afftdn` here is a one-element change:
 * `highpass=f=80,afftdn=nr=10:nf=-25,loudnorm=I=-16:TP=-1.5:LRA=11`.
 */
export function audioFilterArgs(enabled: boolean): string[] {
  if (!enabled) return [];
  return ["-af", "highpass=f=80,loudnorm=I=-16:TP=-1.5:LRA=11"];
}
