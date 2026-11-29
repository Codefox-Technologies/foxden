import { describe, expect, it } from "vitest";
import { allOffChange, applyEmailChange, applyPreferencesChange, readEmailChange, readPreferencesChange, type EmailTopic } from "../src/notifications/email.ts";

const topics: EmailTopic[] = [
  { id: "mention", label: "Mentions", email: "now", offers: ["now", "digest", "off"], own: false },
  { id: "reply", label: "Replies", email: "digest", offers: ["now", "digest", "off"], own: true },
  { id: "signed", label: "Signed", email: "off", offers: ["now", "off"], own: false },
];

describe("readEmailChange", () => {
  it("reads any number of topics at once", () => {
    expect(readEmailChange({ choices: { mention: "off", reply: "now" } }, topics)).toEqual({ mention: "off", reply: "now" });
  });

  it("refuses a topic the person cannot choose for (a body naming another product's or a made-up topic)", () => {
    expect(readEmailChange({ choices: { mention: "off", constructor: "off" } }, topics)).toBeNull();
    expect(readEmailChange({ choices: { admin: "now" } }, topics)).toBeNull();
  });

  it("refuses a choice the topic does not offer, and anything that is not a choice", () => {
    expect(readEmailChange({ choices: { signed: "digest" } }, topics)).toBeNull();
    expect(readEmailChange({ choices: { mention: "always" } }, topics)).toBeNull();
    expect(readEmailChange({ choices: { mention: true } }, topics)).toBeNull();
  });

  it("refuses an empty change and a body of another shape", () => {
    for (const body of [null, "x", [], {}, { choices: {} }, { choices: [] }, { choices: "off" }]) expect(readEmailChange(body, topics)).toBeNull();
  });
});

describe("applyEmailChange and allOffChange", () => {
  it("makes a changed topic the person's own and leaves the rest", () => {
    const next = applyEmailChange(topics, { mention: "digest" });
    expect(next[0]).toMatchObject({ email: "digest", own: true });
    expect(next[1]).toBe(topics[1]);
  });

  it("turns off only what is on, and says so when nothing is", () => {
    expect(allOffChange(topics)).toEqual({ mention: "off", reply: "off" });
    expect(allOffChange(applyEmailChange(topics, { mention: "off", reply: "off" }))).toBeNull();
  });
});

describe("readPreferencesChange and applyPreferencesChange", () => {
  const prefs = {
    topics: [
      { id: "mention", label: "Mentions", email: "now" as const, offers: ["now", "digest", "off"] as const, own: false, inbox: true },
      { id: "signed", label: "Signed", email: "off" as const, offers: ["now", "off"] as const, own: false },
    ],
    mail: true,
    digest: { value: "daily", options: [{ value: "daily", label: "Every day" }, { value: "off", label: "Off" }] },
  };

  it("reads an email choice, an inbox switch and the digest, each alone or together", () => {
    expect(readPreferencesChange({ choices: { mention: "off" } }, prefs)).toEqual({ email: { mention: "off" }, inbox: {} });
    expect(readPreferencesChange({ inbox: { mention: false } }, prefs)).toEqual({ email: {}, inbox: { mention: false } });
    expect(readPreferencesChange({ digest: "off" }, prefs)).toEqual({ email: {}, inbox: {}, digest: "off" });
  });

  it("refuses an inbox switch on a topic that has none, a non-boolean, and a digest it does not offer", () => {
    expect(readPreferencesChange({ inbox: { signed: false } }, prefs)).toBeNull();
    expect(readPreferencesChange({ inbox: { mention: "no" } }, prefs)).toBeNull();
    expect(readPreferencesChange({ digest: "hourly" }, prefs)).toBeNull();
    expect(readPreferencesChange({ digest: "off" }, { ...prefs, digest: null })).toBeNull();
  });

  it("refuses an empty change and a bad email choice inside a good one", () => {
    expect(readPreferencesChange({}, prefs)).toBeNull();
    expect(readPreferencesChange({ choices: { signed: "digest" }, digest: "off" }, prefs)).toBeNull();
  });

  it("applies a change, marking each changed topic the person's own", () => {
    const next = applyPreferencesChange(prefs as never, { inbox: { mention: false }, digest: "off" });
    expect(next.topics[0]).toMatchObject({ inbox: false, own: true, email: "now" });
    expect(next.topics[1]).toBe(prefs.topics[1]);
    expect(next.digest?.value).toBe("off");
  });
});
