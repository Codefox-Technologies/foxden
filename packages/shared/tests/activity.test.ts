import { describe, expect, it } from "vitest";
import { ACTIVITY_PAGE_MAX, activityEntrySchema, activityPageSchema, activityRequest, answerActivity, type ActivityEntry } from "../src/contracts/activity.ts";
import { activityAnswer } from "../src/contracts/activity-read.ts";
import { decodeCursor } from "../src/list/cursor.ts";

const SECRET = "feed-secret-for-the-activity-tests";
const NOW = Date.UTC(2026, 10, 12, 4, 0, 0);

const entry = (n: number): ActivityEntry => ({
  id: `evt_${n}`,
  at: new Date(NOW - n * 1000).toISOString(),
  action: "lead.stage_changed",
  actor: { kind: "person", ref: `usr_${n}` },
  subject: { type: "lead", id: `lead_${n}` },
});

function ask(after: string | null, limit?: number, secret = SECRET) {
  const { url, headers } = activityRequest("https://crm.example/", secret, after, limit, NOW);
  return new Request(url, { headers });
}

describe("a product's activity, read by Admin", () => {
  it("answers one signed page, oldest first, with the position after it", async () => {
    const seen: [string | null, number][] = [];
    const response = await answerActivity(ask("pos_1", 2), {
      app: "fennec",
      secret: SECRET,
      now: () => NOW,
      read: async (after, limit) => {
        seen.push([after, limit]);
        return { entries: [entry(2), entry(1)], next: "pos_3" };
      },
    });
    expect(response.status).toBe(200);
    expect(seen).toEqual([["pos_1", 2]]);
    const page = activityPageSchema.parse(await response.json());
    expect(page).toMatchObject({ v: 1, app: "fennec", next: "pos_3" });
    expect(page.entries.map((row) => row.id)).toEqual(["evt_2", "evt_1"]);
  });

  it("keeps the position it was asked from when there is nothing newer", async () => {
    const response = await answerActivity(ask("pos_9"), { app: "fennec", secret: SECRET, now: () => NOW, read: async () => ({ entries: [], next: null }) });
    expect(await response.json()).toMatchObject({ entries: [], next: "pos_9" });
  });

  it("never asks the reader for more than a page", async () => {
    let asked = 0;
    await answerActivity(ask(null, 5000), { app: "fennec", secret: SECRET, now: () => NOW, read: async (_after, limit) => { asked = limit; return { entries: [], next: null }; } });
    expect(asked).toBe(ACTIVITY_PAGE_MAX);
  });

  it("has no route without a secret, and refuses a wrong one, a stale one and a changed query", async () => {
    const read = async () => ({ entries: [entry(1)], next: "pos_1" });
    expect((await answerActivity(ask(null), { app: "fennec", secret: null, now: () => NOW, read })).status).toBe(404);
    expect((await answerActivity(ask(null, undefined, "another-secret-entirely-0000000"), { app: "fennec", secret: SECRET, now: () => NOW, read })).status).toBe(401);
    expect((await answerActivity(ask(null), { app: "fennec", secret: SECRET, now: () => NOW + 10 * 60_000, read })).status).toBe(401);
    // The position is part of what was signed: a read cannot be replayed from somewhere else in the log.
    const signed = ask("pos_1");
    const moved = new Request(signed.url.replace("pos_1", "pos_0"), { headers: signed.headers });
    expect((await answerActivity(moved, { app: "fennec", secret: SECRET, now: () => NOW, read })).status).toBe(401);
  });

  it("refuses an entry that carries anything but ids and a key", () => {
    const withBody = { v: 1, app: "fennec", next: null, entries: [{ ...entry(1), before: { name: "A" } }] };
    expect(activityPageSchema.safeParse(withBody).success).toBe(false);
    const withActorName = { v: 1, app: "fennec", next: null, entries: [{ ...entry(1), actor: { kind: "person", ref: "usr_1", email: "a@b.c" } }] };
    expect(activityPageSchema.safeParse(withActorName).success).toBe(false);
  });
});

describe("a product's rows, as an answer", () => {
  it("turns rows into valid entries and points after the last one, to the microsecond", () => {
    const answer = activityAnswer([
      { id: "a1", at: new Date("2026-11-12T03:00:00.123Z"), key: "2026-11-12T03:00:00.123456Z", action: "form.publish", actorKind: "person", actorRef: "usr_1", subjectType: "form", subjectId: "frm_1" },
      { id: 42n, at: new Date("2026-11-12T03:00:01.000Z"), key: "2026-11-12T03:00:01.000900Z", action: "x".repeat(300), actorKind: "system", subjectId: "" },
    ]);
    for (const entry of answer.entries) expect(activityEntrySchema.safeParse(entry).success).toBe(true);
    expect(answer.entries[1]).toMatchObject({ id: "42", actor: { kind: "system", ref: null }, subject: { type: null, id: null } });
    expect(answer.entries[1]!.action).toHaveLength(200);
    expect(decodeCursor(answer.next)).toEqual({ k: "2026-11-12T03:00:01.000900Z", id: "42" });
  });

  it("has no position to give when there are no rows", () => {
    expect(activityAnswer([])).toEqual({ entries: [], next: null });
  });
});
