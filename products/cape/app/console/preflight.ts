import type { DeviceCredential, PreflightResult, SoftphoneAdapter } from "./softphone/index";

/** Both the meter and SDK test belong to the console's abortable Web Lock run. */
export async function checkPreflight(
  phone: SoftphoneAdapter, credential: DeviceCredential, signal: AbortSignal,
  onLevel: (level: number) => void,
): Promise<PreflightResult> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  let context: AudioContext | undefined;
  let frame = 0;
  try {
    if (signal.aborted) throw new DOMException("Cancelled", "AbortError");
    context = new AudioContext();
    await context.resume();
    if (signal.aborted) throw new DOMException("Cancelled", "AbortError");
    const source = context.createMediaStreamSource(stream);
    const analyser = context.createAnalyser();
    analyser.fftSize = 256;
    source.connect(analyser);
    const data = new Uint8Array(analyser.fftSize);
    const meter = () => {
      analyser.getByteTimeDomainData(data);
      onLevel(Math.min(100, Math.round(Math.sqrt(data.reduce((sum, n) => sum + ((n - 128) / 128) ** 2, 0) / data.length) * 300)));
      frame = requestAnimationFrame(meter);
    };
    meter();
    return await phone.preflight(credential, signal);
  } finally {
    cancelAnimationFrame(frame);
    stream.getTracks().forEach(track => track.stop());
    if (context) void context.close();
    onLevel(0);
  }
}
