/**
 * Tier 1 diarization rig: synthetic WebRTC loopback (no Google, no accounts).
 *
 * Two in-page RTCPeerConnections carry two real Opus audio tracks (espeak
 * speech fixtures via WebAudio). The receivers get a shimmed
 * getContributingSources() whose CSRC this orchestrator scripts, and the REAL
 * Phase 3 page tap (meetAudioDemuxInitScript) ships frames to the REAL
 * participant-audio lane. Assertions cover the crosstalk moment — the thing
 * Phase 3 exists to fix.
 *
 * Run: npm run rig:tier1        (fake duration-echo transcriber)
 *      RIG_STT_HTTP_URL=http://127.0.0.1:9000/v1/audio/transcriptions \
 *        npm run rig:tier1      (real STT; asserts actual words)
 *
 * Exit code 0 = verdict PASS. Non-zero = a listed assertion failed.
 */
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { chromium } from "playwright";
import { startParticipantAudioLane } from "../src/worker/demux/lane.js";
import type { TranscriptSegment } from "../src/types.js";
import { meetAudioDemuxInitScript } from "../src/worker/join/meetAudioDemux.js";
import type { SttResult } from "../src/worker/stt/index.js";

const pexec = promisify(execFile);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Runs inside the rig page. Serialized with fn.toString() into a composed
 * string that carries the __name shim — keep it fully self-contained.
 *
 * Sender audio is produced with MediaStreamTrackGenerator (timer-driven
 * AudioData writes), NOT WebAudio: headless Chromium's AudioContext reports
 * "running" but does not actually pump a MediaStreamAudioDestinationNode, so
 * a WebAudio sender emits zero RTP. Idle tracks write silence frames — which
 * also mirrors Meet's always-transmitting virtual streams.
 */
