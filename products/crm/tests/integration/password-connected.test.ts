import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { newId } from "@/common/ids";

const session = vi.hoisted(() => ({ id: "" }));
vi.mock("@/lib/session", () => ({
  requireUser: async () => ({ id: session.id, role: "member" }),
  requireAdmin: async () => ({ id: session.id, role: "admin" }),
  setSessionCookie: async () => {},
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
// An install connected to Codefox Admin: the login page's door is Codefox.
vi.mock("@/modules/auth/sign-in-doors", () => ({ signInDoors: () => ({}), signInDoor: () => "codefox" }));

/**
 * Connected to Codefox Admin, a person signs in there (the fresh-install test found the Account page
 * offering a local password). Somebody with no password is not given one, so Fennec never grows a second door Admin
 * does not manage; somebody who already has one keeps changing it, as the way in while Admin cannot be reached.
 */
describe("a password on an install connected to Codefox Admin", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let setPasswordAction: typeof import("@/app/(crm)/settings/actions").setPasswordAction;

  const form = (password: string) => {
    const data = new FormData();
    data.set("password", password);
    return data;
  };
  const hashOf = async (id: string) => (await db.select().from(schema.users).where(eq(schema.users.id, id)))[0]!.passwordHash;

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    ({ setPasswordAction } = await import("@/app/(crm)/settings/actions"));
  });

  afterAll(async () => {
    await sql.end({ timeout: 5 });
  });

  it("attack: somebody signed in through Codefox cannot start a local password that Admin does not manage", async () => {
    session.id = newId("usr");
    await db.insert(schema.users).values({ id: session.id, email: `${session.id}@example.test`, name: "Sso", role: "member" });
    expect(await setPasswordAction({}, form("a-long-enough-passphrase"))).toEqual({
      error: "You sign in through Foxden Admin, so Fennec keeps no password of its own for you.",
    });
    expect(await hashOf(session.id)).toBeNull();
  });

  it("lets somebody who already has one change it", async () => {
    session.id = newId("usr");
    await db.insert(schema.users).values({ id: session.id, email: `${session.id}@example.test`, name: "Had", role: "member", passwordHash: "x" });
    expect(await setPasswordAction({}, form("a-long-enough-passphrase"))).toEqual({ ok: true });
    expect(await hashOf(session.id)).not.toBe("x");
  });
});
