import { describe, expect, it, vi } from "vitest";
import { discoveryUrl, endSessionUrl, endSessionUrlFrom } from "./oidc-logout";

/**
 * The suite sign-out's provider leg (OpenID Connect RP-Initiated Logout).
 * What matters: a signing-out browser is only ever sent to the provider's own
 * end-session endpoint, with this client's id and its registered return, and
 * every way the document can be wrong is a named refusal rather than a
 * redirect somewhere unexpected.
 */
const ISSUER = "https://id.acme.ai";
const ARGS = { issuer: ISSUER, clientId: "acme-meet", postLogoutRedirectUri: "https://meet.acme.ai" };
const DOC = { issuer: ISSUER, end_session_endpoint: `${ISSUER}/logout` };

describe("discoveryUrl", () => {
  it("appends the well-known path to the issuer", () => {
    expect(discoveryUrl(ISSUER)).toBe("https://id.acme.ai/.well-known/openid-configuration");
  });

  it("does not double a trailing slash", () => {
    expect(discoveryUrl(`${ISSUER}/`)).toBe("https://id.acme.ai/.well-known/openid-configuration");
  });
});

describe("endSessionUrlFrom", () => {
  it("builds the end-session URL with client_id and post_logout_redirect_uri", () => {
    const result = endSessionUrlFrom(DOC, ARGS);
    expect(result.ok).toBe(true);
    const url = new URL((result as { url: string }).url);
    expect(url.origin + url.pathname).toBe("https://id.acme.ai/logout");
    expect(url.searchParams.get("client_id")).toBe("acme-meet");
    expect(url.searchParams.get("post_logout_redirect_uri")).toBe("https://meet.acme.ai");
    // Never Auth0's proprietary parameter names.
    expect(url.searchParams.has("returnTo")).toBe(false);
  });

  it("keeps query parameters the provider already put on its endpoint", () => {
    const result = endSessionUrlFrom({ ...DOC, end_session_endpoint: `${ISSUER}/logout?ui=compact` }, ARGS);
    expect(new URL((result as { url: string }).url).searchParams.get("ui")).toBe("compact");
  });

  it.each([
    ["no document", null, "not a JSON object"],
    ["a document for another issuer", { ...DOC, issuer: "https://evil.example" }, "is not"],
    ["an issuer differing only by a trailing slash", { ...DOC, issuer: `${ISSUER}/` }, "is not"],
    ["no end_session_endpoint", { issuer: ISSUER }, "no end_session_endpoint"],
    ["an endpoint that is not a URL", { ...DOC, end_session_endpoint: "not a url" }, "not a URL"],
    ["an http endpoint", { ...DOC, end_session_endpoint: "http://id.acme.ai/logout" }, "not https"],
    ["an endpoint on another origin", { ...DOC, end_session_endpoint: "https://evil.example/logout" }, "not https"],
  ])("refuses %s", (_name, doc, reason) => {
    const result = endSessionUrlFrom(doc, ARGS);
    expect(result.ok).toBe(false);
    expect((result as { reason: string }).reason).toContain(reason);
  });
});

describe("endSessionUrl", () => {
  const respond = (body: unknown, status = 200) =>
    vi.fn().mockResolvedValue(new Response(JSON.stringify(body), { status }));

  it("fetches the issuer's discovery document", async () => {
    const fetchImpl = respond(DOC);
    const result = await endSessionUrl(ARGS, fetchImpl as unknown as typeof fetch);
    expect(result.ok).toBe(true);
    expect(fetchImpl).toHaveBeenCalledWith(
      "https://id.acme.ai/.well-known/openid-configuration",
      expect.objectContaining({ cache: "no-store" }),
    );
  });

  it("reports an HTTP failure instead of guessing an endpoint", async () => {
    const result = await endSessionUrl(ARGS, respond({}, 503) as unknown as typeof fetch);
    expect(result).toEqual({ ok: false, reason: "discovery answered HTTP 503" });
  });

  it("reports a network failure instead of throwing", async () => {
    const fetchImpl = vi.fn().mockRejectedValue(new Error("ECONNREFUSED"));
    const result = await endSessionUrl(ARGS, fetchImpl as unknown as typeof fetch);
    expect(result).toEqual({ ok: false, reason: "discovery failed: ECONNREFUSED" });
  });

  it("reports a body that is not JSON", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response("<html>", { status: 200 }));
    const result = await endSessionUrl(ARGS, fetchImpl as unknown as typeof fetch);
    expect(result.ok).toBe(false);
  });
});
