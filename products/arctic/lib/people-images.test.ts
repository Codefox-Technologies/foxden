import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { answers } from "@codefox/shared/suite/door.ts";
import { peopleRead } from "@codefox/shared/suite/to-admin-messages.ts";
import { standInDoor } from "@codefox/shared/testing/suite-door.ts";
import { createTestDatabase } from "../tests/pg";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth", () => ({ getSessionCtx: async () => ({ orgId: "org_a", userId: "u_ada", email: "ada@example.com" }) }));

const SECRET = "a-feed-secret-of-at-least-32-characters";
const ADMIN = "https://admin.example.test";
const PHOTO = `${ADMIN}/api/profile/photo/k1`;
let testDb: Awaited<ReturnType<typeof createTestDatabase>>;
let get: (email: string) => Promise<Response>;

beforeAll(async () => {
  process.env.CODEFOX_AUTH_ORIGIN = ADMIN;
  process.env.CODEFOX_AUTH_FEED_SECRET = SECRET;
  delete process.env.ARCTIC_GRAVATAR;
  vi.stubGlobal("fetch", standInDoor("management", SECRET, [answers(peopleRead, () => ({ v: 1, people: ["ada", "ben", "zoe"].map((n) => ({ email: `${n}@example.com`, name: n, photoUrl: n === "ben" ? null : PHOTO })) }) as never)]));
  testDb = await createTestDatabase();
  const db = await import("./db");
  await db.applySchema();
  const sql = db.getDb()!;
  await sql`insert into organizations (id, name, domain) values ('org_a', 'A', 'a.example'), ('org_b', 'B', 'b.example') on conflict do nothing`;
  await sql`insert into users (id, org_id, email, name, image) values
    ('u_ada', 'org_a', 'Ada@example.com', 'Ada', ${`${ADMIN}/old-photo`}),
    ('u_ben', 'org_a', 'ben@example.com', 'Ben', 'https://lh3.googleusercontent.com/ben'),
    ('u_zoe', 'org_b', 'zoe@example.com', 'Zoe', null)`;
  const { GET } = await import("../app/api/people/image/route");
  get = (email) => GET(new Request(`http://localhost/api/people/image?email=${encodeURIComponent(email)}`));
});

afterAll(async () => {
  vi.unstubAllGlobals();
  await testDb.drop();
});

describe("a person's photo", () => {
  it("is the one on their profile in Admin", async () => {
    const res = await get("ada@example.com");
    expect([res.status, res.headers.get("location")]).toEqual([302, PHOTO]);
  });

  it("is the one they signed in with when their profile has none", async () => {
    expect((await get("ben@example.com")).headers.get("location")).toBe("https://lh3.googleusercontent.com/ben");
  });

  it("is nothing, and no error, for someone with none and for someone of another organisation", async () => {
    expect((await get("guest@example.net")).status).toBe(204);
    expect((await get("zoe@example.com")).status).toBe(204);
  });
});
