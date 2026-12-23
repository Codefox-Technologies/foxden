import { beforeEach, describe, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import type { Database } from "@/lib/db/client";

/** What Fennec's Support card is told, on a stand-in database; the queries themselves are `fennec-support.int.test.ts`. */
vi.mock("@/lib/config", () => ({
  config: () => ({ BASE_URL: "https://agent.example.com" }),
  fennecPeer: () => null,
}));
let allow = true;
vi.mock("@/lib/access/feed", () => ({ decideAccess: async () => ({ allow }) }));
vi.mock("@/lib/domain/staff", () => ({ visibleInbox: () => sql`true` }));

const { supportForFennec } = await import("@/lib/fennec-support");

const ID = "6f1c0d3e-2b4a-4c8e-9a1f-0e2d3c4b5a69";
const row = {
  id: ID, email: "jane@acme.test", email_verified: false, subject: "  Do you ship\n to Durban?  ", status: "open", inbox: "General",
  updated_at: new Date("2026-12-18T15:42:10.000Z"), assignee: null, handled_by: "agent", open: 1, total: 1,
};
const READER = "thandi@agency.test";
const thandi = { id: "11111111-1111-4111-8111-111111111111", email: READER, name: "Thandi", role: "member", status: "active" };
let people: unknown[] = [thandi];
const asked: string[] = [];
const db = {
  execute: vi.fn(async (query: unknown) => {
    const said = JSON.stringify(query);
    if (said.includes("from users")) return people;
    asked.push(said);
    return [row];
  }),
} as unknown as Database;

beforeEach(() => {
  asked.length = 0;
  allow = true;
  people = [thandi];
});

describe("Fennec's Support card", () => {
  it("answers what the contract names and nothing else", async () => {
    expect(await supportForFennec(db, READER, ["Jane@Acme.test", "jane@acme.test"])).toEqual({
      conversations: [{
        id: ID, email: "jane@acme.test", emailVerified: false, subject: "Do you ship to Durban?", status: "open", inbox: "General",
        lastActivityAt: "2026-12-18T15:42:10.000Z", assignee: null, agent: true, url: `https://agent.example.com/inbox?conversation=${ID}`,
      }],
      open: 1,
      more: 0,
    });
    // One read, by the addresses lower-cased and said once.
    expect(asked).toHaveLength(1);
    expect(asked[0]!.match(/jane@acme\.test/g)).toHaveLength(1);
    expect(asked[0]).not.toContain("Jane@Acme.test");
    // It reads no message.
    expect(asked[0]).not.toMatch(/messages|preview|body/);
  });

  it("answers nobody's conversations to a reader who is not a person here, or whom Admin does not let in", async () => {
    const nothing = { conversations: [], open: 0, more: 0 };
    people = [];
    expect(await supportForFennec(db, "stranger@agency.test", ["jane@acme.test"])).toEqual(nothing);
    people = [thandi];
    allow = false;
    expect(await supportForFennec(db, READER, ["jane@acme.test"])).toEqual(nothing);
    expect(asked).toEqual([]);
  });
});
