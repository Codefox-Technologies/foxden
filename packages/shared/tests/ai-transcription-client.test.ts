import { describe, expect, it } from "vitest";
import { AiError } from "../src/ai/core.ts";
import {
  postTranscription,
  readTranscription,
  TranscriptionError,
  transcriptionForm,
  type TranscriptionRequest,
} from "../src/ai/transcribe.ts";

const request: TranscriptionRequest = {
  url: "https://stt.test/openai/v1/audio/transcriptions",
  apiKey: "gsk_test",
  model: "whisper-large-v3-turbo",
  file: new Blob([new Uint8Array([1, 2, 3])], { type: "audio/wav" }),
  fileName: "audio.wav",
  timestampGranularities: ["segment"],
  language: "en",
  temperature: 0,
  prompt: "Codefox, Fennec",
};

type Call = { url: string; init: RequestInit & { dispatcher?: unknown } };
function fake(...answers: (Response | Error)[]) {
  const calls: Call[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const next = answers.shift();
    if (!next) throw new Error("no more answers");
    if (next instanceof Error) throw next;
    return next;
  }) as unknown as typeof fetch;
  return { calls, fetchImpl };
}
const names = (form: FormData) => {
  const out: string[] = [];
  form.forEach((_value, key) => out.push(key));
  return out;
};
/** The failure a call ends in; a success is the test's failure. */
const failure = (p: Promise<unknown>) =>
  p.then(
    () => { throw new Error("expected a failure"); },
    (e: unknown) => e as TranscriptionError,
  );
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

describe("postTranscription", () => {
  it("builds the multipart form the four clients built, file last", () => {
    const form = transcriptionForm(request);
    expect(names(form)).toEqual(["model", "response_format", "timestamp_granularities[]", "language", "temperature", "prompt", "file"]);
    expect(form.get("response_format")).toBe("verbose_json");
    expect(form.get("temperature")).toBe("0");
    expect((form.get("file") as File).name).toBe("audio.wav");
    // A single-model server: no model, no granularities, no prompt.
    const bare = transcriptionForm({ url: request.url, file: request.file, fileName: "a.wav", responseFormat: "json" });
    expect(names(bare)).toEqual(["response_format", "file"]);
  });

  it("POSTs with the bearer key, or no authorization at all without one, and passes a dispatcher through", async () => {
    const { calls, fetchImpl } = fake(json({ text: "hi" }), json({ text: "hi" }));
    const dispatcher = { an: "agent" };
    await postTranscription(request, { timeoutMs: 1000, fetchImpl, dispatcher });
    expect(calls[0]!.url).toBe(request.url);
    expect(calls[0]!.init.headers).toEqual({ authorization: "Bearer gsk_test" });
    expect(calls[0]!.init.dispatcher).toBe(dispatcher);
    await postTranscription({ ...request, apiKey: undefined }, { timeoutMs: 1000, fetchImpl });
    expect(calls[1]!.init.headers).toEqual({});
    expect("dispatcher" in calls[1]!.init).toBe(false);
  });

  it("error leak: a vendor's error body never reaches the message, and is read only when asked, cut short", async () => {
    const leak = "invalid prompt 'ACME secret merger' sk-live-123";
    const { fetchImpl } = fake(new Response(leak, { status: 400 }), new Response(`${leak}\n\n${"x".repeat(500)}`, { status: 400 }));
    const quiet = await failure(postTranscription(request, { timeoutMs: 1000, fetchImpl, provider: "groq" }));
    expect(quiet).toBeInstanceOf(TranscriptionError);
    expect(quiet).toBeInstanceOf(AiError);
    const q = quiet;
    expect(q.message).toBe("groq_400");
    expect(q.kind).toBe("bad_request");
    expect(q.detail).toBeUndefined();
    expect(JSON.stringify({ ...q, message: q.message })).not.toContain("ACME");
    const told = await failure(postTranscription(request, { timeoutMs: 1000, fetchImpl, provider: "groq", errorBodyChars: 40 }));
    expect(told.message).toBe("groq_400");
    expect(told.detail).toBe(leak.slice(0, 40));
  });

  it("maps a status onto the suite's kinds and keeps a retry-after that is seconds or a date, dropping anything else", async () => {
    const { fetchImpl } = fake(
      new Response("", { status: 429, headers: { "retry-after": "7" } }),
      new Response("", { status: 503, headers: { "retry-after": "Wed, 21 Oct 2026 07:28:00 GMT" } }),
      new Response("", { status: 429, headers: { "retry-after": "soon <script>" } }),
      new Response("", { status: 401 }),
    );
    const go = () => failure(postTranscription(request, { timeoutMs: 1000, fetchImpl }));
    const a = await go();
    expect([a.kind, a.status, a.retryAfter, a.answered, a.message]).toEqual(["rate_limit", 429, "7", true, "stt_429"]);
    const b = await go();
    expect([b.kind, b.retryAfter]).toEqual(["overloaded", "Wed, 21 Oct 2026 07:28:00 GMT"]);
    expect((await go()).retryAfter).toBeUndefined();
    expect((await go()).kind).toBe("auth");
  });

  it("a transport failure is unanswered, with the system code under fetch's TypeError", async () => {
    const refused = Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } });
    const { fetchImpl } = fake(refused);
    const e = (await postTranscription(request, { timeoutMs: 1000, fetchImpl, provider: "parakeet" }).catch((x: unknown) => x)) as TranscriptionError;
    expect([e.kind, e.message, e.answered, e.transportCode]).toEqual(["upstream", "parakeet_unreachable", false, "ECONNREFUSED"]);
  });

  it("its own deadline is a timeout; the caller's own abort rethrows as it came", async () => {
    const hang = ((_url: string, init: RequestInit) =>
      new Promise((_, reject) => init.signal!.addEventListener("abort", () => reject(init.signal!.reason)))) as unknown as typeof fetch;
    const timedOut = (await postTranscription(request, { timeoutMs: 10, fetchImpl: hang }).catch((x: unknown) => x)) as TranscriptionError;
    expect([timedOut.kind, timedOut.message, timedOut.answered]).toEqual(["timeout", "stt_timeout", false]);

    const mine = new AbortController();
    const reason = new Error("job cancelled");
    const pending = postTranscription(request, { timeoutMs: 10_000, fetchImpl: hang, signal: mine.signal }).catch((x: unknown) => x);
    mine.abort(reason);
    expect(await pending).toBe(reason);
  });

  it("never retries unless asked; under a policy, resends a fresh form for a busy provider only", async () => {
    const once = fake(new Response("", { status: 429 }));
    await expect(postTranscription(request, { timeoutMs: 1000, fetchImpl: once.fetchImpl })).rejects.toThrow("stt_429");
    expect(once.calls).toHaveLength(1);

    const policy = { attempts: 3, baseDelayMs: 1, maxDelayMs: 5, retryOn: ["rate_limit", "overloaded"] as const };
    const busy = fake(new Response("", { status: 503 }), new Response("", { status: 429, headers: { "retry-after": "0" } }), json({ text: "ok" }));
    const answer = await postTranscription(request, { timeoutMs: 1000, fetchImpl: busy.fetchImpl, retry: policy });
    expect(answer.body).toBe('{"text":"ok"}');
    expect(busy.calls).toHaveLength(3);
    expect(busy.calls[0]!.init.body).not.toBe(busy.calls[1]!.init.body);

    const refused = fake(new Response("", { status: 400 }), json({ text: "never" }));
    await expect(postTranscription(request, { timeoutMs: 1000, fetchImpl: refused.fetchImpl, retry: policy })).rejects.toThrow("stt_400");
    expect(refused.calls).toHaveLength(1);
  });
});

