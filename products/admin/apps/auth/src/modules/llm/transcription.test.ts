import { describe, expect, it } from "vitest";
import { transcribeViaOpenAiCompatible, TranscribeUpstreamError } from "./transcription";

const config = { baseUrl: "https://api.groq.test/openai/v1/", apiKey: "gsk_x" } as Parameters<typeof transcribeViaOpenAiCompatible>[0];
const input = { audio: new Uint8Array([82, 73, 70, 70]), language: "en", temperature: 0, prompt: "Codefox" };

function answering(response: Response | Error, seen: { url?: string; form?: FormData; headers?: unknown } = {}) {
  return (async (url: string, init: RequestInit) => {
    seen.url = url;
    seen.form = init.body as FormData;
    seen.headers = init.headers;
    if (response instanceof Error) throw response;
    return response;
  }) as unknown as typeof fetch;
}
const fail = (fetchImpl: typeof fetch, timeoutMs = 1000) =>
  transcribeViaOpenAiCompatible(config, "whisper-large-v3-turbo", input, { fetchImpl, timeoutMs }).then(
    () => { throw new Error("expected a failure"); },
    (e: unknown) => e as TranscribeUpstreamError,
  );

describe("transcribeViaOpenAiCompatible", () => {
  it("asks the vendor for verbose segments at <base>/audio/transcriptions and keeps Whisper's own fields", async () => {
    const seen: { url?: string; form?: FormData; headers?: unknown } = {};
    const body = { language: "en", duration: 2, segments: [{ start: 0, end: 2, text: " hi", avg_logprob: -0.2, no_speech_prob: 0.1, extra: 1 }, { start: "x" }] };
    const result = await transcribeViaOpenAiCompatible(config, "whisper-large-v3-turbo", { ...input, file: { name: "audio.mp3", type: "audio/mpeg" } },
      { fetchImpl: answering(new Response(JSON.stringify(body), { status: 200 }), seen) });
    expect(seen.url).toBe("https://api.groq.test/openai/v1/audio/transcriptions");
    expect(seen.headers).toEqual({ authorization: "Bearer gsk_x" });
    expect(seen.form?.get("model")).toBe("whisper-large-v3-turbo");
    expect(seen.form?.get("response_format")).toBe("verbose_json");
    expect(seen.form?.get("timestamp_granularities[]")).toBe("segment");
    expect(seen.form?.get("prompt")).toBe("Codefox");
    expect((seen.form?.get("file") as File).name).toBe("audio.mp3");
    expect(result).toEqual({ language: "en", duration: 2, segments: [{ start: 0, end: 2, text: " hi", avg_logprob: -0.2, no_speech_prob: 0.1 }] });
  });

  it("error leak: every failure is a fixed code, never the vendor's body", async () => {
    const e = await fail(answering(new Response("your prompt 'Project Falcon' was refused", { status: 400 })));
    expect(e).toBeInstanceOf(TranscribeUpstreamError);
    expect(e.code).toBe("upstream_400");
    expect(e.message).toBe("upstream_400");
  });

  it("passes a 429's retry-after on only when it is a plain seconds count", async () => {
    expect(await fail(answering(new Response("", { status: 429, headers: { "retry-after": "12" } })))).toMatchObject({ code: "upstream_rate_limited", retryAfter: "12" });
    const dated = await fail(answering(new Response("", { status: 429, headers: { "retry-after": "Wed, 21 Oct 2026 07:28:00 GMT" } })));
    expect(dated.code).toBe("upstream_rate_limited");
    expect(dated.retryAfter).toBeUndefined();
  });

  it("tells a timeout from an unreachable vendor, and an answer without segments is malformed", async () => {
    const hang = ((_u: string, init: RequestInit) =>
      new Promise((_, reject) => init.signal!.addEventListener("abort", () => reject(init.signal!.reason)))) as unknown as typeof fetch;
    expect((await fail(hang, 10)).code).toBe("upstream_timeout");
    expect((await fail(answering(new TypeError("fetch failed")))).code).toBe("upstream_unreachable");
    expect((await fail(answering(new Response('{"text":"no segments"}', { status: 200 })))).code).toBe("upstream_malformed");
    expect((await fail(answering(new Response("<html>", { status: 200, headers: { "content-type": "application/json" } })))).code).toBe("upstream_malformed");
  });
});
