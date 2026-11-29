import { and, eq } from "drizzle-orm";
import { randomId } from "@codefox/shared/ids/index.ts";
import { describe, expect, it } from "vitest";
import { getDb } from "@/lib/db/client";
import { spaces, users } from "@/lib/db/schema";
import { seedOrg, seedPerson } from "@/lib/test/shell-factories";
import { receiveMemberInvitation } from "./members";

/**
 * A person Admin invites gets the account their first sign-in would make, so the foxden gateway reaches
 * Library as them before they have opened it (the answer is `created`, which Admin links).
 */
const db = () => getDb();
const invite = (email: string, name: string | null) => ({ email, name, kind: "person" as const, role: "member" });

describe("inviting a person", () => {
  it("makes their account in the organisation holding their domain, with a personal space, and answers created", async () => {
    const org = await seedOrg();
    await seedPerson(org);
    const email = `${randomId(8).toLowerCase()}@${org.domain}`;

    const answer = await receiveMemberInvitation(db(), invite(email, "New Person"));
    expect(answer).toMatchObject({ status: "created" });
    const [row] = await db().select().from(users).where(eq(users.email, email));
    expect(row).toMatchObject({ organisationId: org.id, kind: "person", name: "New Person", role: "member" });
    expect((answer as { externalUserId: string }).externalUserId).toBe(row!.id);
    expect(await db().select().from(spaces).where(and(eq(spaces.ownerId, row!.id), eq(spaces.kind, "personal")))).toHaveLength(1);

    // Sent again, it is the same person.
    expect(await receiveMemberInvitation(db(), invite(email, "New Person"))).toMatchObject({ status: "exists", externalUserId: row!.id });
  });

  it("stays invited, writing nothing, where no organisation holds the domain yet", async () => {
    const org = await seedOrg();
    await seedPerson(org);
    const email = `${randomId(8).toLowerCase()}@${randomId(8).toLowerCase()}.test`;
    expect(await receiveMemberInvitation(db(), invite(email, null))).toEqual({ status: "invited", externalUserId: null });
    expect(await db().select().from(users).where(eq(users.email, email))).toEqual([]);
  });
});
