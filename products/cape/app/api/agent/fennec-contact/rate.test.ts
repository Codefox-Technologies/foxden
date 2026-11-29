import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/agent/api", () => ({ consoleUser: async () => ({ id: "usr_ratexxxxxxxxxxxx", role: "member" }) }));
vi.mock("@/lib/fennec/settings", () => ({ fennecPeer: () => null }));
vi.mock("@/lib/db/client", () => ({ db: {} }));
vi.mock("@/lib/fennec/lookup", () => ({ matchesFor: async () => null, soleContact: () => null }));
const { GET } = await import("./route");

/** Full review (security M4): any console session could look up any number in Fennec, with no limit. Now 30 a minute a user. */
describe("security M4: GET /api/agent/fennec-contact is rate-limited per user", () => {
  it("the 31st lookup in a minute is 429", async () => {
    const ask = (n: number) => GET(new Request(`https://calls.test.invalid/api/agent/fennec-contact?to=%2B278200000${String(n).padStart(2, "0")}`));
    for (let i = 0; i < 30; i++) expect((await ask(i)).status).toBe(200);
    const limited = await ask(30);
    expect(limited.status).toBe(429);
    expect(await limited.json()).toEqual({ code: "rate_limited" });
  });
});
