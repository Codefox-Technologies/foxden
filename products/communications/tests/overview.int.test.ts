import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { provisionUser } from "@/lib/auth/service";
import { createDatabase, type Database } from "@/lib/db/client";
import { inboxGrants, inboxes } from "@/lib/db/schema";
import { getCulpeoOverview } from "@/lib/domain/overview";
import { sendVisitorMessage, startVisitorSession } from "@/lib/domain/visitor";
import { prepareTestDatabase, resetTestDatabase, TEST_DATABASE_URL } from "./helpers/database";

const generalInboxId = "00000000-0000-4000-8000-000000000001";

describe("the Overview board", () => {
  let db: Database;
  let close: () => Promise<void>;

  beforeAll(async () => {
    process.env.APP_SECRET = "a-communications-test-secret-long-enough";
    process.env.DATABASE_URL = TEST_DATABASE_URL;
    process.env.BASE_URL = "https://communications.example.test";
    await prepareTestDatabase();
    ({ db, close } = createDatabase(TEST_DATABASE_URL));
  });
  beforeEach(async () => resetTestDatabase());
  afterAll(async () => close?.());

  async function conversation(inboxSlug: string): Promise<string> {
    const session = await startVisitorSession(db, { inboxSlug, name: "Visitor" });
    return (await sendVisitorMessage(db, session.token, { body: "A question", requestId: randomUUID() })).id!;
  }

  it("counts the queue only inside the inboxes the viewer can open", async () => {
    const admin = await provisionUser(db, { email: "admin@example.test", name: "Admin", password: "long-password-one", role: "admin" });
    const member = await provisionUser(db, { email: "member@example.test", name: "Member", password: "long-password-two", role: "member" });
    await db.insert(inboxGrants).values({ inboxId: generalInboxId, userId: member.id });
    const privateInboxId = randomUUID();
    await db.insert(inboxes).values({ id: privateInboxId, name: "Private", slug: "private" });

    await conversation("general");
    await conversation("private");

    const adminView = await getCulpeoOverview(db, admin);
    expect(adminView.total).toBe(2);
    expect(adminView.queue).toMatchObject({ open: 2, unassigned: 2, awaitingFirstReply: 2 });
    expect(adminView.queue.oldestWaitingSince).not.toBeNull();
    expect(adminView.throughput).toMatchObject({ opened: 2, resolved: 0 });
    expect(adminView.trend.at(-1)).toMatchObject({ opened: 2, resolved: 0 });
    expect(adminView.channels).toEqual([{ channel: "web", conversations: 2 }]);

    // A member must not be able to learn the size of an inbox they are not
    // granted by reading a total here.
    const memberView = await getCulpeoOverview(db, member);
    expect(memberView.total).toBe(1);
    expect(memberView.queue).toMatchObject({ open: 1, unassigned: 1, awaitingFirstReply: 1 });
    expect(memberView.throughput).toMatchObject({ opened: 1 });

    // And the filter narrows inside that, never past it: an id the viewer may
    // not see matches nothing rather than being refused, the way a stale list
    // filter already behaves.
    expect((await getCulpeoOverview(db, admin, { inboxId: privateInboxId })).total).toBe(1);
    expect((await getCulpeoOverview(db, member, { inboxId: privateInboxId })).total).toBe(0);
  });
});