describe("readTranscription", () => {
  it("reads a verbose answer, dropping malformed segments and words one by one", () => {
    const t = readTranscription({
      contentType: "application/json; charset=utf-8",
      body: JSON.stringify({
        text: " hello there ",
        language: "english",
        duration: 3.5,
        segments: [
          { start: 0, end: 1.2, text: " hello", avg_logprob: -0.1, no_speech_prob: 0.02, speaker: "SPEAKER_00" },
          { start: "0", end: 2, text: "bad" },
          null,
          { start: 1.2, end: 3.5, text: " there", speaker: 1 },
        ],
        words: [{ start: 0, end: 0.5, word: "hello", probability: 0.9 }, { start: 0.6, end: 1, text: "there", confidence: 0.8 }, { start: 1, word: "x" }],
      }),
    });
    expect(t).toEqual({
      text: " hello there ",
      language: "english",
      duration: 3.5,
      segments: [
        { start: 0, end: 1.2, text: " hello", avg_logprob: -0.1, no_speech_prob: 0.02, speaker: "SPEAKER_00" },
        { start: 1.2, end: 3.5, text: " there", speaker: 1 },
      ],
      words: [{ start: 0, end: 0.5, text: "hello", confidence: 0.9 }, { start: 0.6, end: 1, text: "there", confidence: 0.8 }],
    });
  });

  it("tells a plain json answer (no segments) from a verbose one, reads plain text as text, and refuses JSON that is not", () => {
    expect(readTranscription({ contentType: "application/json", body: '{"text":"hi"}' })).toMatchObject({ text: "hi", segments: null, words: null });
    expect(readTranscription({ contentType: "text/plain", body: "just words\n" })).toEqual({ text: "just words\n", language: null, duration: null, segments: null, words: null });
    expect(readTranscription({ contentType: "application/json", body: "<html>" })).toBeNull();
    expect(readTranscription({ contentType: "application/json", body: "[1]" })).toBeNull();
    expect(readTranscription({ contentType: "application/json", body: '{"duration":-1}' })).toMatchObject({ duration: null, text: null });
  });
});
