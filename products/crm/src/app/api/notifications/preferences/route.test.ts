import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The bell's notification settings at their HTTP boundary: who may ask, what a change may say, and what reaches the
 * table. The suite's real preference store runs over a fake connection that holds the rows.
 */
const mocks = vi.hoisted(() => ({
  getAllowedUser: vi.fn(),
  rows: [] as Array<{ userId: string; topic: string; inbox: boolean; email: "now" | "off" }>,
  written: [] as Array<Record<string, unknown>>,
  mail: true,
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/session", () => ({ getAllowedUser: mocks.getAllowedUser }));
vi.mock("@/db/client", () => {
  const conn = {
    select: () => ({ from: () => ({ where: async () => mocks.rows }) }),
    insert: () => ({ values: (rows: Array<Record<string, unknown>>) => ({ onConflictDoUpdate: async () => void mocks.written.push(...rows) }) }),
    transaction: async (run: (tx: unknown) => unknown) => run(conn),
  };
  return { db: conn };
});
vi.mock("@/modules/settings/registry", () => ({ getSettings: async () => ({ leadNoun: ["Enquiry", "Enquiries"] }) }));
vi.mock("@/config/env", () => ({ features: { email: () => mocks.mail, module: () => true } }));

const { GET, PATCH } = await import("./route");

const patch = (body: unknown) => PATCH(new Request("http://crm.test/api/notifications/preferences", { method: "PATCH", body: JSON.stringify(body) }));

beforeEach(() => {
  mocks.getAllowedUser.mockReset();
  mocks.written = [];
  mocks.getAllowedUser.mockResolvedValue({ id: "u1", role: "member" });
  mocks.rows = [];
  mocks.mail = true;
});

describe("GET /api/notifications/preferences", () => {
  it("401s with no session", async () => {
    mocks.getAllowedUser.mockResolvedValue(null);
    expect((await GET()).status).toBe(401);
  });

  it("answers every topic at its default: in the bell, not emailed, in the instance's own word for a lead", async () => {
    const body = await (await GET()).json();
    expect(body.mail).toBe(true);
    expect(body.topics.map((t: { id: string }) => t.id)).toEqual(["leads", "deals", "tasks", "partners", "acquisition", "attention"]);
    expect(body.topics[0]).toMatchObject({ id: "leads", label: "Enquiries and contacts", email: "off", own: false, inbox: true });
    // A failure an admin has to act on has no in-app switch.
    expect(body.topics.find((t: { id: string }) => t.id === "attention")).not.toHaveProperty("inbox");
  });

  it("says mail is off where the instance has no provider", async () => {
    mocks.mail = false;
    expect((await (await GET()).json()).mail).toBe(false);
  });
});

describe("PATCH /api/notifications/preferences", () => {
  it("401s with no session and writes nothing", async () => {
    mocks.getAllowedUser.mockResolvedValue(null);
    expect((await patch({ inbox: { tasks: false } })).status).toBe(401);
    expect(mocks.written).toEqual([]);
  });

  it("stores a switch and an email choice for the session's own person", async () => {
    const res = await patch({ inbox: { tasks: false }, choices: { deals: "now" } });
    expect(res.status).toBe(200);
    expect(mocks.written.map(({ userId, topic, inbox, emailWhen }) => ({ userId, topic, inbox, emailWhen }))).toEqual(
      expect.arrayContaining([
        { userId: "u1", topic: "tasks", inbox: false, emailWhen: "off" },
        { userId: "u1", topic: "deals", inbox: true, emailWhen: "now" },
      ]),
    );
    expect(mocks.written).toHaveLength(2);
  });

  it.each([
    ["an unknown topic", { inbox: { nope: false } }],
    ["a digest, which Fennec does not send", { choices: { tasks: "digest" } }],
    ["an in-app switch on a topic that has none", { inbox: { attention: false } }],
    ["a non-boolean switch", { inbox: { tasks: "no" } }],
    ["nothing at all", {}],
  ])("400s %s and writes nothing", async (_, body) => {
    expect((await patch(body)).status).toBe(400);
    expect(mocks.written).toEqual([]);
  });

  it("400s a body that is not JSON", async () => {
    const res = await PATCH(new Request("http://crm.test/api/notifications/preferences", { method: "PATCH", body: "{" }));
    expect(res.status).toBe(400);
  });
});
