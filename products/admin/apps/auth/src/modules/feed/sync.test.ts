import { describe, expect, it } from "vitest";
import type { DbOrTx } from "@/db/client";
import type { AppMirror } from "@/modules/mirror/service";
import { MANY_WAITING, accessHeard, accessHeardByApp } from "./sync";

const mirror = (over: Partial<AppMirror> = {}): AppMirror => ({
  app: "pampas",
  origin: "https://forms.example",
  status: "ok",
  users: 3,
  feedCursor: "00000000000000000000",
  enforcement: "enforce",
  latencyMs: 9,
  roles: null,
  peopleManagedBy: "admin",
  config: null,
  build: null,
  detail: null,
  ...over,
});

/** A database that answers every count with `unread`, and remembers that it was asked. */
function countingDb(unread: number) {
  const asked: unknown[] = [];
  const db = { select: () => ({ from: () => ({ where: async (clause: unknown) => (asked.push(clause), [{ unread }]) }) }) };
  return { db: db as unknown as DbOrTx, asked };
}

describe("whether a product has read the latest access changes (F6)", () => {
  it("counts the product's own unread changes, never the distance between two positions", () => {
    const heard = accessHeard(mirror(), 2);
    expect(heard).toMatchObject({ state: "waiting", waiting: 2, label: "2 changes to read", tone: "warn" });
    expect(heard.detail).toBe("It has 2 changes to read, and reads them the next time someone uses it.");
    expect(heard.label).not.toMatch(/behind/);
  });

  it("is up to date when nothing of its own comes after the position it reports", () => {
    expect(accessHeard(mirror({ feedCursor: "00000000000000000007" }), 0)).toMatchObject({ state: "current", waiting: 0, label: "Up to date", tone: "good" });
  });

  it("says one change in the singular, and turns to a problem from ten", () => {
    expect(accessHeard(mirror(), 1)).toMatchObject({ label: "1 change to read", detail: "It has 1 change to read, and reads it the next time someone uses it." });
    expect(accessHeard(mirror(), MANY_WAITING - 1).tone).toBe("warn");
    expect(accessHeard(mirror(), MANY_WAITING).tone).toBe("bad");
  });

  it("does not guess for a product that did not answer or did not say how far it has read", () => {
    expect(accessHeard(null, null)).toMatchObject({ state: "unknown", label: "Not connected", waiting: null });
    expect(accessHeard(mirror({ status: "unreachable", feedCursor: null }), null)).toMatchObject({ state: "unknown", label: "Not answering" });
    expect(accessHeard(mirror({ status: "not_configured", feedCursor: null }), null)).toMatchObject({ state: "unknown", label: "Not connected" });
    expect(accessHeard(mirror({ feedCursor: null }), null)).toMatchObject({ state: "unknown", label: "Has not reported yet" });
    expect(accessHeard(mirror({ feedCursor: "not a position" }), 3)).toMatchObject({ state: "unknown", label: "Has not reported yet" });
  });

  it("does not call a product that follows no changes behind", () => {
    expect(accessHeard(mirror({ enforcement: "off" }), 5)).toMatchObject({ state: "off", waiting: null, label: "Not following changes", tone: "neutral" });
  });

  it("answers for every product in one call, asking the database only about a product that reported a position", async () => {
    const { db, asked } = countingDb(2);
    const heard = await accessHeardByApp(db, [
      mirror({ app: "pampas" }),
      mirror({ app: "fennec", status: "unreachable", feedCursor: null }),
      mirror({ app: "corsac", enforcement: "off" }),
    ]);
    expect(asked).toHaveLength(1);
    expect(heard.get("pampas")).toMatchObject({ state: "waiting", waiting: 2 });
    expect(heard.get("fennec")).toMatchObject({ state: "unknown", label: "Not answering" });
    expect(heard.get("corsac")).toMatchObject({ state: "off" });
  });
});
