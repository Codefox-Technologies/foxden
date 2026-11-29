import { describe, expect, it } from "vitest";
import {
  readAuthzParams,
  validateAuthzRequest,
  type AuthzParams,
} from "../src/mcp/authorize-request";

/**
 * What this validation prevents, stated as attacks (AGENTS.md rule 4): it runs
 * before the consent screen is drawn and before any code is issued, so every
 * refusal here is a code that never leaves the server.
 */

const registered = ["http://127.0.0.1:53682/callback", "https://claude.ai/api/mcp/auth_callback"];
const client = { redirectUris: registered };

function params(over: Partial<AuthzParams> = {}): AuthzParams {
  return {
    clientId: "mcpc_abc",
    redirectUri: "http://127.0.0.1:53682/callback",
    responseType: "code",
    scope: "",
    state: "",
    codeChallenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
    codeChallengeMethod: "S256",
    ...over,
  };
}

describe("readAuthzParams", () => {
  it("takes the first value when a param is repeated", () => {
    // `?client_id=a&client_id=b` arrives as an array; picking one is the only
    // way both the check and the consent screen read the same request.
    const p = readAuthzParams({ client_id: ["a", "b"], redirect_uri: undefined });
    expect(p.clientId).toBe("a");
    expect(p.redirectUri).toBe("");
  });
});

describe("validateAuthzRequest", () => {
  it("accepts a well-formed request", () => {
    expect(validateAuthzRequest(params(), client)).toBeNull();
  });

  it("refuses a redirect_uri this client did not register", () => {
    // The whole flow's premise: an authorization code goes only to a callback
    // the client registered. An attacker who can craft the consent link would
    // otherwise have a signed-in user's code delivered to their own host.
    expect(validateAuthzRequest(params({ redirectUri: "https://evil.example/cb" }), client)).toBe(
      "The redirect_uri is not registered for this client.",
    );
    expect(validateAuthzRequest(params({ redirectUri: "" }), client)).toBe(
      "The redirect_uri is not registered for this client.",
    );
    // Not a loopback, so the port and spelling latitude below does not apply.
    expect(
      validateAuthzRequest(params({ redirectUri: "https://claude.ai/api/mcp/evil" }), client),
    ).toBe("The redirect_uri is not registered for this client.");
  });

  it("allows the RFC 8252 loopback variations, and nothing else", () => {
    // A local client cannot know its port until it binds one, so the port and
    // the loopback spelling may vary — the path may not.
    for (const uri of ["http://localhost:61111/callback", "http://[::1]:7777/callback"]) {
      expect(validateAuthzRequest(params({ redirectUri: uri }), client)).toBeNull();
    }
    expect(
      validateAuthzRequest(params({ redirectUri: "http://127.0.0.1:53682/other" }), client),
    ).toBe("The redirect_uri is not registered for this client.");
  });

  it("refuses a downgraded PKCE method", () => {
    // `plain` puts the verifier in the authorization request itself, so anything
    // that saw the request can redeem the code. S256 or nothing.
    for (const method of ["plain", "S384", "", "s256"]) {
      expect(validateAuthzRequest(params({ codeChallengeMethod: method }), client)).toBe(
        "code_challenge_method must be S256.",
      );
    }
  });

  it("refuses a request with no code_challenge at all", () => {
    // Without PKCE a stolen code is enough on its own: these are public clients
    // with no secret, so the challenge is the only thing binding the redemption
    // to the client that started the flow.
    expect(validateAuthzRequest(params({ codeChallenge: "" }), client)).toBe(
      "Missing PKCE code_challenge.",
    );
  });

  it("refuses an unknown client and an unsupported response_type", () => {
    expect(validateAuthzRequest(params(), null)).toBe(
      "Unknown client_id — this application is not registered.",
    );
    expect(validateAuthzRequest(params({ clientId: "" }), null)).toBe("Missing client_id.");
    // The implicit flow returns a token in the URL fragment; this server has
    // never issued one, and refusing before anything else says so.
    expect(validateAuthzRequest(params({ responseType: "token" }), client)).toBe(
      "Unsupported response_type (must be 'code').",
    );
  });

  it("checks response_type and client before it looks at the redirect_uri", () => {
    // Order matters: the refusal is rendered on our own origin, so it must never
    // be reached by way of a redirect_uri we have not yet checked.
    expect(
      validateAuthzRequest(
        params({ responseType: "token", redirectUri: "https://evil.example/cb" }),
        client,
      ),
    ).toBe("Unsupported response_type (must be 'code').");
  });
});
