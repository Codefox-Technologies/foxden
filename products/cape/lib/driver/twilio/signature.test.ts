import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";

import { bodyHash, paramsToObject, signedUrl, verifyTwilioSignature } from "./signature";

const TOKEN = "12345678901234567890123456789012";

/**
 * The signing algorithm, reimplemented here from Twilio's documented rules
 * rather than imported — so these cases test the implementation instead of
 * agreeing with it. `parts` is the already-ordered list of (name, value) the
 * algorithm appends to the URL.
 *
 * The first version of this file had a signer that took `Record<string,string>`
 * and could not express a repeated name at all, which is precisely why it could
 * not catch the defect these tests now pin.
 */
function signParts(token: string, url: string, parts: Array<[string, string]>): string {
  const data = parts.reduce((acc, [name, value]) => acc + name + value, url);
  return createHmac("sha1", token).update(Buffer.from(data, "utf8")).digest("base64");
}

/** Scalar parameters: sort by name, append `name + value`. */
function signScalars(token: string, url: string, params: Record<string, string>): string {
  const parts = Object.keys(params)
    .sort()
    .map((k) => [k, params[k]] as [string, string]);
  return signParts(token, url, parts);
}

describe("signedUrl", () => {
  it("rebuilds from the configured base, not from a request header", () => {
    expect(signedUrl("https://calls.codefox.ai", "/api/voice/incoming", "")).toBe(
      "https://calls.codefox.ai/api/voice/incoming",
    );
  });

  it("keeps the query exactly as fetched", () => {
    expect(signedUrl("https://calls.codefox.ai", "/api/voice/incoming", "t=abc&x=1")).toBe(
      "https://calls.codefox.ai/api/voice/incoming?t=abc&x=1",
    );
  });

  it("drops credentials embedded in the base", () => {
    expect(signedUrl("https://user:pass@calls.codefox.ai", "/x", "")).toBe("https://calls.codefox.ai/x");
  });

  it("does not double the slash when the base carries a trailing one", () => {
    expect(signedUrl("https://calls.codefox.ai/", "/x", "")).toBe("https://calls.codefox.ai/x");
  });

  // A non-default port is preserved: the validator tries the URL with and
  // without it, and normalising here would defeat that.
  it("preserves a non-default port", () => {
    expect(signedUrl("https://calls.codefox.ai:8443", "/x", "")).toBe("https://calls.codefox.ai:8443/x");
  });

  // An explicitly spelled default port cannot survive, because `new URL()`
  // drops it during parsing — there is no reconstruction that keeps it. That
  // is harmless rather than a compromise: the validator's with-port variant
  // re-adds `:443`, which the "signed with the port spelled out" case below
  // proves still verifies.
  it("cannot preserve an explicit default port, and does not need to", () => {
    expect(signedUrl("https://calls.codefox.ai:443", "/x", "")).toBe("https://calls.codefox.ai/x");
  });
});

describe("paramsToObject", () => {
  it("keeps a single value scalar and a repeated name an array", () => {
    expect(paramsToObject(new URLSearchParams("a=1&b=2"))).toEqual({ a: "1", b: "2" });
    expect(paramsToObject(new URLSearchParams("t=b&t=a&t=b"))).toEqual({ t: ["b", "a", "b"] });
  });
});

