import { describe, expect, it } from "vitest";
import { applyPreferencesChange, readPreferencesChange, type EmailPreferences, type EmailTopic } from "../src/notifications/email.ts";
import { createInbox, type InboxConn } from "../src/notifications/inbox.ts";
import { changeToLevel, levelOf, levelsOffered, type NoticeLevel } from "../src/notifications/levels.ts";

const topic = (id: string, more: Partial<EmailTopic>): EmailTopic => ({ id, label: id, email: "off", offers: ["now", "off"], standard: "off", own: false, inbox: true, ...more });
const prefs = (topics: EmailTopic[], more: Partial<EmailPreferences> = {}): EmailPreferences => ({ mail: true, topics, ...more });
const at = (topics: EmailTopic[], level: NoticeLevel) => applyPreferencesChange(prefs(topics), changeToLevel(topics, level)).topics;

/** Fennec's shape (nothing mailed to start with, one topic that cannot be turned off), Library's and Cape's. */
const fennec = [topic("deals", {}), topic("attention", { inbox: undefined })];
const library = [
  topic("mention", { email: "now", standard: "now", offers: ["now", "digest", "off"] }),
  topic("reply", { email: "digest", standard: "digest", offers: ["now", "digest", "off"] }),
  topic("other", { offers: ["now", "digest", "off"] }),
];
const cape = [topic("callbacks", { offers: ["off"] })];

describe("one choice for an app", () => {
  it("reads what each app starts with as a level, so nobody has chosen a mix they never made", () => {
    expect([fennec, library, cape].map((t) => levelOf(t))).toEqual(["bell", "email", "bell"]);
    expect(levelOf([])).toBe("bell");
  });

  it("reaches every level it offers and reads it back, from any other", () => {
    for (const start of [fennec, library, cape]) {
      for (const first of levelsOffered(start)) {
        for (const then of levelsOffered(start)) expect(levelOf(at(at(start, first), then)), `${first} to ${then}`).toBe(then);
      }
    }
  });

  it("puts each topic back on the email it starts with, and mails at once where nothing starts with email", () => {
    expect(at(at(library, "off"), "email").map((t) => t.email)).toEqual(["now", "digest", "off"]);
    expect(at(fennec, "email").map((t) => t.email)).toEqual(["now", "now"]);
  });

  it("never turns off what a product does not let a person turn off", () => {
    expect(changeToLevel(fennec, "off").inbox).toEqual({ deals: false });
    expect(at(fennec, "off")[1]!.inbox).toBeUndefined();
  });

  it("offers no email where the app sends none", () => {
    expect(levelsOffered(cape)).toEqual(["bell", "off"]);
  });

  it("calls a mix chosen topic by topic a mix, and leaves it alone", () => {
    expect(levelOf([topic("a", { inbox: false }), topic("b", {})])).toBeNull();
  });
});

describe("a product's other choices", () => {
  const recap = { id: "recap", label: "Recap by email", value: "off", options: [{ value: "on", label: "On" }, { value: "off", label: "Off" }] };

  it("are read from a change only as a choice that is offered", () => {
    const p = prefs([], { extras: [recap] });
    expect(readPreferencesChange({ extras: { recap: "on" } }, p)).toEqual({ email: {}, inbox: {}, extras: { recap: "on" } });
    for (const bad of [{ recap: "sometimes" }, { other: "on" }, ["recap"], { recap: true }]) expect(readPreferencesChange({ extras: bad }, p)).toBeNull();
    expect(applyPreferencesChange(p, { extras: { recap: "on" } }).extras).toEqual([{ ...recap, value: "on" }]);
  });

  it("are the product's to keep: the inbox hands them over and draws them back", async () => {
    let value = "off";
    const inbox = createInbox({ topics: [], extras: { read: async () => [{ ...recap, value }], write: async (_user, change) => void (value = change.recap!) } });
    const none = (async () => []) as unknown as InboxConn;
    await inbox.applyPreferences(none, "u1", { email: {}, inbox: {}, extras: { recap: "on" } });
    expect((await inbox.preferences(none, "u1")).extras).toEqual([{ ...recap, value: "on" }]);
  });
});
