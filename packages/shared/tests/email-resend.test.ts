import { describe, expect, it } from "vitest";
import { escapeHtml } from "../src/email/html.ts";
import { MAX_ERROR_TEXT, ResendError, resendFetchClient, sendResendEmail } from "../src/email/resend.ts";

function recorder(response: () => Response | Promise<Response>) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetcher = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return response();
  }) as unknown as typeof fetch;
  return { calls, fetcher };
}

const mail = { from: "a@x.test", to: ["b@y.test"], subject: "s", html: "<p>h</p>", text: "h" };

describe("escapeHtml", () => {
  it("escapes all five, so a value is safe in content and in either quote", () => {
    expect(escapeHtml(`<a href='x' title="y">&</a>`)).toBe("&lt;a href=&#39;x&#39; title=&quot;y&quot;&gt;&amp;&lt;/a&gt;");
  });
});

describe("sendResendEmail", () => {
  it("posts the mail with the key, the idempotency key and a timeout, and returns Resend's id", async () => {
    const { calls, fetcher } = recorder(() => new Response(JSON.stringify({ id: "em_1" })));
    expect(await sendResendEmail(mail, { apiKey: "re_k", idempotencyKey: "job_1", fetcher })).toEqual({ id: "em_1" });
    expect(calls[0]!.url).toBe("https://api.resend.com/emails");
    const headers = calls[0]!.init.headers as Record<string, string>;
    expect(headers.authorization).toBe("Bearer re_k");
    expect(headers["idempotency-key"]).toBe("job_1");
    expect(calls[0]!.init.signal).toBeInstanceOf(AbortSignal);
    // The mail as given, finished: a text part from the HTML, and the headers that say a machine sent it.
    const sent = JSON.parse(String(calls[0]!.init.body));
    expect(sent).toMatchObject(mail);
    expect(sent.headers).toEqual({ "Auto-Submitted": "auto-generated", "X-Auto-Response-Suppress": "OOF, AutoReply" });
    expect(sent.text.trim()).not.toBe("");
  });

  it("sends no idempotency key when the caller has none, and honours a stand-in API", async () => {
    const { calls, fetcher } = recorder(() => new Response("{}"));
    await sendResendEmail(mail, { apiKey: "re_k", apiUrl: "http://stand-in.test/", fetcher });
    expect(calls[0]!.url).toBe("http://stand-in.test/emails");
    expect(calls[0]!.init.headers).not.toHaveProperty("idempotency-key");
  });

  it("sends attachments as base64", async () => {
    const { calls, fetcher } = recorder(() => new Response("{}"));
    await sendResendEmail({ ...mail, attachments: [{ filename: "a.txt", content: Buffer.from("hi") }] }, { apiKey: "k", fetcher });
    expect(JSON.parse(String(calls[0]!.init.body)).attachments).toEqual([{ filename: "a.txt", content: "aGk=" }]);
  });

  it("keeps at most MAX_ERROR_TEXT of a refusal: a provider's page never reaches a log whole", async () => {
    const page = `{"message":"bad from"}${"x".repeat(5000)}`;
    const { fetcher } = recorder(() => new Response(page, { status: 422 }));
    const error = await sendResendEmail(mail, { apiKey: "k", fetcher }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ResendError);
    expect((error as ResendError).status).toBe(422);
    expect((error as ResendError).body.length).toBe(MAX_ERROR_TEXT);
    expect((error as ResendError).message.length).toBeLessThan(MAX_ERROR_TEXT + 40);
  });

  it("reads the provider's own message from a JSON refusal", async () => {
    const { fetcher } = recorder(() => new Response(JSON.stringify({ name: "validation_error", message: "bad from" }), { status: 422 }));
    const error = (await sendResendEmail(mail, { apiKey: "k", fetcher }).catch((e: unknown) => e)) as ResendError;
    expect(error.providerMessage).toBe("bad from");
  });

  it("a network failure is a ResendError with no status", async () => {
    const fetcher = (async () => {
      throw new Error("ECONNRESET");
    }) as unknown as typeof fetch;
    const error = (await sendResendEmail(mail, { apiKey: "k", fetcher }).catch((e: unknown) => e)) as ResendError;
    expect(error).toBeInstanceOf(ResendError);
    expect(error.status).toBeUndefined();
    expect(error.message).toBe("ECONNRESET");
  });
});

describe("resendFetchClient", () => {
  it("answers in the SDK's { data, error } shape", async () => {
    const ok = recorder(() => new Response(JSON.stringify({ id: "em_2" })));
    expect(await resendFetchClient("k", { fetcher: ok.fetcher }).emails.send({ ...mail, text: "h" })).toEqual({ data: { id: "em_2" }, error: null });
    const refused = recorder(() => new Response(JSON.stringify({ message: "down" }), { status: 500 }));
    expect(await resendFetchClient("k", { fetcher: refused.fetcher }).emails.send({ ...mail, text: "h" })).toEqual({ data: null, error: { message: "down" } });
  });
});