describe("verifyTwilioSignature", () => {
  const base = "https://calls.codefox.ai";
  const path = "/api/voice/incoming";
  const form = { CallSid: "CA123", From: "+27821234567", To: "+27100000000" };

  function verify(signature: string | null, opts: Partial<SignatureInputish> = {}) {
    return verifyTwilioSignature({
      baseUrl: base,
      path,
      query: "",
      signature,
      authTokens: { current: TOKEN },
      params: new URLSearchParams(form),
      ...opts,
    });
  }
  type SignatureInputish = Parameters<typeof verifyTwilioSignature>[0];

  it("accepts a genuine signature", () => {
    expect(verify(signScalars(TOKEN, `${base}${path}`, form))).toEqual({ valid: true, keyUsed: "current" });
  });

  it("refuses a missing signature", () => {
    expect(verify(null)).toEqual({ valid: false, reason: "no_signature" });
  });

  it("refuses when no auth token is configured", () => {
    expect(verify(signScalars(TOKEN, `${base}${path}`, form), { authTokens: { current: "" } })).toEqual({
      valid: false,
      reason: "no_credentials",
    });
  });

  it("refuses a signature over different parameters", () => {
    expect(verify(signScalars(TOKEN, `${base}${path}`, { ...form, From: "+27829999999" }))).toEqual({
      valid: false,
      reason: "bad_signature",
    });
  });

  // OB-6's actual requirement: the URL is ours, so a request claiming another
  // host cannot validate.
  it("refuses a signature computed over a different host", () => {
    expect(verify(signScalars(TOKEN, `https://evil.example${path}`, form))).toEqual({
      valid: false,
      reason: "bad_signature",
    });
  });

  it("refuses a signature that omits the query", () => {
    expect(verify(signScalars(TOKEN, `${base}${path}`, form), { query: "t=tok_1" })).toEqual({
      valid: false,
      reason: "bad_signature",
    });
  });

  it("accepts the previous token during a rotation window, and says which matched", () => {
    const sig = signScalars("oldtoken", `${base}${path}`, form);
    expect(verify(sig, { authTokens: { current: TOKEN, previous: "oldtoken" } })).toEqual({
      valid: true,
      keyUsed: "previous",
    });
  });

  it("does not accept the previous token once it is no longer configured", () => {
    expect(verify(signScalars("oldtoken", `${base}${path}`, form))).toEqual({
      valid: false,
      reason: "bad_signature",
    });
  });

  it("sorts parameters by name rather than by arrival order", () => {
    const shuffled = new URLSearchParams([
      ["To", form.To],
      ["CallSid", form.CallSid],
      ["From", form.From],
    ]);
    expect(verify(signScalars(TOKEN, `${base}${path}`, form), { params: shuffled })).toEqual({
      valid: true,
      keyUsed: "current",
    });
  });

  /**
   * Repeated parameter names. Twilio deduplicates the values, sorts them, and
   * repeats the NAME for each — `Tag=b&Tag=a&Tag=b` signs as `TagaTagb`.
   */
  describe("repeated parameter names", () => {
    it("accepts a genuine repeated-name signature", () => {
      const sig = signParts(TOKEN, `${base}${path}`, [
        ["CallSid", "CA1"],
        ["Tag", "a"],
        ["Tag", "b"],
      ]);
      expect(
        verify(sig, { params: new URLSearchParams([["CallSid", "CA1"], ["Tag", "b"], ["Tag", "a"], ["Tag", "b"]]) }),
      ).toEqual({ valid: true, keyUsed: "current" });
    });

    /**
     * The defect this replaced. Joining repeats with a comma made a genuine
     * single value indistinguishable from a split pair, so a captured
     * signature over `SpeechResult=yes,no` validated for
     * `SpeechResult=yes&SpeechResult=no` — and the handler's `.get()` then
     * read `yes`, a different answer from the one that was signed.
     */
    it("does not let a signed single value validate for a split pair", () => {
      const sig = signScalars(TOKEN, `${base}${path}`, { SpeechResult: "yes,no" });
      const split = new URLSearchParams([
        ["SpeechResult", "yes"],
        ["SpeechResult", "no"],
      ]);
      expect(verify(sig, { params: split })).toEqual({ valid: false, reason: "bad_signature" });
    });

    it("still accepts the single value it was signed for", () => {
      const sig = signScalars(TOKEN, `${base}${path}`, { SpeechResult: "yes,no" });
      expect(verify(sig, { params: new URLSearchParams({ SpeechResult: "yes,no" }) })).toEqual({
        valid: true,
        keyUsed: "current",
      });
    });
  });

  /**
   * Twilio's back end is inconsistent about whether the signed URL carries the
   * port, so the validator tries both. Any single reconstruction rejects
   * genuine requests — the earlier version of this file stripped only the
   * default port and would have refused every call on a non-default one.
   */
  describe("port spellings", () => {
    it("accepts a non-default port signed WITHOUT the port", () => {
      const sig = signScalars(TOKEN, `https://calls.codefox.ai${path}`, form);
      expect(verify(sig, { baseUrl: "https://calls.codefox.ai:8443" })).toEqual({
        valid: true,
        keyUsed: "current",
      });
    });

    it("accepts a non-default port signed WITH the port", () => {
      const sig = signScalars(TOKEN, `https://calls.codefox.ai:8443${path}`, form);
      expect(verify(sig, { baseUrl: "https://calls.codefox.ai:8443" })).toEqual({
        valid: true,
        keyUsed: "current",
      });
    });

    it("accepts a default-port host signed with the port spelled out", () => {
      const sig = signScalars(TOKEN, `https://calls.codefox.ai:443${path}`, form);
      expect(verify(sig)).toEqual({ valid: true, keyUsed: "current" });
    });

    it("accepts a default-port host signed without it", () => {
      const sig = signScalars(TOKEN, `https://calls.codefox.ai${path}`, form);
      expect(verify(sig, { baseUrl: "https://calls.codefox.ai:443" })).toEqual({
        valid: true,
        keyUsed: "current",
      });
    });
  });

  describe("JSON bodies", () => {
    const body = JSON.stringify({ hello: "world" });
    const hash = bodyHash(body);
    const query = `bodySHA256=${hash}`;

    it("accepts a genuine signature with a matching body hash", () => {
      const sig = signScalars(TOKEN, `${base}${path}?${query}`, {});
      expect(verify(sig, { query, params: undefined, jsonBody: body })).toEqual({
        valid: true,
        keyUsed: "current",
      });
    });

    it("refuses a body that does not match the signed hash", () => {
      const sig = signScalars(TOKEN, `${base}${path}?${query}`, {});
      expect(verify(sig, { query, params: undefined, jsonBody: '{"hello":"elsewhere"}' })).toEqual({
        valid: false,
        reason: "body_hash_mismatch",
      });
    });

    it("refuses a JSON body when the query carries no hash at all", () => {
      const sig = signScalars(TOKEN, `${base}${path}`, {});
      expect(verify(sig, { query: "", params: undefined, jsonBody: body })).toEqual({
        valid: false,
        reason: "body_hash_missing",
      });
    });

    // A JSON request must never be verified as if it were a form: the params
    // are not in the signed string, so including them would fail every genuine
    // request, and omitting the hash check would accept any body.
    it("ignores form params when a JSON body is present", () => {
      const sig = signScalars(TOKEN, `${base}${path}?${query}`, {});
      expect(
        verify(sig, { query, params: new URLSearchParams({ Stray: "1" }), jsonBody: body }),
      ).toEqual({ valid: true, keyUsed: "current" });
    });
  });
});

