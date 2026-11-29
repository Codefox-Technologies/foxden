import { describe, expect, it } from "vitest";
import { buildConfigState, capabilitiesFor, describeConfigItem, linkEnds, parseConfigState } from "../src/contracts/config-state.ts";

const get = (s: ReturnType<typeof buildConfigState>, id: string) => s.items.find((i) => i.id === id)!;

describe("buildConfigState", () => {
  it("reports an empty box as missing, with the words and the fix", () => {
    const s = buildConfigState({ app: "fennec", env: {}, connected: false, sso: false });
    expect(get(s, "ai").status).toBe("missing");
    expect(get(s, "email").status).toBe("missing");
    expect(get(s, "links").status).toBe("missing");
    const d = describeConfigItem(get(s, "email"));
    expect(d.off).toMatch(/Email is off/);
    // FL-25: the fix leads to the console's form, not a command to copy.
    expect(d.fix).toContain("Server › Connections");
    expect(d.fix).not.toMatch(/foxden /);
  });

  it("calls AI the suite's through the gateway, and missing without Admin whatever own keys are left", () => {
    expect(get(buildConfigState({ app: "fennec", env: {}, connected: true, sso: true }), "ai").via).toBe("suite");
    const leftover = buildConfigState({
      app: "fennec",
      env: { AI_API_KEY: "sk-ant-x", AI_MODEL_FAST: "a", AI_MODEL_BEST: "b" },
      connected: false,
      sso: false,
    });
    expect(get(leftover, "ai")).toEqual({ id: "ai", status: "missing" });
  });

  it("words AI wired to Admin but unserved by its gateway as its own state, with the fix on Admin's AI page", () => {
    const d = describeConfigItem({ id: "ai", status: "misconfigured", detail: "best tier" });
    expect(d.state).toBe("Not served");
    expect(d.fix?.startsWith("Connected, but Admin has no vendor key or model for this product's AI (best tier). Add a vendor key")).toBe(true);
    expect(d.state).not.toMatch(/Half set up/);
    expect(d.fix).toContain("AI providers on Admin's AI page");
    expect(d.fix).not.toContain("foxden link set");
    expect(d.off).toMatch(/AI is off/);
  });

  it("leads each fix the console can do to its page, with no command to copy (FL-25)", () => {
    for (const id of ["ai", "email", "calls", "google", "microsoft", "links"] as const) {
      expect(describeConfigItem({ id, status: "missing" }).fix, id).not.toMatch(/foxden /);
    }
    expect(describeConfigItem({ id: "calls", status: "missing" }).fix).toContain("Server › Products › Cape");
    expect(describeConfigItem({ id: "links", status: "missing" }).fix).toContain("Connect the products");
  });

  it("flags half a credential pair, naming the key and never a value", () => {
    const s = buildConfigState({ app: "cape", env: { TWILIO_ACCOUNT_SID: "ACsecretvalue" }, connected: false, sso: false });
    expect(get(s, "calls").status).toBe("misconfigured");
    expect(JSON.stringify(s)).not.toContain("secretvalue");
  });

  it("needs all six Twilio values, and counts a Telnyx account saved on Cape's page as connected", () => {
    const four = { TWILIO_ACCOUNT_SID: "AC1", TWILIO_AUTH_TOKEN: "t", TWILIO_API_KEY_SID: "SK1", TWILIO_API_KEY_SECRET: "s" };
    const calls = (env: Record<string, string>) => get(buildConfigState({ app: "cape", env, connected: false, sso: false }), "calls");
    expect(calls(four)).toEqual({ id: "calls", status: "misconfigured", detail: "TWILIO_TWIML_APP_SID, TWILIO_PREFLIGHT_APP_SID" });
    expect(calls({ ...four, TWILIO_TWIML_APP_SID: "AP1", TWILIO_PREFLIGHT_APP_SID: "AP2" }).status).toBe("ready");
    expect(calls({ CAPE_VOICE_DRIVER: "telnyx" }).status).toBe("missing");
    expect(calls({ CAPE_VOICE_DRIVER: "telnyx", CAPE_PROVIDER_ACCOUNT: "saved" }).status).toBe("ready");
    expect(calls({ CAPE_VOICE_DRIVER: "telnyx", TELNYX_API_KEY: "k" })).toEqual({ id: "calls", status: "misconfigured", detail: "TELNYX_ACCOUNT_SID" });
    expect(describeConfigItem(calls({})).fix).toContain("TWILIO_PREFLIGHT_APP_SID");
  });

  it("reports Google and Microsoft for the products that connect them, from the suite's keys", () => {
    expect(capabilitiesFor("fennec")).toEqual(expect.arrayContaining(["google", "microsoft"]));
    expect(capabilitiesFor("recall")).toEqual(expect.arrayContaining(["google", "microsoft"]));
    expect(capabilitiesFor("pampas")).not.toContain("google");
    const empty = buildConfigState({ app: "fennec", env: {}, connected: false, sso: false });
    expect(get(empty, "google").status).toBe("missing");
    expect(describeConfigItem(get(empty, "google")).off).toMatch(/Google is not connected/);
    expect(describeConfigItem(get(empty, "microsoft")).fix).toContain("under Microsoft on Foxden Admin's Server › Connections");
    const ready = buildConfigState({
      app: "fennec",
      env: { GOOGLE_CLIENT_ID: "id", GOOGLE_CLIENT_SECRET: "secretvalue", ENTRA_CLIENT_ID: "e" },
      connected: false,
      sso: false,
    });
    expect(get(ready, "google").status).toBe("ready");
    expect(get(ready, "microsoft")).toMatchObject({ status: "misconfigured", detail: "ENTRA_CLIENT_SECRET" });
    expect(JSON.stringify(ready)).not.toContain("secretvalue");
  });

  it("reads Arctic's own spelling of the same client as the suite fact", () => {
    const s = buildConfigState({
      app: "recall",
      env: { AUTH_GOOGLE_ID: "id", AUTH_GOOGLE_SECRET: "s", AUTH_MICROSOFT_ID: "m", AUTH_MICROSOFT_SECRET: "t" },
      connected: false,
      sso: false,
    });
    expect(get(s, "google").status).toBe("ready");
    expect(get(s, "microsoft").status).toBe("ready");
    // The sign-in row sees Arctic's Google client too (it used to read only GOOGLE_CLIENT_ID).
    expect(get(s, "signin").status).toBe("ready");
  });

  it("only asks a product about what it uses", () => {
    // Arctic's notes, Ask and in-call assist run through Admin's gateway, so it has an AI line like every app.
    expect(capabilitiesFor("recall")).toContain("ai");
    expect(get(buildConfigState({ app: "recall", env: {}, connected: true, sso: true }), "ai")).toEqual({ id: "ai", status: "ready", via: "suite" });
    expect(capabilitiesFor("fennec")).not.toContain("calls");
    expect(capabilitiesFor("cape")).toContain("calls");
    // Cape sends no mail (its invitations are links), so it has no email row to fix.
    expect(capabilitiesFor("cape")).not.toContain("email");
    expect(buildConfigState({ app: "cape", env: {}, connected: false, sso: false }).items.map((i) => i.id)).not.toContain("email");
  });

  it("reads Culpeo's email under its own keys, and needs both", () => {
    const email = (env: Record<string, string>) => get(buildConfigState({ app: "communications", env, connected: false, sso: false }), "email");
    expect(email({ COMMUNICATIONS_RESEND_API_KEY: "re_x", COMMUNICATIONS_EMAIL_FROM: "help@acme.com" })).toEqual({ id: "email", status: "ready", via: "suite" });
    expect(email({ COMMUNICATIONS_RESEND_API_KEY: "re_x" })).toEqual({ id: "email", status: "misconfigured", detail: "COMMUNICATIONS_EMAIL_FROM" });
    expect(email({}).status).toBe("missing");
    // The other products' key is not Culpeo's: it does not send with it.
    expect(email({ RESEND_API_KEY: "re_x", EMAIL_FROM: "help@acme.com" }).status).toBe("missing");
  });

  it("says who manages a product's people, once it is connected to Admin and signs in through it", () => {
    const state = (app: Parameters<typeof buildConfigState>[0]["app"], env: Record<string, string>, connected = true, sso = true) =>
      buildConfigState({ app, env, connected, sso }).items.find((i) => i.id === "people");
    expect(state("corsac", { PEOPLE_MANAGED_BY: "admin" })).toEqual({ id: "people", status: "ready", via: "suite" });
    expect(state("corsac", {})).toEqual({ id: "people", status: "missing", detail: "PEOPLE_MANAGED_BY" });
    expect(state("fennec", { PEOPLE_MANAGED_BY: "fennec" })).toEqual({ id: "people", status: "missing", detail: "PEOPLE_MANAGED_BY" });
    // Culpeo spells the key its own way.
    expect(state("communications", { STAFF_MANAGED_BY: "admin" })?.status).toBe("ready");
    expect(state("communications", { PEOPLE_MANAGED_BY: "admin" })).toEqual({ id: "people", status: "missing", detail: "STAFF_MANAGED_BY" });
    const words = describeConfigItem(state("corsac", {})!);
    expect(words.state).toBe("Managed in this product");
    expect(words.fix).toContain("foxden config set PEOPLE_MANAGED_BY admin");
    expect(describeConfigItem(state("corsac", { PEOPLE_MANAGED_BY: "admin" })!).state).toBe("Managed in Admin");
  });

  it("never tells off a product that cannot hand its people to Admin", () => {
    const state = (app: Parameters<typeof buildConfigState>[0]["app"], env: Record<string, string>, connected = true, sso = true) =>
      buildConfigState({ app, env, connected, sso }).items.find((i) => i.id === "people");
    // Running alone, or signing people in itself: its own People page is the only one there is.
    expect(state("corsac", {}, false, false)).toBeUndefined();
    expect(state("corsac", {}, true, false)).toBeUndefined();
    // No such mode at all.
    expect(capabilitiesFor("pulse")).not.toContain("people");
    expect(capabilitiesFor("management")).not.toContain("people");
    // Arctic paired with Admin already takes its membership from Admin's directory, and has no key to set.
    expect(capabilitiesFor("recall")).not.toContain("people");
  });

  it("judges links by the product's own Admin address and feed secret, never the box key", () => {
    const state = (adminOrigin: boolean, feedSecret: boolean) =>
      get(buildConfigState({ app: "fennec", env: {}, connected: adminOrigin && feedSecret, sso: false, adminOrigin, feedSecret }), "links");
    expect(state(true, true).status).toBe("ready");
    expect(state(false, false).status).toBe("missing");
    expect(state(true, false)).toMatchObject({ status: "misconfigured", detail: "CODEFOX_AUTH_FEED_SECRET" });
  });
});

