import { describe, expect, it } from "vitest";
import { checkEmailSet, senderDomain, verifyMailSender } from "./verify-mail";

/**
 * The mail key check, against a stand-in for Resend's `GET /domains`. Every key here is made up. The answers are
 * the shapes Resend gives: a list of domains with a status each, and a JSON refusal with a `name`.
 */

const KEY = "re_made_up_0123456789abcdefghij";

type Call = { url: string; init: RequestInit };

/** A fetch that answers every request with one response and keeps what it was asked. */
function resend(status: number, body: unknown): { fetcher: typeof fetch; calls: Call[] } {
  const calls: Call[] = [];
  const fetcher = (async (url: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
  }) as typeof fetch;
  return { fetcher, calls };
}

const domains = (...rows: [name: string, status: string][]) => ({
  object: "list",
  has_more: false,
  data: rows.map(([name, status]) => ({ id: `dom_${name}`, name, status })),
});

describe("senderDomain", () => {
  it("reads the domain of a bare address and of a named sender", () => {
    expect(senderDomain("hello@Company.com")).toBe("company.com");
    expect(senderDomain("Company Team <hello@mail.company.com>")).toBe("mail.company.com");
    expect(senderDomain("not an address")).toBe("");
  });
});

describe("verifyMailSender", () => {
  it("asks Resend for the account's domains with the key as a bearer token, and sends no mail", async () => {
    const { fetcher, calls } = resend(200, domains(["company.com", "verified"]));
    expect(await verifyMailSender({ apiKey: KEY, from: "hello@company.com" }, { fetcher })).toEqual({ status: "ok" });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("https://api.resend.com/domains?limit=100");
    expect(calls[0]!.init.method).toBe("GET");
    expect(calls[0]!.init.body).toBeUndefined();
    expect(new Headers(calls[0]!.init.headers).get("authorization")).toBe(`Bearer ${KEY}`);
  });

  it.each([
    [401, { statusCode: 401, name: "validation_error", message: "API key is invalid" }],
    [403, { statusCode: 403, name: "invalid_api_key", message: "API key is invalid" }],
    [400, { statusCode: 400, name: "validation_error", message: "API key is invalid" }],
    [401, "not json"],
  ])("a made-up key (Resend answers %i) is refused", async (status, body) => {
    const { fetcher } = resend(status, body);
    expect(await verifyMailSender({ apiKey: KEY, from: "hello@company.com" }, { fetcher })).toEqual({ status: "key_refused" });
  });

  it("a real key whose sender's domain is still pending is refused, with the domain", async () => {
    const { fetcher } = resend(200, domains(["company.com", "pending"], ["other.com", "verified"]));
    expect(await verifyMailSender({ apiKey: KEY, from: "Company <hello@company.com>" }, { fetcher })).toEqual({
      status: "domain_not_verified",
      domain: "company.com",
    });
  });

  it("a real key on an account that does not hold the sender's domain at all is refused the same way", async () => {
    const { fetcher } = resend(200, domains(["other.com", "verified"]));
    expect(await verifyMailSender({ apiKey: KEY, from: "hello@company.com" }, { fetcher })).toEqual({
      status: "domain_not_verified",
      domain: "company.com",
    });
    // A lookalike is not the domain: `notcompany.com` verified says nothing about `company.com`.
    const lookalike = resend(200, domains(["notcompany.com", "verified"], ["company.com.evil.test", "verified"]));
    expect((await verifyMailSender({ apiKey: KEY, from: "hello@company.com" }, { fetcher: lookalike.fetcher })).status).toBe("domain_not_verified");
  });

  it("a sender on a name under a verified domain is let through", async () => {
    const { fetcher } = resend(200, domains(["company.com", "verified"]));
    expect(await verifyMailSender({ apiKey: KEY, from: "hello@mail.company.com" }, { fetcher })).toEqual({ status: "ok" });
  });

  it("with no sender to look up, a key Resend accepts is enough", async () => {
    const { fetcher } = resend(200, domains());
    expect(await verifyMailSender({ apiKey: KEY }, { fetcher })).toEqual({ status: "ok" });
  });

  it("a key that may only send is real: Resend will not list its domains, so nothing is refused", async () => {
    const { fetcher } = resend(401, { statusCode: 401, name: "restricted_api_key", message: "This API key is restricted to only send emails" });
    expect(await verifyMailSender({ apiKey: KEY, from: "hello@company.com" }, { fetcher })).toEqual({ status: "unchecked", why: "send_only_key" });
  });

  it("a server with no way out to Resend is not blocked: could not check", async () => {
    const fetcher = (async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;
    expect(await verifyMailSender({ apiKey: KEY, from: "hello@company.com" }, { fetcher })).toEqual({ status: "unchecked", why: "unreachable" });
  });

  it.each([[429, { name: "rate_limit_exceeded", message: "Too many requests" }], [500, "oops"], [404, {}]])(
    "an answer that says nothing about the key (%i) is could not check, never a refusal",
    async (status, body) => {
      const { fetcher } = resend(status, body);
      expect(await verifyMailSender({ apiKey: KEY, from: "hello@company.com" }, { fetcher })).toEqual({ status: "unchecked", why: "unexpected_answer" });
    },
  );

  it("a list it cannot read, or one that goes on past the page without the domain, is could not check", async () => {
    expect(await verifyMailSender({ apiKey: KEY, from: "hello@company.com" }, { fetcher: resend(200, "<html>").fetcher })).toEqual({ status: "unchecked", why: "unexpected_answer" });
    const more = { ...domains(["other.com", "verified"]), has_more: true };
    expect(await verifyMailSender({ apiKey: KEY, from: "hello@company.com" }, { fetcher: resend(200, more).fetcher })).toEqual({ status: "unchecked", why: "unexpected_answer" });
  });
});

describe("checkEmailSet", () => {
  it("refuses a key Resend refuses, in a sentence that does not carry the key", async () => {
    const { fetcher } = resend(401, { name: "validation_error", message: "API key is invalid" });
    const verdict = await checkEmailSet({ apiKey: KEY, from: "hello@company.com" }, { fetcher, current: null });
    expect(verdict.refused).toContain("Resend did not accept that key");
    expect(JSON.stringify(verdict)).not.toContain(KEY);
  });

  it("refuses a sender whose domain is not verified, and names the domain", async () => {
    const { fetcher } = resend(200, domains(["company.com", "not_started"]));
    const verdict = await checkEmailSet({ apiKey: KEY, from: "hello@company.com" }, { fetcher, current: null });
    expect(verdict.refused).toContain("Resend has not verified company.com");
  });

  it("goes ahead with nothing to add when the key and the domain are good", async () => {
    const { fetcher } = resend(200, domains(["company.com", "verified"]));
    expect(await checkEmailSet({ apiKey: KEY, from: "hello@company.com" }, { fetcher, current: null })).toEqual({ refused: null, note: "" });
  });

  it("goes ahead when Resend cannot be asked, and says the key was not checked", async () => {
    const fetcher = (async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;
    const verdict = await checkEmailSet({ apiKey: KEY, from: "hello@company.com" }, { fetcher, current: null });
    expect(verdict.refused).toBeNull();
    expect(verdict.note).toContain("was not checked");
  });

  it("a new sender alone is checked with the key Admin holds, and a new key alone against the sender it holds", async () => {
    const current = { apiKey: "re_current_key_0123456789", from: "Company <hello@company.com>" };
    const sender = resend(200, domains(["company.com", "verified"]));
    expect((await checkEmailSet({ from: "team@elsewhere.com" }, { fetcher: sender.fetcher, current })).refused).toContain("elsewhere.com");
    expect(new Headers(sender.calls[0]!.init.headers).get("authorization")).toBe("Bearer re_current_key_0123456789");

    const key = resend(200, domains(["company.com", "verified"]));
    expect(await checkEmailSet({ apiKey: KEY }, { fetcher: key.fetcher, current })).toEqual({ refused: null, note: "" });
    expect(new Headers(key.calls[0]!.init.headers).get("authorization")).toBe(`Bearer ${KEY}`);
  });

  it("a new sender with no key anywhere asks nobody: the server decides, as before", async () => {
    const { fetcher, calls } = resend(200, domains());
    expect(await checkEmailSet({ from: "hello@company.com" }, { fetcher, current: null })).toEqual({ refused: null, note: "" });
    expect(calls).toHaveLength(0);
  });
});
