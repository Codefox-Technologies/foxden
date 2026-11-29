import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { REVOCATION_CURSOR_START, type AccessChangeEntry } from "@codefox/shared/contracts/revocations.ts";
import { getDb, pgClient } from "@/lib/db/client";
import { organisations } from "@/lib/db/schema";
import { storedCursor, storedFeed } from "./store";

// The fold of Admin's feed as every process shares it (0015).
const cursor = (n: number) => String(n).padStart(20, "0");
const entry = (n: number, kind: "granted" | "revoked" = "granted"): AccessChangeEntry =>
  kind === "granted"
    ? { kind, orgId: "org_x", id: `grt_${n}`, identityId: `idn_${n}`, app: "library", externalUserId: `usr_${n}`, grantedAt: new Date(0).toISOString(), role: "member", expiresAt: null, cursor: cursor(n) }
    : { kind, orgId: "org_x", id: `rev_${n}`, identityId: `idn_${n}`, app: "library", externalUserId: `usr_${n}`, revokedAt: new Date(0).toISOString(), reason: "grant_revoked", cursor: cursor(n) };

describe("the stored access feed", () => {
  it("keeps what two processes fold at once, moves the cursor only forward, and reads the entries again only when they changed", async () => {
    const origin = `https://admin-${randomUUID()}.store.test`;
    const app = storedFeed(getDb, () => origin);
    const collab = storedFeed(getDb, () => origin);
    expect(await app.load()).toBeNull();

    // Both started from nothing, and each folded a different page.
    await Promise.all([app.save({ cursor: cursor(2), entries: [entry(1), entry(2)] }), collab.save({ cursor: cursor(3), entries: [entry(3, "revoked")] })]);
    const both = await app.load();
    expect(both!.cursor).toBe(cursor(3));
    expect(both!.entries.map((e) => e.id).sort()).toEqual(["grt_1", "grt_2", "rev_3"]);
    expect(await collab.load()).toEqual(both);
    expect(await app.load()).toBe(both); // unchanged: the same fold, not a fresh read

    // An older fold saved late takes nothing back.
    await app.save({ cursor: cursor(1), entries: [entry(1)] });
    expect(await storedCursor(getDb(), origin)).toBe(cursor(3));
    expect((await collab.load())!.entries).toHaveLength(3);
    expect(await storedCursor(getDb(), `https://admin-${randomUUID()}.store.test`)).toBe(REVOCATION_CURSOR_START);
  });

  it("announces a change on library_access to every organisation, and a save that adds nothing not at all", async () => {
    const origin = `https://admin-${randomUUID()}.store.test`;
    const store = storedFeed(getDb, () => origin);
    const heard: string[] = [];
    const listening = await pgClient().listen("library_access", (org) => heard.push(org));
    try {
      await store.save({ cursor: cursor(1), entries: [entry(1)] });
      await new Promise((r) => setTimeout(r, 300));
      const [row] = await getDb().select({ n: sql<number>`count(*)::int` }).from(organisations);
      expect(new Set(heard).size).toBe(row!.n);
      heard.length = 0;
      await store.save({ cursor: cursor(1), entries: [entry(1)] });
      await new Promise((r) => setTimeout(r, 300));
      expect(heard).toEqual([]);
    } finally {
      await listening.unlisten();
    }
  });
});
