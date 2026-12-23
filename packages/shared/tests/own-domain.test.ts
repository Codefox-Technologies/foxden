import { describe, expect, it } from "vitest";
import { withMovedSuiteOrigins } from "../src/apps/registry.ts";
import { hostedForward, relayAuthorizeUrl, relayRedirectUri } from "../src/integrations/relay.ts";

const PORTAL = "https://portal.test";
const GOOGLE = "https://accounts.google.com/o/oauth2/v2/auth";

/** A hosted Fennec, its Google connect started: the state the authorize URL carries, or null when it is not relayed. */
function relayedState(env: Record<string, string>): string | null {
  const redirect = relayRedirectUri(env, "fennec.google", "https://own/callback");
  const url = new URL(relayAuthorizeUrl(env, "fennec.google", `${GOOGLE}?state=s1&redirect_uri=${encodeURIComponent(redirect)}`));
  return url.searchParams.get("redirect_uri") === `${PORTAL}/api/auth/google/callback` ? url.searchParams.get("state") : null;
}

const hosted = { CODEFOX_AUTH_ISSUER: "https://admin.acme.foxden.test", CODEFOX_OAUTH_RELAY: PORTAL };

describe("the hosted Google relay names the customer by the shared apex", () => {
  it("not by Admin's host once the customer is on their own domain: admin.acme.com would name the customer `acme`", () => {
    const env = { ...hosted, CODEFOX_APEX: "globex.foxden.test", CODEFOX_AUTH_ORIGIN: "https://admin.acme.com" };
    expect(relayedState(env)).toBe("globex!fennec.google~s1");
    // and the portal sends that code to globex's Admin, never to acme's
    expect(hostedForward("foxden.test", `${PORTAL}/cb?code=c&state=globex!fennec.google~s1`)?.host).toBe("admin.globex.foxden.test");
  });

  it("whatever Admin was renamed to", () => {
    expect(relayedState({ ...hosted, CODEFOX_APEX: "globex.foxden.test", CODEFOX_AUTH_ORIGIN: "https://foxden-admin.acme.com" })).toBe("globex!fennec.google~s1");
  });

  it("without an apex, as before: the label off Admin's host", () => {
    expect(relayedState({ ...hosted, CODEFOX_AUTH_ORIGIN: "https://admin.acme.foxden.test" })).toBe("acme!fennec.google~s1");
  });

  it("an apex that is not a host relays nothing, rather than guess from Admin's", () => {
    expect(relayedState({ ...hosted, CODEFOX_APEX: "https://globex.foxden.test", CODEFOX_AUTH_ORIGIN: "https://admin.acme.foxden.test" })).toBeNull();
    expect(relayedState({ ...hosted, CODEFOX_APEX: "-bad.foxden.test", CODEFOX_AUTH_ORIGIN: "https://admin.acme.foxden.test" })).toBeNull();
  });
});

describe("a saved origin list after the customer moves to their own domain", () => {
  const moved = { CODEFOX_APEX: "acme.foxden.test", FENNEC_ORIGIN: "https://crm.acme.com" };

  it("admits a suite app at its own origin where the list names its shared one, and changes nothing stored", () => {
    const saved = ["https://www.acme.com", "https://crm.acme.foxden.test"];
    expect(withMovedSuiteOrigins(saved, moved)).toEqual([...saved, "https://crm.acme.com"]);
    expect(saved).toEqual(["https://www.acme.com", "https://crm.acme.foxden.test"]);
  });

  it("widens no list that does not name the app, nor one naming another customer's or another app's shared address", () => {
    expect(withMovedSuiteOrigins(["https://www.acme.com"], moved)).toEqual(["https://www.acme.com"]);
    expect(withMovedSuiteOrigins(["https://crm.globex.foxden.test"], moved)).toEqual(["https://crm.globex.foxden.test"]);
    expect(withMovedSuiteOrigins(["https://sign.acme.foxden.test"], moved)).toEqual(["https://sign.acme.foxden.test"]);
  });

  it("adds nothing before the move, or after going back (the app's variable is the shared address or unset)", () => {
    const saved = ["https://crm.acme.foxden.test"];
    expect(withMovedSuiteOrigins(saved, { CODEFOX_APEX: "acme.foxden.test" })).toEqual(saved);
    expect(withMovedSuiteOrigins(saved, { CODEFOX_APEX: "acme.foxden.test", FENNEC_ORIGIN: "https://crm.acme.foxden.test" })).toEqual(saved);
    expect(withMovedSuiteOrigins(saved, { FENNEC_ORIGIN: "https://crm.acme.com" })).toEqual(saved);
  });
});
