import { afterEach, describe, expect, it, vi } from "vitest";
import { CALLER_VOLUME, callerVolumeDb, chainParams, createLeveller } from "./leveller";

/** Just enough Web Audio to see the chain the caller's voice goes through and the gain it plays at. */
function fakeAudio() {
  const chain: string[] = [];
  const gains: { gain: { value: number; glides: number[] } }[] = [];
  const node = (name: string) => ({ connect(next: { name?: string }) { chain.push(`${name}>${next.name}`); return next; } });
  class Ctx { state = "running"; currentTime = 0; resume = async () => {}; close = async () => {};
    createMediaStreamSource = () => node("source");
    createMediaStreamDestination = () => ({ name: "out", stream: { id: "levelled" } }); }
  vi.stubGlobal("AudioContext", Ctx);
  vi.stubGlobal("DynamicsCompressorNode", class { name: string; connect; constructor(_: unknown, o: { ratio: number }) {
    this.name = o.ratio === 4 ? "leveller" : "limiter"; this.connect = node(this.name).connect; } });
  vi.stubGlobal("GainNode", class { name = "gain"; gain: { value: number; glides: number[]; setTargetAtTime(v: number): void }; connect = node("gain").connect;
    constructor(_: unknown, o: { gain: number }) {
      this.gain = { value: o.gain, glides: [], setTargetAtTime(v) { this.glides.push(v); this.value = v; } }; gains.push(this);
    } });
  vi.stubGlobal("BiquadFilterNode", class { name: string; connect; constructor(_: unknown, o: { type: string }) {
    this.name = o.type; this.connect = node(this.name).connect; } });
  vi.stubGlobal("WaveShaperNode", class { name = "clip"; connect = node("clip").connect; });
  vi.stubGlobal("Audio", class { muted = false; srcObject: unknown = null; play = async () => {}; });
  return { chain, gains };
}
afterEach(() => vi.unstubAllGlobals());

describe("leveller", () => {
  it("clears, levels, turns up, limits and soft-clips the caller, at the initial volume, and a change glides into the call", async () => {
    const { chain, gains } = fakeAudio();
    const leveller = createLeveller();
    const out = await leveller.createProcessedStream({} as MediaStream);
    expect(out).toEqual({ id: "levelled" });
    expect(chain).toEqual(["source>highpass", "highpass>peaking", "peaking>leveller", "leveller>gain", "gain>limiter", "limiter>gain", "gain>clip", "clip>out"]);
    expect(gains[0].gain.value).toBeCloseTo(chainParams(CALLER_VOLUME.initial).gain);
    leveller.setVolume(-5);
    expect(gains[0].gain.glides).toEqual([chainParams(-5).gain]);
    expect(gains[1].gain.glides).toEqual([]);
  });

  it("a stream it cannot level plays as received", async () => {
    vi.stubGlobal("AudioContext", class { constructor() { throw new Error("no audio"); } });
    const stream = {} as MediaStream;
    expect(await createLeveller().createProcessedStream(stream)).toBe(stream);
  });

  it("reads a stored volume as dB in range, and a 24 Nov preset at the dB that sounds the same", () => {
    expect(["normal", "louder", "loudest"].map(callerVolumeDb)).toEqual([-2, 7, 12]);
    expect(["-12", "0", "4", "12", 3, "2.6"].map(callerVolumeDb)).toEqual([-12, 0, 4, 12, 3, 3]);
    expect(["40", -40].map(callerVolumeDb)).toEqual([12, -12]);
    expect([null, "", " ", "max", "toString", NaN, undefined].map(callerVolumeDb)).toEqual(Array(7).fill(CALLER_VOLUME.initial));
  });

  it("each dB step turns the gain one dB, nothing else moves, and speech below the knee is never shaped", () => {
    const db = (gain: number) => 20 * Math.log10(gain);
    for (let v = CALLER_VOLUME.min; v < CALLER_VOLUME.max; v++) expect(db(chainParams(v + 1).gain) - db(chainParams(v).gain)).toBeCloseTo(1);
    expect(chainParams(30).gain).toBe(chainParams(CALLER_VOLUME.max).gain);
    const { gain: _low, ...low } = chainParams(-12), { gain: _high, ...high } = chainParams(12);
    expect(high).toEqual(low);
    const { curve } = high;
    for (let i = 0; i < curve.length; i++) {
      const x = i / 512 - 1;
      if (Math.abs(x) <= 0.9) expect(curve[i]).toBeCloseTo(x, 6);
      expect(Math.abs(curve[i])).toBeLessThan(0.99);
    }
  });
});
