/**
 * The caller's voice, levelled before it plays (Twilio's remote AudioProcessor, `device.audio.addProcessor`).
 * Corwin and Bastian both hear some callees barely: one carrier delivers a voice 10 to 15 dB below another (Pierre arrived
 * at -28.5 dBFS, others at -16). A compressor holds a loud voice down, and the make-up gain Chrome adds to it (about
 * +12 dB at these settings) lifts a quiet one. Measured in Chrome on a WebRTC stream: voices received from -40 to
 * -10 dBFS RMS leave at -28 to -14, peaks at most -6 dBFS; line hiss at -60 leaves at -48. Mono in; the browser plays
 * it in both ears.
 */
/**
 * The agent
 * turns the caller up or down in dB (`CALLER_VOLUME`), live, instead of three presets. The chain distorted for
 * two reasons, measured in Chrome's Web Audio on speech from -40 to -10 dBFS RMS: the soft clip bent from 0.7 of full
 * scale, under the limiter's own ceiling (its make-up gain lifts it to about 0.75), so every limited peak was also
 * shaped (`loudest`: 0.8 to 4.3% of speech samples bent, the limiter at work in 30 to 92% of 10 ms frames); and the
 * leveller's 3 ms attack at ratio 8 rode the gain within a syllable (alone, -34 dB of distortion on a loud caller).
 * Now the leveller is slower and gentler, the limiter lets go over 150 ms, the soft clip only rounds a peak past 0.9,
 * and a change of volume glides. Measured the same way (distortion: energy away from three probe tones carried on a
 * speech envelope): +12 dB plays as loud as `loudest` (within 0.2 dB) with 7 to 14 dB less distortion and 2 to 8 times
 * fewer samples shaped (0.1 to 1.9%); +7 as loud as `louder` with 8 to 11 dB less on voices above -40; -2 as `normal`.
 */
export const LEVELLER = { threshold: -34, knee: 10, ratio: 4, attack: 0.03, release: 0.4 };
/**
 * (Bastian: the level is fine but the caller is "muffled", he hears that they are not interested but not
 * why). Measured on 11 of his calls' recordings, which Twilio takes at the mixer before any of this runs: the callee's
 * 2-3 kHz band, where most consonants are, sat 18 to 34 dB under the voice's total in 10 of them (a clear phone voice,
 * like his own on the same calls, sits 10 to 12 under), and 95% of the callee's energy lay below 0.7 to 1.9 kHz
 * (2.5 to 2.7 for his). The route into South Africa's networks dulls the voice before Cape sees it. So before levelling,
 * the rumble under 180 Hz goes and the band from about 1.5 to 4 kHz is lifted 8 dB: a dulled consonant is back near a
 * clear voice's level, and a clear voice is only brighter. It cannot restore what the route removed outright.
 * Rendered through this whole chain in Chrome's Web Audio on five of those recordings, at the initial volume: the 2-3 kHz
 * band plays 5 to 6 dB nearer a clear voice than without the filters, loudness and the share of samples the soft clip
 * shapes unchanged; +10 or +12 dB gained only 1 to 2 dB more and sharpened a clear voice further.
 */
export const CLARITY = { highpassHz: 180, presenceHz: 2600, presenceDb: 8, q: 0.8 };
/** The caller's voice in dB, the agent's choice, 0 being the levelled voice as is. */
export const CALLER_VOLUME = { min: -12, max: 12, step: 1, initial: 7 } as const;
/** 's presets, as an agent may still have one stored, at the dB that sounds the same. */
const PRESET_DB: Record<string, number> = { normal: -2, louder: 7, loudest: 12 };
const LIMITER = { threshold: -6, knee: 0, ratio: 20, attack: 0.003, release: 0.15 };
/** Chrome's compressor adds its own make-up gain (about +3.4 dB at these limiter settings): the gain takes it back. */
const TRIM_DB = -3.4;
/** After the limiter, up to just under the soft clip's knee: the loudness the limiter's ceiling would otherwise waste. */
const CEILING_DB = 1.5;
const KNEE = 0.9;
/** Straight up to 0.9 of full scale, then rounded off towards 0.99: only the limiter's overshoot on a sudden peak. */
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

/** The chain's settings for a volume in dB: only the gain moves; the limiter and the soft clip keep their headroom. */
export function chainParams(db: number) {
  return { leveller: LEVELLER, gain: 10 ** ((callerVolumeDb(db) + TRIM_DB) / 20), limiter: LIMITER, ceiling: 10 ** (CEILING_DB / 20), curve: SOFT_CLIP };
}

/** Clarity filters, leveller, gain, limiter, ceiling and soft clip from `from`; connect `shaper` onwards. Any context (offline too). */
export function wireChain(context: BaseAudioContext, from: AudioNode, db: number) {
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
