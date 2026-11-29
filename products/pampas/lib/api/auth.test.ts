import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  creatorRows: [] as Array<{ id: string }>,
  decision: { allow: true, wouldDeny: false, reason: null as string | null },
  decided: [] as string[],
  scope: "readwrite" as "read" | "readwrite",
}));

vi.mock("@/lib/db/client", () => ({
  db: {
    select: () => ({ from: () => ({ where: () => ({ limit: async () => state.creatorRows }) }) }),
  },
}));

vi.mock("@/lib/access/feed", () => ({
  decideAccess: async (userId: string) => {
    state.decided.push(userId);
    return state.decision;
  },
}));

vi.mock("./keys", () => ({
  verifyBearer: async (_db: unknown, token: string) =>
    token === `pfk_${"a".repeat(32)}`
      ? {
          ok: true,
          key: {
            id: "key_1",
            label: "ci",
            digestSha256: "x",
            createdBy: "usr_creator",
            lastUsedAt: null,
            scope: state.scope,
            revokedAt: null,
            createdAt: new Date(0),
          },
        }
      : { ok: false, cause: "unknown" },
}));

import { creatorRefusal, requireApiKey } from "./auth";

const TOKEN = `pfk_${"a".repeat(32)}`;
const req = () => new Request("http://localhost/api/v1/forms", { headers: { authorization: `Bearer ${TOKEN}` } });

beforeEach(() => {
  state.creatorRows = [{ id: "usr_creator" }];
  state.decision = { allow: true, wouldDeny: false, reason: null };
  state.decided = [];
  state.scope = "readwrite";
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

describe("an API key stops when its creator does", () => {
  it("passes a key whose creator is a live user the access feed allows", async () => {
    const key = await requireApiKey(req(), "readwrite");
    expect(key).not.toBeInstanceOf(Response);
    expect((key as { id: string }).id).toBe("key_1");
    expect(state.decided).toEqual(["usr_creator"]);
  });

  it("refuses a key whose creator is suspended or lost Pampas access, with a 401 that says so", async () => {
    state.decision = { allow: false, wouldDeny: true, reason: "revoked" };
    const res = await requireApiKey(req(), "read");
    if (!(res instanceof Response)) throw new Error("expected a refusal Response");
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toBe("Bearer");
    const body = (await res.json()) as { code: string; detail: string };
    expect(body.code).toBe("creator_off");
    expect(body.detail).toContain("no longer has access to Pampas");
    expect(body.detail).not.toContain(TOKEN);
  });

  it("refuses a key whose creator was removed, without asking the feed", async () => {
    state.creatorRows = [];
    const res = await requireApiKey(req(), "read");
    if (!(res instanceof Response)) throw new Error("expected a refusal Response");
    expect(res.status).toBe(401);
    expect(((await res.json()) as { code: string }).code).toBe("creator_removed");
    expect(state.decided).toEqual([]);
  });

  it("names each cause directly", async () => {
    expect(await creatorRefusal("usr_creator")).toBeNull();
    state.decision = { allow: false, wouldDeny: true, reason: "no_grant" };
    expect(await creatorRefusal("usr_creator")).toBe("creator_off");
    state.creatorRows = [];
    expect(await creatorRefusal("usr_gone")).toBe("creator_removed");
  });

  it("checks the creator before scope, so a refused key is a 401, never a 403", async () => {
    state.scope = "read";
    expect(((await requireApiKey(req(), "readwrite")) as Response).status).toBe(403);
    state.decision = { allow: false, wouldDeny: true, reason: "revoked" };
    const res = (await requireApiKey(req(), "readwrite")) as Response;
    expect(res.status).toBe(401);
  });
});
