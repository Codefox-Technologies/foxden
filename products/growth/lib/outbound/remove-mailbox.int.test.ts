import { afterAll, afterEach, beforeEach, expect, it, vi } from "vitest";

/** Removing a mailbox ends its Google grant only where no other app shares the client: Google ends it for all of them. */
const suite = vi.hoisted(() => ({ connected: false }));
vi.mock("@/lib/config/env", async (original) => ({ ...(await original<typeof import("@/lib/config/env")>()), adminConnected: () => suite.connected }));
const { resetDb, closeOwner } = await import("@/lib/test/db");
const { closeDb, getDb } = await import("@/lib/db/client");
const { outreachDomains, outreachMailboxes, outreachTokens, users } = await import("@/lib/db/schema");
const { keepTokens, setOutreachProviderFetchForTests } = await import("./mail/tokens");
const { removeMailbox } = await import("./mailboxes");

const db = getDb();
const asked = vi.fn(async () => new Response("{}"));

beforeEach(async () => {
  await resetDb();
  asked.mockClear();
  setOutreachProviderFetchForTests(asked as unknown as typeof fetch);
  const D = "outreach.larkmoor.test";
  await db.insert(users).values({ id: "usr_ada", email: "ada@larkmoor.test", name: "Ada", role: "admin" });
  await db.insert(outreachDomains).values({ id: "dom_out", domain: D, organisation: D, status: "passing", dkimSelector: "google", checks: {} as never, createdBy: "usr_ada" });
  await db.insert(outreachMailboxes).values({ id: "mbx_ada", domainId: "dom_out", address: `ada@${D}`, ownerId: "usr_ada", provider: "google", state: "active", createdBy: "usr_ada" });
  await keepTokens(db, "mbx_ada", "google", `ada@${D}`, { accessToken: "access", refreshToken: "refresh", grantedScopes: [], tokenExpiry: Date.now() + 3_600_000 } as never);
});
afterEach(() => {
  suite.connected = false;
  setOutreachProviderFetchForTests(undefined);
});
afterAll(async () => {
  await closeOwner();
  await closeDb();
});

const remove = async () => {
  const [ada] = await db.select().from(users);
  expect(await removeMailbox(db, ada!, "mbx_ada")).toMatchObject({ removed: true });
  // Its own copy goes either way.
  expect(await db.select().from(outreachTokens)).toEqual([]);
};

it("ends the grant at Google while Swift runs alone", async () => {
  await remove();
  expect(asked).toHaveBeenCalledOnce();
  expect(String((asked.mock.calls as unknown[][])[0]![0])).toContain("/revoke");
});

it("leaves the grant the other apps use while Foxden Admin is connected", async () => {
  suite.connected = true;
  await remove();
  expect(asked).not.toHaveBeenCalled();
});
