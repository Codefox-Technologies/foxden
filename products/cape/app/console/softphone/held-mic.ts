/**
 * On a call she dials, the microphone opens at the answer, not at the dial: on some Windows machines every sound turns quiet as
 * soon as a page opens the microphone, so the ring would be barely audible. Until then the call sends silence; the headset is then
 * fed into the same track, so nothing is renegotiated and mute keeps working. Only where the microphone is already allowed (no
 * prompt at the answer) and Web Audio runs; anywhere else it opens at the dial.
 */
export type HeldMic = { stream: MediaStream; open(): Promise<void>; close(): void; track(): MediaStreamTrack | null };

export type MicSlot = { held: HeldMic | null; open: boolean };

const allowed = async () => {
  try { return (await navigator.permissions.query({ name: "microphone" as PermissionName })).state === "granted"; } catch { return false; }
};

/**
 * The microphone she picked, else the default. One that is gone opens the default: a call is never lost to a remembered
 * choice.
 */
export async function openMic(constraints: MediaStreamConstraints, id: string | null): Promise<MediaStream> {
  if (!id || !constraints.audio) return navigator.mediaDevices.getUserMedia(constraints);
  const audio = { ...(typeof constraints.audio === "object" ? constraints.audio : {}), deviceId: { exact: id } };
  try { return await navigator.mediaDevices.getUserMedia({ ...constraints, audio }); }
  catch { return navigator.mediaDevices.getUserMedia(constraints); }
}

export async function holdMic(constraints: MediaStreamConstraints, chosen: string | null): Promise<HeldMic | null> {
  if (typeof AudioContext === "undefined" || !(await allowed())) return null;
  const context = new AudioContext();
  // One the page may not start stays suspended, so the microphone opens at the dial.
  await Promise.race([context.resume().catch(() => {}), new Promise(resolve => setTimeout(resolve, 500))]);
  if (context.state !== "running") { void context.close().catch(() => {}); return null; }
  const line = context.createMediaStreamDestination();
  let mic: MediaStream | null = null, closed = false, opening: Promise<void> | null = null;
  return {
    stream: line.stream,
    open: () => opening ??= (async () => {
      const stream = await openMic(constraints, chosen);
      if (closed) { stream.getTracks().forEach(track => track.stop()); return; }
      mic = stream;
      context.createMediaStreamSource(stream).connect(line);
    })(),
    close: () => {
      closed = true;
      mic?.getTracks().forEach(track => track.stop());
      void context.close().catch(() => {});
    },
    // The headset itself, not the line it feeds (which is what the call sends from).
    track: () => mic?.getAudioTracks()[0] ?? null,
  };
}
