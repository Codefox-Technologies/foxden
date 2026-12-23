import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, inArray, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { AgentAdminError, LastAdminError } from "@codefox/shared/access";
import {
  setUserActive,
  setUserRole,
  setUserRoleByEmail,
  UserNotFoundError,
} from "./roles";

/**
 * The guard counts admins instance-wide, so this suite must hold the only ones while it runs. It demotes the
 * others and restores them after, and deletes only its own rows: sibling suites' documents, invites and keys
 * point at theirs.
 */
let priorAdmins: string[] = [];
const created: string[] = [];

async function makeUser(email: string, role: "admin" | "member") {
  const id = newId("usr");
  const [row] = await db
    .insert(users)
    .values({ id, email, name: email.split("@")[0]!, role })
    .returning();
  created.push(id);
  return row!;
}

async function adminCount() {
  const rows = await db.select({ id: users.id }).from(users).where(eq(users.role, "admin"));
  return rows.length;
}

async function dropCreated() {
  if (created.length === 0) return;
  await db.delete(users).where(inArray(users.id, created));
  created.length = 0;
}

describe("roles", () => {
  beforeAll(async () => {
    const admins = await db.select({ id: users.id }).from(users).where(eq(users.role, "admin"));
    priorAdmins = admins.map((a) => a.id);
    if (priorAdmins.length > 0) {
      await db.update(users).set({ role: "member" }).where(inArray(users.id, priorAdmins));
    }
  });

  afterAll(async () => {
    await dropCreated();
    if (priorAdmins.length > 0) {
      await db.update(users).set({ role: "admin" }).where(inArray(users.id, priorAdmins));
    }
  });

  it("promotes a member to admin", async () => {
    const member = await makeUser("member@codefox.ai", "member");
    await makeUser("founder@codefox.ai", "admin");
    const updated = await setUserRole(db, member.id, "admin");
    expect(updated.role).toBe("admin");
    expect(await adminCount()).toBe(2);
  });

  it("demotes a manager while another remains", async () => {
    const [extra] = await db.select().from(users).where(eq(users.email, "member@codefox.ai"));
    const updated = await setUserRole(db, extra!.id, "member");
    expect(updated.role).toBe("member");
    expect(await adminCount()).toBe(1);
  });

  it("refuses to demote the last manager", async () => {
    const [founder] = await db.select().from(users).where(eq(users.email, "founder@codefox.ai"));
    await expect(setUserRole(db, founder!.id, "member")).rejects.toThrow(LastAdminError);
    await expect(setUserRole(db, founder!.id, "member")).rejects.toThrow(
      /^This is the only manager.* promote someone else before changing this role$/,
    );
    // The instance still has its admin — the refusal rolled nothing forward.
    expect(await adminCount()).toBe(1);
  });

  it("is idempotent — setting the role a user already has is a no-op", async () => {
    const [founder] = await db.select().from(users).where(eq(users.email, "founder@codefox.ai"));
    const same = await setUserRole(db, founder!.id, "admin");
    expect(same.role).toBe("admin");
    expect(await adminCount()).toBe(1);
  });

  it("matches email case-insensitively", async () => {
    await makeUser("ty@codefox.ai", "member");
    const updated = await setUserRoleByEmail(db, "  TY@Codefox.AI  ", "admin");
    expect(updated.role).toBe("admin");
    expect(updated.email).toBe("ty@codefox.ai");
  });

  it("reports unknown users rather than silently doing nothing", async () => {
    await expect(setUserRole(db, "usr_nope", "admin")).rejects.toThrow(UserNotFoundError);
    await expect(setUserRoleByEmail(db, "ghost@codefox.ai", "admin")).rejects.toThrow(
      UserNotFoundError,
    );
  });

  it("two managers demoting each other cannot both succeed", async () => {
    await dropCreated();
    const a = await makeUser("a@codefox.ai", "admin");
    const b = await makeUser("b@codefox.ai", "admin");

    // Hold the role lock in an outer transaction so both demotions are in flight and blocked before either counts
    // admins. Without serialization each would read "one other admin remains" and commit.
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const holder = db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(${874_233_902})`);
      await gate;
    });

    const inFlight = Promise.allSettled([
      setUserRole(db, a.id, "member"),
      setUserRole(db, b.id, "member"),
    ]);
    // Give both calls time to reach the lock and block on it.
    await new Promise((r) => setTimeout(r, 250));
    release();
    await holder;

    const results = await inFlight;
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const rejected = results.filter((r) => r.status === "rejected");
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(LastAdminError);
    expect(await adminCount()).toBe(1);
  });

  it("counts only ACTIVE managers when refusing a demotion", async () => {
    // Demotion and deactivation must count admins the same way: neither may count a switched-off one.
    await dropCreated();
    const working = await makeUser(`active-admin-${newId("usr")}@x.com`, "admin");
    const switchedOff = await makeUser(`off-admin-${newId("usr")}@x.com`, "admin");
    await setUserActive(db, switchedOff.id, false);

    // Two rows say `admin`; only one of them administers anything.
    expect(await adminCount()).toBe(2);
    await expect(setUserRole(db, working.id, "member")).rejects.toBeInstanceOf(LastAdminError);

    const [after] = await db.select().from(users).where(eq(users.id, working.id));
    expect(after!.role).toBe("admin");
  });

  it("refuses a manager promoting an agent to admin, whoever asks (0033)", async () => {
    await dropCreated();
    await makeUser(`agent-admin-${newId("usr")}@x.com`, "admin");
    const id = newId("usr");
    await db.insert(users).values({ id, email: `agent-${id}@agents.test`, name: "Agent", kind: "agent" });
    created.push(id);

    await expect(setUserRole(db, id, "admin")).rejects.toBeInstanceOf(AgentAdminError);
    await expect(setUserRole(db, id, "admin")).rejects.toThrow(
      /^An agent is always a member: it cannot be made a manager$/,
    );
    const [agent] = await db.select().from(users).where(eq(users.id, id));
    expect(agent!.role).toBe("member");
    // Setting the role it already has stays the no-op it is for anyone.
    expect((await setUserRole(db, id, "member")).role).toBe("member");
  });
});