// 9L A3: every parameter name is signed, including Object.prototype names.
describe("OB-6 prototype-safe parameters", () => {
  const baseUrl = "https://calls.codefox.ai";
  const path = "/api/voice/incoming";
  it.each(["__proto__", "constructor", "toString"])("accepts a genuinely signed %s field", (name) => {
    const params = new URLSearchParams([[name, "evil"]]);
    const signature = signParts(TOKEN, baseUrl + path, [[name, "evil"]]);
    expect(verifyTwilioSignature({ baseUrl, path, query: "", signature, authTokens: { current: TOKEN }, params }).valid).toBe(true);
  });
  it("refuses an unsigned __proto__ appended to a signed body", () => {
    const signature = signParts(TOKEN, baseUrl + path, [["a", "1"]]);
    expect(verifyTwilioSignature({ baseUrl, path, query: "", signature, authTokens: { current: TOKEN }, params: new URLSearchParams("a=1&__proto__=evil") }).valid).toBe(false);
  });
  it("refuses a configured base path rather than doubling it (9L A4)", () => {
    expect(() => signedUrl(baseUrl + "/prefix", "/prefix/incoming", "")).toThrow("origin");
  });
});

it("preserves an explicitly supplied empty query delimiter (9L A4)", () => {
  expect(signedUrl("https://calls.codefox.ai", "/incoming", "", true)).toBe("https://calls.codefox.ai/incoming?");
});