async function rigPageSetup({ a64, b64 }: { a64: string; b64: string }): Promise<void> {
  const g = globalThis as unknown as Record<string, unknown>;

  // Minimal WAV parse (16-bit PCM mono, chunk scan for "data").
  const wavToF32 = (b64s: string): Float32Array => {
    const bin = atob(b64s);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const view = new DataView(bytes.buffer);
    let offset = 12;
    while (offset + 8 <= bytes.length) {
      const id = String.fromCharCode(bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]);
      const size = view.getUint32(offset + 4, true);
      if (id === "data") {
        const samples = new Float32Array(size / 2);
        for (let i = 0; i < samples.length; i++) {
          samples[i] = view.getInt16(offset + 8 + i * 2, true) / 32_768;
        }
        return samples;
      }
      offset += 8 + size + (size % 2);
    }
    throw new Error("no data chunk");
  };
  const clips = { a: wavToF32(a64), b: wavToF32(b64) };

  const RATE = 48_000;
  const TICK_MS = 100;
  const TICK_FRAMES = (RATE * TICK_MS) / 1000;
  const Generator = (g as { MediaStreamTrackGenerator?: new (init: { kind: string }) => MediaStreamTrack & { writable: WritableStream } }).MediaStreamTrackGenerator;
  if (!Generator) throw new Error("MediaStreamTrackGenerator unavailable");

  const makeFeeder = () => {
    const track = new Generator({ kind: "audio" });
    const writer = (track as unknown as { writable: WritableStream }).writable.getWriter();
    const state = { clip: null as Float32Array | null, offset: 0, timestampUs: 0 };
    setInterval(() => {
      const data = new Float32Array(TICK_FRAMES); // silence by default
      if (state.clip) {
        const remaining = state.clip.length - state.offset;
        const n = Math.min(TICK_FRAMES, remaining);
        data.set(state.clip.subarray(state.offset, state.offset + n));
        state.offset += n;
        if (state.offset >= state.clip.length) {
          state.clip = null;
          state.offset = 0;
        }
      }
      const AudioDataCtor = (g as { AudioData?: new (init: object) => object }).AudioData!;
      void writer.write(
        new AudioDataCtor({
          format: "f32-planar",
          sampleRate: RATE,
          numberOfFrames: TICK_FRAMES,
          numberOfChannels: 1,
          timestamp: state.timestampUs,
          data,
        })
      );
      state.timestampUs += TICK_MS * 1000;
    }, TICK_MS);
    return { track, state };
  };
  const feedA = makeFeeder();
  const feedB = makeFeeder();

  const pc1 = new RTCPeerConnection();
  const pc2 = new RTCPeerConnection();
  pc1.onicecandidate = (e) => e.candidate && pc2.addIceCandidate(e.candidate);
  pc2.onicecandidate = (e) => e.candidate && pc1.addIceCandidate(e.candidate);
  const receivers: RTCRtpReceiver[] = [];
  const receiverReady = new Promise<void>((resolve) => {
    pc2.ontrack = (e) => {
      // Keep a muted playout sink attached — remote decode is sink-driven in
      // Chromium; Meet's own UI plays this role on the real page.
      const el = document.createElement("audio");
      el.muted = true;
      el.autoplay = true;
      el.srcObject = new MediaStream([e.track]);
      document.body.appendChild(el);
      void el.play().catch(() => {});
      receivers.push(e.receiver);
      if (receivers.length === 2) resolve();
    };
  });
  pc1.addTrack(feedA.track, new MediaStream([feedA.track]));
  pc1.addTrack(feedB.track, new MediaStream([feedB.track]));
  const offer = await pc1.createOffer();
  await pc1.setLocalDescription(offer);
  await pc2.setRemoteDescription(offer);
  const answer = await pc2.createAnswer();
  await pc2.setLocalDescription(answer);
  await pc1.setRemoteDescription(answer);
  await receiverReady;

  // Scripted contributing sources: __rigCsrc[k] = current CSRC (0 = idle).
  const rigCsrc: Record<number, number> = { 0: 0, 1: 0 };
  g.__rigCsrc = rigCsrc;
  receivers.forEach((receiver, k) => {
    (receiver as unknown as Record<string, unknown>).getContributingSources = () => {
      const source = rigCsrc[k];
      if (!source) return [];
      return [{ source, audioLevel: 0.5, timestamp: performance.now() }];
    };
    (g.__cfxAudioTap as (r: RTCRtpReceiver, id: string) => void)(receiver, `rig-r${k}`);
  });

  g.__rigPlay = (which: "a" | "b") => {
    const feeder = which === "a" ? feedA : feedB;
    feeder.state.clip = clips[which];
    feeder.state.offset = 0;
    return (clips[which].length / RATE) * 1000;
  };

  g.__rigDebug = async () => {
    const inbound: Record<string, unknown>[] = [];
    const stats = await pc2.getStats();
    stats.forEach((report) => {
      if (report.type === "inbound-rtp") {
        inbound.push({
          kind: (report as unknown as { kind?: string }).kind,
          packetsReceived: (report as unknown as { packetsReceived?: number }).packetsReceived,
          audioLevel: (report as unknown as { audioLevel?: number }).audioLevel,
        });
      }
    });
    return {
      pc1: { conn: pc1.connectionState, ice: pc1.iceConnectionState },
      pc2: { conn: pc2.connectionState, ice: pc2.iceConnectionState },
      tracks: receivers.map((r) => ({
        muted: r.track?.muted,
        readyState: r.track?.readyState,
        syncSources: r.getSynchronizationSources ? r.getSynchronizationSources().length : -1,
      })),
      inbound,
    };
  };
  console.log(
    `[rig-page] ready: receivers=${receivers.length} durA=${Math.round(
      (clips.a.length / RATE) * 1000
    )}ms durB=${Math.round((clips.b.length / RATE) * 1000)}ms`
  );
}

const CSRC_A = 101;
const CSRC_B = 202;
const DEV_A = "rig-device-a";
const DEV_B = "rig-device-b";

interface Verdict {
  name: string;
  pass: boolean;
  detail: string;
}

async function speechWav(dir: string, name: string, text: string, voice: string): Promise<string> {
  const raw = join(dir, `${name}-raw.wav`);
  const out = join(dir, `${name}.wav`);
  await pexec("espeak-ng", ["-v", voice, "-s", "150", "-w", raw, text]);
  // 48k mono — what a Meet receiver track decodes at.
  await pexec("ffmpeg", ["-loglevel", "error", "-i", raw, "-ar", "48000", "-ac", "1", "-y", out]);
  await rm(raw, { force: true });
  return out;
}

