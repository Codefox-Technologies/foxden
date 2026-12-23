/**
 * The caller's voice, levelled before it plays (Twilio's remote AudioProcessor): one carrier delivers a voice 10 to 15 dB below
 * another. A compressor holds a loud voice down, and the make-up gain Chrome adds to it (about +12 dB here) lifts a quiet one.
 */
/**
 * Slow and gentle on purpose: a 3 ms attack at ratio 8 rides the gain within a syllable and distorts. The soft clip rounds only
 * peaks past 0.9: any lower is under the limiter's own ceiling, and shapes every limited peak too.
 */
const LEVELLER = { threshold: -34, knee: 10, ratio: 4, attack: 0.03, release: 0.4 };
/**
 * The route into South Africa's networks dulls the voice before Cape sees it: the 2-3 kHz band, where most consonants are, sits
 * well under a clear voice's. So the rumble under 180 Hz goes and about 1.5 to 4 kHz is lifted 8 dB. More gained little and
 * sharpened a clear voice.
 */
const CLARITY = { highpassHz: 180, presenceHz: 2600, presenceDb: 8, q: 0.8 };
export const CALLER_VOLUME = { min: -12, max: 12, step: 1, initial: 7 } as const;
/** Preset names an agent may still have stored, at the dB that sounds the same. */
const PRESET_DB: Record<string, number> = { normal: -2, louder: 7, loudest: 12 };
const LIMITER = { threshold: -6, knee: 0, ratio: 20, attack: 0.003, release: 0.15 };
/** Chrome's compressor adds its own make-up gain (about +3.4 dB at these limiter settings): the gain takes it back. */
const TRIM_DB = -3.4;
const CEILING_DB = 1.5;
const KNEE = 0.9;
const SOFT_CLIP = new Float32Array(1025).map((_, i) => {
  const x = i / 512 - 1, a = Math.abs(x);
  return Math.sign(x) * (a <= KNEE ? a : KNEE + (0.99 - KNEE) * Math.tanh((a - KNEE) / (0.99 - KNEE)));
});

/** A stored or chosen volume as dB in range: a number (rounded to a step), a preset name, else the initial. */
export function callerVolumeDb(value: unknown): number {
  const db = typeof value === "string" && Object.hasOwn(PRESET_DB, value) ? PRESET_DB[value]
    : typeof value === "number" || (typeof value === "string" && value.trim() !== "") ? Number(value) : NaN;
  if (!Number.isFinite(db)) return CALLER_VOLUME.initial;
  return Math.min(CALLER_VOLUME.max, Math.max(CALLER_VOLUME.min, Math.round(db / CALLER_VOLUME.step) * CALLER_VOLUME.step));
}

export function chainParams(db: number) {
  return { leveller: LEVELLER, gain: 10 ** ((callerVolumeDb(db) + TRIM_DB) / 20), limiter: LIMITER, ceiling: 10 ** (CEILING_DB / 20), curve: SOFT_CLIP };
}

function wireChain(context: BaseAudioContext, from: AudioNode, db: number) {
  const p = chainParams(db);
  const rumble = new BiquadFilterNode(context, { type: "highpass", frequency: CLARITY.highpassHz, Q: Math.SQRT1_2 });
  const presence = new BiquadFilterNode(context, { type: "peaking", frequency: CLARITY.presenceHz, Q: CLARITY.q, gain: CLARITY.presenceDb });
  const gain = new GainNode(context, { gain: p.gain });
  const limiter = new DynamicsCompressorNode(context, p.limiter);
  const ceiling = new GainNode(context, { gain: p.ceiling });
  const shaper = new WaveShaperNode(context, { curve: p.curve, oversample: "2x" });
  from.connect(rumble).connect(presence).connect(new DynamicsCompressorNode(context, p.leveller)).connect(gain).connect(limiter).connect(ceiling).connect(shaper);
  return { gain, limiter, ceiling, shaper };
}

export type AudioProcessorLike = {
  createProcessedStream(stream: MediaStream): Promise<MediaStream>;
  destroyProcessedStream(stream: MediaStream): Promise<void>;
};

export function createLeveller(db: number = CALLER_VOLUME.initial): AudioProcessorLike & { setVolume(next: number): void } {
  const open = new Map<MediaStream, { context: AudioContext; keep: HTMLAudioElement; gain: GainNode }>();
  return {
    /** Takes effect on a call in progress, gliding over about 0.1 s (a step would click), and on every call after. */
    setVolume(next) {
      db = next;
      for (const { context, gain } of open.values()) gain.gain.setTargetAtTime(chainParams(next).gain, context.currentTime, 0.03);
    },
    async createProcessedStream(stream) {
      // Whatever goes wrong here, the caller is heard as received: never silence instead.
      try { return await level(stream); } catch { return stream; }
    },
    async destroyProcessedStream(processed) {
      const held = open.get(processed);
      open.delete(processed);
      if (!held) return;
      held.keep.srcObject = null;
      await held.context.close().catch(() => {});
    },
  };

  async function level(stream: MediaStream): Promise<MediaStream> {
    const context = new AudioContext();
    // Chrome feeds a remote WebRTC stream into Web Audio only while a media element also holds it; this one is muted.
    const keep = new Audio();
    keep.muted = true;
    keep.srcObject = stream;
    void keep.play().catch(() => {});
    const out = context.createMediaStreamDestination();
    const { gain, shaper } = wireChain(context, context.createMediaStreamSource(stream), db);
    shaper.connect(out);
    // A context the page may not start yet (no click so far) would play nothing: the caller is then heard as received.
    await Promise.race([context.resume().catch(() => {}), new Promise(resolve => setTimeout(resolve, 500))]);
    if (context.state !== "running") {
      keep.srcObject = null;
      void context.close().catch(() => {});
      return stream;
    }
    open.set(out.stream, { context, keep, gain });
    return out.stream;
  }
}