describe("parseConfigState", () => {
  it("drops malformed rows and tolerates an older product", () => {
    expect(parseConfigState(undefined)).toBeNull();
    expect(parseConfigState({ items: [{ id: "ai", status: "ready", via: "own" }, { id: "x", status: "ready" }, 3] })?.items).toEqual([
      { id: "ai", status: "ready", via: "own" },
    ]);
  });
});

describe("linkEnds", () => {
  const ready = (ends: ReturnType<typeof linkEnds>, id: string) => ends.find((e) => e.id === id)?.ready;

  it("lists only links to another product, never Admin's feed or Pulse", () => {
    const ids = linkEnds("fennec", {}).map((e) => e.id);
    expect(ids).toContain("arctic->fennec");
    expect(ids).toContain("fennec->corsac");
    expect(ids.some((id) => id.startsWith("feed:") || id.startsWith("bug-intake") || id.startsWith("handoff:"))).toBe(false);
    expect(linkEnds("fennec", {}).every((e) => e.ready === false)).toBe(true);
  });

  it("calls an end ready from its key, and a sender only once it knows where to post", () => {
    expect(ready(linkEnds("fennec", { ARCTIC_WEBHOOK_SECRET: "s" }), "arctic->fennec")).toBe(true);
    expect(ready(linkEnds("recall", { CRM_WEBHOOK_SECRET: "s" }), "arctic->fennec")).toBe(false);
    expect(ready(linkEnds("recall", { CRM_WEBHOOK_SECRET: "s", CRM_WEBHOOK_URL: "https://crm.example/api/webhooks/arctic" }), "arctic->fennec")).toBe(true);
    // Fennec's Corsac key posts to an origin, which the apex resolves.
    expect(ready(linkEnds("fennec", { CORSAC_API_KEY: "csk_x", CODEFOX_APEX: "example.com" }), "fennec->corsac")).toBe(true);
  });

  it("calls a derived link ready from the box key when both products are suite members", () => {
    const env = { CODEFOX_BOX_KEY: "k".repeat(64), CODEFOX_SUITE: "recall,fennec" };
    expect(ready(linkEnds("fennec", env), "webhook:recall-fennec")).toBe(true);
    expect(ready(linkEnds("fennec", { ...env, CODEFOX_SUITE: "fennec" }), "webhook:recall-fennec")).toBe(false);
  });

  it("is reported by buildConfigState and never carries a value", () => {
    const s = buildConfigState({ app: "fennec", env: { ARCTIC_WEBHOOK_SECRET: "the-secret-value" }, connected: false, sso: false });
    expect(s.links?.find((e) => e.id === "arctic->fennec")).toEqual({ id: "arctic->fennec", ready: true });
    expect(JSON.stringify(s)).not.toContain("the-secret-value");
  });

  it("is parsed defensively, and absent from an older product", () => {
    expect(parseConfigState({ items: [] })).toEqual({ items: [] });
    expect(parseConfigState({ items: [], links: [{ id: "arctic->fennec", ready: true }, { id: 4, ready: true }, { id: "x", ready: "yes" }] })?.links).toEqual([
      { id: "arctic->fennec", ready: true },
    ]);
  });
});
