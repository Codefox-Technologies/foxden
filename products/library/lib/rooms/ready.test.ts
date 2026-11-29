import { describe, expect, it } from "vitest";
import { MAIL_FIRST, publishBlocked, readiness, type ReadinessFacts } from "./ready";

const facts = (over: Partial<ReadinessFacts> = {}): ReadinessFacts => ({ published: false, closed: false, items: 2, lockedForEveryone: 0, needsMail: 0, people: 0, shared: 0, ...over });
const access = (f: ReadinessFacts) => readiness(f).checks.find((c) => c.key === "access")!;

describe("readiness", () => {
  it("is ready with something to show and nothing shut", () => {
    expect(readiness(facts()).state).toBe("ready");
    expect(publishBlocked(readiness(facts()).checks)).toBeNull();
  });

  it("holds a room back while what it shows needs email that is not set up", () => {
    const f = facts({ needsMail: 2 });
    expect(readiness(f).state).toBe("draft");
    expect(access(f)).toMatchObject({ status: "error", words: "2 things in it need email, which is not set up yet" });
    expect(publishBlocked(readiness(f).checks)).toBe(MAIL_FIRST);
    expect(access(facts({ needsMail: 1 })).words).toBe("1 thing in it needs email, which is not set up yet");
  });

  it("says locked for everyone first, with its own line", () => {
    const f = facts({ lockedForEveryone: 1, needsMail: 1 });
    expect(access(f).words).toBe("1 item is locked for everyone");
    expect(publishBlocked(readiness(f).checks)).toBe("Something in it is locked for everyone: say when it opens, or take it out.");
  });

  it("names who publishing sends to once people are named, and asks who otherwise", () => {
    const share = (f: ReadinessFacts) => readiness(f).checks.find((c) => c.key === "share")!.words;
    expect(share(facts())).toBe("Choose who can open it, then send them the link");
    expect(share(facts({ people: 1 }))).toBe("Publish it to send 1 person their link");
    expect(share(facts({ people: 3 }))).toBe("Publish it to send 3 people their link");
  });
});