async function main(): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), "rig-tier1-"));
  // Self-contained STT client: the production http backend reads its URL from
  // config at module-import time, long before this script could set an env var.
  const sttUrl = process.env.RIG_STT_HTTP_URL ?? "";
  const rigHttpTranscribe = async (wavPath: string): Promise<SttResult> => {
    const form = new FormData();
    form.append("file", new Blob([await readFile(wavPath)], { type: "audio/wav" }), "u.wav");
    form.append("response_format", "json");
    const resp = await fetch(sttUrl, { method: "POST", body: form, signal: AbortSignal.timeout(120_000) });
    if (!resp.ok) throw new Error(`stt http ${resp.status}`);
    const body = (await resp.json()) as { text?: string };
    return { text: (body.text ?? "").trim() };
  };

  // Distinct phrases so real-STT mode can assert attribution by content.
  const wavA = await speechWav(
    dir,
    "a",
    "The quick brown fox jumps over the lazy dog while counting one two three four five.",
    "en-us"
  );
  const wavB = await speechWav(
    dir,
    "b",
    "Meanwhile the second speaker recites the alphabet alpha bravo charlie delta echo foxtrot.",
    "en-gb"
  );

  const segments: TranscriptSegment[] = [];
  const captureStartMs = Date.now();
  const fakeTranscribe = async (wavPath: string) => {
    const wav = await readFile(wavPath);
    // Utterances go out at their native rate, so read it from the header.
    const durationMs = Math.round(((wav.length - 44) / 2 / wav.readUInt32LE(24)) * 1000);
    return { text: `spoken ${durationMs}ms` };
  };
  const lane = await startParticipantAudioLane({
    token: "rig-tier1",
    identity: {
      identityForSource: (s) =>
        s === CSRC_A ? { deviceId: DEV_A } : s === CSRC_B ? { deviceId: DEV_B } : null,
      speakerIdForDevice: (d) => `rig:device:${d}`,
      labelForDevice: (d) => (d === DEV_A ? "Rig Speaker A" : "Rig Speaker B"),
      isBound: () => true,
    },
    transcribe: sttUrl ? rigHttpTranscribe : fakeTranscribe,
    onSegment: async (seg) => {
      segments.push(seg);
      console.log(
        `[rig] segment ${seg.id} t=${seg.t}s speaker="${seg.speaker}" ${seg.speakerId ?? "-"} :: ${seg.text}`
      );
    },
    captureStartMs,
    sttConcurrency: 2,
    utterance: {
      rmsThreshold: 0.0075,
      silenceMs: 700,
      minSpeechMs: 350,
      maxUtteranceMs: 28_000,
      preRollMs: 300,
    },
  });

  const browser = await chromium.launch({
    headless: true,
    args: ["--autoplay-policy=no-user-gesture-required", "--use-fake-ui-for-media-stream"],
  });
  const page = await browser.newPage();
  page.on("console", (msg) => {
    if (msg.text().startsWith("[rig-page]")) console.log(msg.text());
  });
  await page.addInitScript({
    content: meetAudioDemuxInitScript({
      wsUrl: lane.wsUrl,
      heartbeatMs: 1_000,
      contributorPollMs: 100,
      batchMs: 120,
      csrcStaleMs: 500,
    }),
  });
  await page.goto("data:text/html,<html><body>rig</body></html>");

  // In-page: two loopback PCs, two WebAudio-fed tracks, shimmed contributing
  // sources driven by window.__rigCsrc, real tap invoked per receiver.
  // Serialized as a composed string with the __name shim OUTSIDE the function
  // — the production installers' pattern; a shim declared inside gets renamed
  // by esbuild and the injected references still point at module scope.
  await page.evaluate(
    `(() => {
      var __name = (fn) => fn;
      return (${rigPageSetup.toString()})(${JSON.stringify({
        a64: (await readFile(wavA)).toString("base64"),
        b64: (await readFile(wavB)).toString("base64"),
      })});
    })()`
  );

  const setCsrc = (receiver: number, csrc: number) =>
    page.evaluate(
      ([k, v]) => {
        (globalThis as unknown as { __rigCsrc: Record<number, number> }).__rigCsrc[k] = v;
      },
      [receiver, csrc]
    );
  const play = (which: "a" | "b") =>
    page.evaluate((w) => (globalThis as unknown as { __rigPlay(w: string): number }).__rigPlay(w), which);

  const marks: Record<string, number> = {};
  const mark = (name: string) => {
    marks[name] = (Date.now() - captureStartMs) / 1000;
    console.log(`[rig] ${name} @ ${marks[name].toFixed(1)}s`);
  };

  await sleep(1_500); // let the tap's WS connect + heartbeats start
  console.log(
    "[rig] debug",
    JSON.stringify(await page.evaluate(() => (globalThis as never as { __rigDebug(): unknown }).__rigDebug()))
  );

  mark("a-solo");
  await setCsrc(0, CSRC_A);
  const durA = await play("a");
  await sleep(durA + 200);
  await setCsrc(0, 0);
  await sleep(1_200); // > silenceMs → utterance closes

  mark("b-solo");
  await setCsrc(1, CSRC_B);
  const durB = await play("b");
  await sleep(durB + 200);
  await setCsrc(1, 0);
  await sleep(1_200);

  mark("crosstalk");
  await setCsrc(0, CSRC_A);
  await setCsrc(1, CSRC_B);
  await Promise.all([play("a"), play("b")]);
  await sleep(Math.max(durA, durB) + 200);
  await setCsrc(0, 0);
  await setCsrc(1, 0);
  mark("crosstalk-end");
  await sleep(1_500);

  // Judge coverage only after stop() drains the pool — covered() correctly
  // refuses windows with in-flight STT jobs (that IS the anti-loss design),
  // and real whisper takes seconds per utterance.
  await lane.stop();
  const coveredMain = lane.covered(
    captureStartMs + 2_000,
    captureStartMs + (marks["crosstalk-end"] - 1) * 1000
  );
  const diagnostics = lane.diagnostics() as Record<string, unknown>;
  console.log(`[rig] diagnostics ${JSON.stringify(diagnostics)}`);
  await browser.close();
  await rm(dir, { recursive: true, force: true });

  const bySpeaker = (id: string) => segments.filter((s) => s.speakerId === `rig:device:${id}`);
  const aSegs = bySpeaker(DEV_A);
  const bSegs = bySpeaker(DEV_B);
  const inWindow = (list: TranscriptSegment[], from: number, to: number) =>
    list.filter((s) => s.t >= from - 1 && s.t <= to + 1);
  const crosstalkA = inWindow(aSegs, marks["crosstalk"], marks["crosstalk-end"]);
  const crosstalkB = inWindow(bSegs, marks["crosstalk"], marks["crosstalk-end"]);

  const verdicts: Verdict[] = [
    {
      name: "device A attributed",
      pass: aSegs.length >= 2,
      detail: `${aSegs.length} segment(s) for ${DEV_A} (want solo + crosstalk)`,
    },
    {
      name: "device B attributed",
      pass: bSegs.length >= 2,
      detail: `${bSegs.length} segment(s) for ${DEV_B}`,
    },
    {
      name: "solo ordering",
      pass:
        aSegs.length > 0 &&
        bSegs.length > 0 &&
        Math.abs(aSegs[0].t - marks["a-solo"]) < 2 &&
        Math.abs(bSegs[0].t - marks["b-solo"]) < 2,
      detail: `first A t=${aSegs[0]?.t} (mark ${marks["a-solo"]?.toFixed(1)}), first B t=${bSegs[0]?.t} (mark ${marks["b-solo"]?.toFixed(1)})`,
    },
    {
      name: "crosstalk separated (the Phase 3 claim)",
      pass: crosstalkA.length >= 1 && crosstalkB.length >= 1,
      detail: `overlap window [${marks["crosstalk"]?.toFixed(1)}, ${marks["crosstalk-end"]?.toFixed(1)}]s → A:${crosstalkA.length} B:${crosstalkB.length}`,
    },
    {
      name: "labels late-bound",
      pass:
        aSegs.every((s) => s.speaker === "Rig Speaker A") &&
        bSegs.every((s) => s.speaker === "Rig Speaker B"),
      detail: "speaker labels resolve per device",
    },
    {
      name: "coverage clean",
      pass: coveredMain === true && (diagnostics.unroutableSeconds as number) === 0,
      detail: `covered=${coveredMain} unroutableSeconds=${diagnostics.unroutableSeconds}`,
    },
    {
      name: "no lane failures",
      pass:
        (diagnostics.sttFailures as number) === 0 &&
        (diagnostics.emitFailures as number) === 0 &&
        (diagnostics.utteranceOverflow as number) === 0,
      detail: `sttFailures=${diagnostics.sttFailures} emitFailures=${diagnostics.emitFailures} overflow=${diagnostics.utteranceOverflow}`,
    },
  ];
  if (sttUrl) {
    verdicts.push({
      name: "real STT content attribution",
      pass:
        aSegs.some((s) => /fox|lazy|three/i.test(s.text)) &&
        bSegs.some((s) => /alpha|bravo|charlie/i.test(s.text)),
      detail: "device A says fox-phrase words, device B says alphabet words",
    });
  }

  let failed = 0;
  for (const v of verdicts) {
    console.log(`[rig] ${v.pass ? "PASS" : "FAIL"} — ${v.name}: ${v.detail}`);
    if (!v.pass) failed += 1;
  }
  console.log(
    failed === 0
      ? `[rig] VERDICT: PASS (${verdicts.length} checks)`
      : `[rig] VERDICT: FAIL (${failed}/${verdicts.length} checks failed)`
  );
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error("[rig] fatal:", err);
  process.exit(2);
});
