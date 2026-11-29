import { beforeEach, describe, expect, it, vi } from "vitest";
import { page } from "@/lib/links/test-fixtures";
import { seedOrg, seedPerson, seedSpace } from "@/lib/test/shell-factories";

/** `GET /api/graph/path`: the chain between two pages, and the same 404 for a page the reader cannot open as for a missing one (§7.5). */
const who = vi.hoisted(() => ({ user: null as unknown }));
vi.mock("@/lib/auth/require", async (orig) => ({
  ...(await orig<typeof import("@/lib/auth/require")>()),
  requireActionUser: async () => {
    if (!who.user) throw new Error("unauthorized");
    return who.user;
  },
}));

const { GET } = await import("@/app/api/graph/path/route");
const ask = (q: string) => GET(new Request(`http://x/api/graph/path?${q}`));

describe("GET /api/graph/path", () => {
  beforeEach(() => {
    who.user = null;
  });

  it("401s signed out, 400s without both ids, finds a chain, and hides what the reader cannot open", async () => {
    const org = await seedOrg();
    const ada = await seedPerson(org, { role: "admin", name: "Ada" });
    const bob = await seedPerson(org, { role: "member", name: "Bob" });
    const open = await seedSpace(org, { name: "Open", visibility: "org", members: [[ada.id, "manage"]] });
    const secret = await seedSpace(org, { name: "Secret", visibility: "private", members: [[ada.id, "manage"]] });
    const hidden = await page(ada, secret.id, "Hidden");
    const b = await page(ada, open.id, "B");
    const a = await page(ada, open.id, "A", `Goes to [[B]].`);

    expect((await ask(`from=${a}&to=${b}`)).status).toBe(401);
    who.user = { ...ada, id: ada.id };
    expect((await ask(`from=${a}`)).status).toBe(400);
    const ok = await ask(`from=${a}&to=${b}`);
    expect(ok.headers.get("Cache-Control")).toBe("private, no-store");
    expect(await ok.json()).toMatchObject({ found: true, hops: [{ from: a, to: b }] });

    who.user = { ...bob, id: bob.id };
    const missing = await ask(`from=${a}&to=nope`);
    const unreadable = await ask(`from=${a}&to=${hidden}`);
    expect(unreadable.status).toBe(404);
    expect(await unreadable.json()).toEqual(await missing.json());
  });
});
