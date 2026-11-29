import { describe, expect, it } from "vitest";
import { parseEnv } from "@/lib/config/env";
import { type InstanceFacts, subprocessors } from "./trust";

const base = {
  DATABASE_URL: "postgres://x:y@localhost/z",
  APP_SECRET: "a".repeat(48),
  BASE_URL: "https://sign.example.com",
  ORG_NAME: "Example",
  EMAIL_BACKEND: "none",
  ALLOWED_EMAIL_DOMAINS: "example.com",
};
const facts: InstanceFacts = { tsaUrls: ["https://tsa.one.test/rfc3161", "https://tsa.two.test/"], webhookCount: 0, aiReady: true };
const parties = (raw: Record<string, string>, f = facts) => subprocessors(parseEnv({ ...base, ...raw }), f).map((r) => r.party);

describe("subprocessors", () => {
  it("lists only the timestamp authorities on a fresh install, naming the ones configured", () => {
    expect(parties({})).toEqual(["tsa.one.test, tsa.two.test"]);
  });

  it("lists nothing, and needs nothing, with every option off and the database unread", () => {
    expect(parties({ TSA_ENABLED: "false" }, { tsaUrls: null, webhookCount: 0, aiReady: true })).toEqual([]);
    expect(parties({}, { tsaUrls: null, webhookCount: 0, aiReady: true })).toEqual(["RFC 3161 timestamp authorities"]);
  });

  it("names the mail backend actually in use", () => {
    expect(parties({ EMAIL_BACKEND: "resend", RESEND_API_KEY: "re_x" })).toContain("Resend");
    expect(parties({ EMAIL_BACKEND: "smtp", SMTP_URL: "smtp://u:secret@mail.example.com:587" })).toContain(
      "SMTP relay at mail.example.com",
    );
  });

  it("names a public host and keeps a private one off the page", () => {
    for (const host of ["10.0.0.5", "mailpit", "relay.internal", "mail.corp", "[fd00::1]"])
      expect(parties({ EMAIL_BACKEND: "smtp", SMTP_URL: `smtp://${host}:25` })).toContain("The operator's SMTP relay");
    const tsa = { tsaUrls: ["http://10.1.1.1/tsa", "https://tsa.one.test/"], webhookCount: 0, aiReady: true };
    expect(parties({}, tsa)).toEqual(["tsa.one.test"]);
    expect(parties({}, { tsaUrls: ["not a url u:secret"], webhookCount: 0, aiReady: true })).toEqual(["RFC 3161 timestamp authorities"]);
  });

  it("names no AI party when Admin is not connected, even with a leftover vendor key in .env", () => {
    const rows = subprocessors(parseEnv({ ...base, AI_API_KEY: "sk-ant-x", AI_MODEL_FAST: "m" }), facts);
    expect(rows.map((r) => r.party)).not.toContain("Anthropic");
    expect(rows.map((r) => r.party)).not.toContain("The AI provider set in Foxden Admin");
  });

  it("names no AI party while Admin's gateway has no model for Corsac (connected, no AI key)", () => {
    const connected = { CODEFOX_AUTH_ORIGIN: "https://admin.example.com", CODEFOX_AUTH_FEED_SECRET: "s".repeat(32) };
    expect(parties(connected, { ...facts, aiReady: false })).not.toContain("The AI provider set in Foxden Admin");
    expect(parties(connected, { ...facts, aiReady: false })).toContain("Foxden Admin");
  });

  it("says what the model sees, through Admin's gateway", () => {
    const rows = subprocessors(parseEnv({ ...base, CODEFOX_AUTH_ORIGIN: "https://admin.example.com", CODEFOX_AUTH_FEED_SECRET: "s".repeat(32) }), facts);
    const ai = rows.find((r) => r.party === "The AI provider set in Foxden Admin");
    expect(ai?.data).toContain("signers' names");
    expect(ai?.data).toContain("Never the PDF");
  });

  it("points at Admin's gateway when connected, and names no vendor it cannot know", () => {
    const list = parties({ CODEFOX_AUTH_ORIGIN: "https://admin.example.com", CODEFOX_AUTH_FEED_SECRET: "s".repeat(32) });
    expect(list).toEqual(expect.arrayContaining(["The AI provider set in Foxden Admin", "Foxden Admin"]));
  });

  it("shows a host only when the operator names one, and direct Google only without Admin's door", () => {
    expect(parties({ HOSTING_PROVIDER: "Acme Cloud" })[0]).toBe("Acme Cloud");
    const google = { GOOGLE_CLIENT_ID: "id", GOOGLE_CLIENT_SECRET: "secret" };
    expect(parties(google)).toContain("Google");
    expect(parties({ ...google, CODEFOX_AUTH_ISSUER: "https://admin.example.com" })).not.toContain("Google");
  });

  it("names Microsoft as a subprocessor only while its own sign-in is on", () => {
    const microsoft = { ENTRA_CLIENT_ID: "id", ENTRA_CLIENT_SECRET: "secret" };
    expect(parties(microsoft)).toContain("Microsoft");
    expect(parties({})).not.toContain("Microsoft");
    expect(parties({ ...microsoft, CODEFOX_AUTH_ISSUER: "https://admin.example.com" })).not.toContain("Microsoft");
  });

  it("never prints a credential", () => {
    const rows = subprocessors(
      parseEnv({ ...base, EMAIL_BACKEND: "smtp", SMTP_URL: "smtp://u:hunter2@mail.example.com:587" }),
      facts,
    );
    expect(JSON.stringify(rows)).not.toContain("hunter2");
  });
});
