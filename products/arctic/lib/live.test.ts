import { afterEach, describe, expect, it, vi } from "vitest";

// `lib/live.ts` starts with `import "server-only"` — stub the guard, same
// pattern as lib/db.mem.test.ts / lib/calendar-events.test.ts.
vi.mock("server-only", () => ({}));

const { publish, subscribe } = await import("./live");

// The channel map lives on globalThis and survives across tests in this file —
// every test unsubscribes what it creates so channels stay pruned.
const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const c of cleanups.splice(0)) c();
});

function sub(org: string, cb: (e: unknown) => void) {
  const off = subscribe(org, cb as never);
  cleanups.push(off);
  return off;
}

describe("realtime bus", () => {
  it("delivers an event to every subscriber on the org", () => {
    const a: unknown[] = [];
    const b: unknown[] = [];
    sub("org_1", (e) => a.push(e));
    sub("org_1", (e) => b.push(e));
    publish("org_1", { topic: "meeting", id: "m_1" });
    expect(a).toEqual([{ topic: "meeting", id: "m_1" }]);
    expect(b).toEqual([{ topic: "meeting", id: "m_1" }]);
  });

  it("isolates orgs — a subscriber never sees another org's events", () => {
    const mine: unknown[] = [];
    const theirs: unknown[] = [];
    sub("org_1", (e) => mine.push(e));
    sub("org_2", (e) => theirs.push(e));
    publish("org_1", { topic: "meetings" });
    expect(mine).toEqual([{ topic: "meetings" }]);
    expect(theirs).toEqual([]);
  });

  it("publish with no subscribers is a safe no-op", () => {
    expect(() => publish("org_empty", { topic: "calendar" })).not.toThrow();
  });

  it("unsubscribe removes only its own callback", () => {
    const a: unknown[] = [];
    const b: unknown[] = [];
    const offA = sub("org_1", (e) => a.push(e));
    sub("org_1", (e) => b.push(e));
    offA();
    publish("org_1", { topic: "people" });
    expect(a).toEqual([]); // gone
    expect(b).toEqual([{ topic: "people" }]); // still delivered
  });

  it("one throwing listener does not break the others", () => {
    const ok: unknown[] = [];
    sub("org_1", () => {
      throw new Error("boom");
    });
    sub("org_1", (e) => ok.push(e));
    expect(() => publish("org_1", { topic: "meetings" })).not.toThrow();
    expect(ok).toEqual([{ topic: "meetings" }]);
  });

  it("a delivered event still reaches a subscriber added mid-session", () => {
    const late: unknown[] = [];
    publish("org_1", { topic: "meetings" }); // no one listening yet
    sub("org_1", (e) => late.push(e));
    publish("org_1", { topic: "meetings" });
    expect(late).toEqual([{ topic: "meetings" }]); // only the second one
  });

  it("announces transcript growth without carrying content or a cursor", () => {
    const seen: unknown[] = [];
    sub("org_1", (e) => seen.push(e));
    publish("org_1", { topic: "transcript", id: "m_1" });
    expect(seen).toEqual([{ topic: "transcript", id: "m_1" }]);
    // The tenancy invariant this bus documents: the signal names WHAT changed,
    // never what was said and never how much. This bus fans out to the whole
    // org including meetings the recipient cannot read, so any content — or any
    // count describing one — would leak before an authz check ever runs.
    expect(JSON.stringify(seen)).not.toMatch(/text|speaker|seq|count/i);
  });

  it("isolates transcript signals across orgs", () => {
    const mine: unknown[] = [];
    const theirs: unknown[] = [];
    sub("org_1", (e) => mine.push(e));
    sub("org_2", (e) => theirs.push(e));
    publish("org_1", { topic: "transcript", id: "m_1" });
    expect(mine).toHaveLength(1);
    expect(theirs).toEqual([]);
  });

  it("announces extension changes without carrying generated content", () => {
    const mine: unknown[] = [];
    const theirs: unknown[] = [];
    sub("org_1", (e) => mine.push(e));
    sub("org_2", (e) => theirs.push(e));
    publish("org_1", { topic: "extension", extension: "test-extension", id: "m_private" });
    expect(mine).toEqual([
      { topic: "extension", extension: "test-extension", id: "m_private" },
    ]);
    expect(theirs).toEqual([]);
    expect(Object.keys(mine[0] as object).sort()).toEqual(["extension", "id", "topic"]);
    expect(JSON.stringify(mine)).not.toMatch(/title|body|quote|artifact|worker|transcript/i);
  });
});
