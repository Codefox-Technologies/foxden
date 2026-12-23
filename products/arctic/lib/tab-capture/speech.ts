/** From loudness alone, and it leans towards sending: the server decides what was said. */
import { TAB_MAX_UTTERANCE_SEC, TAB_SAMPLE_RATE, type TabChannel } from "./contract";

export const FRAME = 512;
const FRAME_SEC = FRAME / TAB_SAMPLE_RATE;
const frames = (sec: number) => Math.round(sec / FRAME_SEC);

/** In dB over the room's noise: this opens an utterance, the lower one keeps it open. */
const OPEN_OVER_NOISE = 9;
const KEEP_OVER_NOISE = 6;
/** In dBFS: never opens under this, however quiet the room. */
const QUIETEST_SPEECH = -55;
/** So a loud unbroken talker is not taken for noise. */
const LOUDEST_NOISE = -38;
/** In dB a second; it drops at once. */
const NOISE_RISE = 1.5 * FRAME_SEC;

/** Kept before the first loud frame, so a soft first syllable is not cut. */
const PAD = frames(0.35);
/** Less sound than this is a click or a cough. */
const MIN_LOUD = frames(0.2);
const MAX = Math.floor(TAB_MAX_UTTERANCE_SEC / FRAME_SEC);
/** An unbroken talker is cut at the quietest moment of this last stretch. */
const CUT_WITHIN = frames(3);

/** More words at once read better, so a short one waits longer. */
const endAfter = (length: number) => (length < frames(3) ? frames(0.9) : frames(0.35));

export interface Utterance {
  channel: TabChannel;
  /** In seconds from the start of the capture. */
  start: number;
  end: number;
  audio: Int16Array<ArrayBuffer>;
}

interface Frame {
  audio: Float32Array;
  db: number;
  loud: boolean;
}

function loudness(audio: Float32Array): number {
  let sum = 0;
  for (const v of audio) sum += v * v;
  return 10 * Math.log10(sum / audio.length + 1e-10);
}

function toPcm(list: readonly Frame[]): Int16Array<ArrayBuffer> {
  const out = new Int16Array(list.length * FRAME);
  list.forEach((f, i) => {
    for (let j = 0; j < FRAME; j++) out[i * FRAME + j] = Math.max(-1, Math.min(1, f.audio[j])) * 32_767;
  });
  return out;
}

export class Segmenter {
  private open = false;
  private held: Frame[] = [];
  private seen = 0;
  private quiet = 0;
  private noise = LOUDEST_NOISE;

  constructor(private readonly channel: TabChannel) {}

  /** In seconds. */
  get now(): number {
    return this.seen * FRAME_SEC;
  }

  /** Null in silence. */
  get openSince(): number | null {
    return this.open ? this.now - this.held.length * FRAME_SEC : null;
  }

  push(audio: Float32Array): Utterance | null {
    this.seen++;
    const db = loudness(audio);
    this.noise = Math.min(LOUDEST_NOISE, db, this.noise + NOISE_RISE);
    const loud = db > Math.max(QUIETEST_SPEECH, this.noise + (this.open ? KEEP_OVER_NOISE : OPEN_OVER_NOISE));
    this.held.push({ audio, db, loud });
    if (!this.open) {
      if (loud) {
        this.open = true;
        this.quiet = 0;
      } else if (this.held.length > PAD) this.held.shift();
      return null;
    }
    this.quiet = loud ? 0 : this.quiet + 1;
    if (this.quiet >= endAfter(this.held.length)) return this.close();
    if (this.held.length < MAX) return null;

    let cut = this.held.length - CUT_WITHIN;
    for (let i = cut; i < this.held.length; i++) if (this.held[i].db < this.held[cut].db) cut = i;
    const rest = this.held.splice(cut + 1);
    const done = this.take(this.held, this.now - rest.length * FRAME_SEC);
    this.held = rest;
    return done;
  }

  close(): Utterance | null {
    const done = this.open ? this.take(this.held, this.now) : null;
    this.open = false;
    this.held = [];
    return done;
  }

  private take(list: readonly Frame[], end: number): Utterance | null {
    if (list.filter((f) => f.loud).length < MIN_LOUD) return null;
    return { channel: this.channel, start: end - list.length * FRAME_SEC, end, audio: toPcm(list) };
  }
}

/** 16 kHz mono, 16-bit. */
export function toWav(audio: Int16Array<ArrayBuffer>): Blob {
  const head = new DataView(new ArrayBuffer(44));
  const text = (at: number, s: string) => [...s].forEach((c, i) => head.setUint8(at + i, c.charCodeAt(0)));
  text(0, "RIFF");
  head.setUint32(4, 36 + audio.byteLength, true);
  text(8, "WAVEfmt ");
  head.setUint32(16, 16, true);
  head.setUint16(20, 1, true);
  head.setUint16(22, 1, true);
  head.setUint32(24, TAB_SAMPLE_RATE, true);
  head.setUint32(28, TAB_SAMPLE_RATE * 2, true);
  head.setUint16(32, 2, true);
  head.setUint16(34, 16, true);
  text(36, "data");
  head.setUint32(40, audio.byteLength, true);
  return new Blob([head, audio], { type: "audio/wav" });
}
