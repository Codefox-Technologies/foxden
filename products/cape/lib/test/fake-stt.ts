import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { TRANSCRIBE_META_HEADER } from "@codefox/shared/ai/core.ts";
import { channelSamples, parseWav, rms, tonePower } from "@/lib/recording/wav";

/**
 * A loopback fake of the Codefox Admin gateway's transcriber (plan 05 A1), like `./fake-telnyx.ts` is of Telnyx:
 * Admin's `POST /api/llm/transcribe` (the WAV as the body, the metadata in the `x-codefox-transcribe` header, Whisper's
 * segments back with the model Admin says heard it, `model`). It also still answers ElevenLabs' `POST /v1/speech-to-text`
 * and Groq's `POST /openai/v1/audio/transcriptions` in each vendor's own JSON, so a test can show Cape never calls them.
 * Every request is recorded — path, query, headers, form fields (the gateway's metadata, parsed) and what the WAV held —
 * so a test can show exactly what would have left the box, and that nothing did.
 *
 * It "hears" by tone, so a test knows the words without a real model: in 100 ms windows, a run of 1 kHz is the caller
 * ("caller words alpha"), 2 kHz the agent ("agent words bravo"), and 3 kHz the hold chime ("hold music chime" — a
 * transcript holding it means hold was not cut). `mode` scripts the failures: `down` (503), `refuse` (400), `slow`
 * (answers after `slowMs`, so a test can act mid-request), and Admin's own `limited` (429 `daily_call_limit_exceeded`).
 */
export interface SttRequestSeen {
  path: string; query: URLSearchParams; headers: Record<string, string | undefined>; fields: Record<string, string>;
  wav: { durationMs: number; channels: number; sampleRate: number } | null;
}
export interface FakeStt {
  url: string; requests: SttRequestSeen[];
  mode: "ok" | "down" | "refuse" | "slow" | "limited"; slowMs: number;
  /** The model the gateway says heard the audio. */
  model: string;
  /** Called while a request is held (`slow`), before it is answered. */
  during: (() => Promise<void>) | null;
  reset(): void; close(): Promise<void>;
}

const VOICES: [number, string][] = [[1000, "caller words alpha"], [2000, "agent words bravo"], [3000, "hold music chime"]];

/** What the fake hears: runs of one tone, in seconds from the start of the file. */
export function heardRuns(wav: Buffer): { start: number; end: number; text: string }[] {
  const info = parseWav(wav), samples = channelSamples(wav, info, 0), size = Math.round(info.sampleRate / 10);
  const runs: { start: number; end: number; text: string }[] = [];
  for (let from = 0, w = 0; from + size <= info.frames; from += size, w++) {
    if (rms(samples, from, from + size) < 0.01) continue;
    const [, text] = VOICES.map(([hz, t]) => [tonePower(samples, info.sampleRate, hz, from, from + size), t] as const).sort((a, b) => b[0] - a[0])[0];
    const last = runs.at(-1), start = w / 10;
    if (last && last.text === text && start - last.end < 0.35) last.end = start + 0.1;
    else runs.push({ start, end: start + 0.1, text });
  }
  return runs.map(r => ({ start: Math.round(r.start * 10) / 10, end: Math.round(r.end * 10) / 10, text: r.text }));
}

export async function startFakeStt(): Promise<FakeStt> {
  const server: Server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const headers = Object.fromEntries(Object.entries(req.headers).map(([k, v]) => [k, Array.isArray(v) ? v.join(",") : v]));
    const gateway = url.pathname === "/api/llm/transcribe";
    const form = gateway ? null : await new Request(url, { method: "POST", headers: headers as Record<string, string>, body: Buffer.concat(chunks) }).formData().catch(() => null);
    const fields: Record<string, string> = {};
    let wav: Buffer | null = gateway ? Buffer.concat(chunks) : null;
    if (gateway) for (const [key, value] of Object.entries(JSON.parse(headers[TRANSCRIBE_META_HEADER] ?? "{}") as Record<string, unknown>)) fields[key] = String(value);
    form?.forEach((value, key) => { if (typeof value === "string") fields[key] = value; });
    const file = form?.get("file");
    if (file && typeof file !== "string") wav = Buffer.from(await file.arrayBuffer());
    const info = wav ? parseWav(wav) : null;
    fake.requests.push({ path: url.pathname, query: url.searchParams, headers, fields, wav: info && { durationMs: info.durationMs, channels: info.channels, sampleRate: info.sampleRate } });
    const send = (status: number, body: unknown) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
    if (fake.mode === "down") return send(503, { detail: "unavailable" });
    if (fake.mode === "refuse") return send(400, { detail: { status: "invalid_audio" } });
    if (fake.mode === "limited") return send(429, { error: "daily_call_limit_exceeded" });
    if (fake.mode === "slow") { await new Promise(r => setTimeout(r, fake.slowMs)); await fake.during?.(); }
    const runs = wav ? heardRuns(wav) : [];
    if (url.pathname === "/v1/speech-to-text") {
      const words = runs.flatMap((r, i) => [...(i ? [{ text: " ", type: "spacing" }] : []), { text: `${r.text}.`, type: "word", start: r.start, end: r.end, logprob: -0.05 }]);
      return send(200, { language_code: "eng", language_probability: 0.99, text: runs.map(r => r.text).join(". "), words, transcription_id: "fake" });
    }
    if (gateway) return send(200, { v: Number(fields.v ?? 1), model: fake.model, provider: "groq", language: "english", duration: info ? info.durationMs / 1000 : null, latencyMs: 5,
      segments: runs.map(r => ({ start: r.start, end: r.end, text: ` ${r.text}`, avg_logprob: -0.1, no_speech_prob: 0.01 })) });
    if (url.pathname === "/openai/v1/audio/transcriptions")
      return send(200, { task: "transcribe", language: "english", text: runs.map(r => r.text).join(" "),
        segments: runs.map((r, id) => ({ id, start: r.start, end: r.end, text: ` ${r.text}`, avg_logprob: -0.1, no_speech_prob: 0.01 })) });
    send(404, { detail: "not found" });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const fake: FakeStt = {
    url: `http://127.0.0.1:${port}`, requests: [], mode: "ok", slowMs: 0, model: "whisper-large-v3-turbo", during: null,
    reset() { fake.requests.length = 0; fake.mode = "ok"; fake.slowMs = 0; fake.model = "whisper-large-v3-turbo"; fake.during = null; },
    close: () => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }),
  };
  return fake;
}
