import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * Log activity on a lead takes a follow-up task, as the composer on a contact or an opportunity does: the next
 * touch, owned by whoever logged it, a number of working days out. Asked of the action, with the log itself and
 * the task store as stand-ins.
 */
vi.mock("@/lib/session", () => ({ requireUser: async () => ({ id: "usr_rep" }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/navigation", () => ({ redirect: () => {} }));
const spies = vi.hoisted(() => ({ logLeadComm: vi.fn(), createTask: vi.fn(async () => "tsk_1") }));
vi.mock("@/modules/leads/log-comm", () => ({ logLeadComm: spies.logLeadComm }));
vi.mock("@/modules/tasks/service", async (orig) => ({ ...(await orig<Record<string, unknown>>()), createTask: spies.createTask }));
vi.mock("@/db/client", () => {
  const select = () => ({ from: () => ({ where: () => ({ limit: async () => [{ contactId: "cnt_1" }] }) }) });
  return { db: { select, transaction: (write: (tx: unknown) => unknown) => write({ select }) } };
});

beforeAll(() => {
  process.env.BUSINESS_TIMEZONE = "UTC";
  process.env.BUSINESS_WEEK = "1,2,3,4,5";
}, 60_000);
afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

const form = (fields: Record<string, string>) => {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
};

describe("Log activity on a lead", () => {
  it("makes the follow-up task on a working day, owned by whoever logged it", async () => {
    // A Friday afternoon: one working day on is Monday, not Saturday.
    vi.useFakeTimers({ now: new Date("2026-11-27T15:00:00Z"), toFake: ["Date"] });
    const { logLeadCommAction } = await import("./actions");
    const done = await logLeadCommAction({}, form({ leadId: "lead_1", channel: "note", body: "Sent the deck", followUpTitle: "Ask about the deck", followUpDays: "1" }));
    expect(done.error).toBeUndefined();
    expect(spies.logLeadComm).toHaveBeenCalledTimes(1);
    expect(spies.createTask).toHaveBeenCalledWith(expect.anything(), {
      title: "Ask about the deck",
      contactId: "cnt_1",
      ownerId: "usr_rep",
      createdBy: "usr_rep",
      dueAt: new Date("2026-11-30T15:00:00Z"),
    });
  }, 60_000);

  it("makes no task when none was asked for", async () => {
    const { logLeadCommAction } = await import("./actions");
    await logLeadCommAction({}, form({ leadId: "lead_1", channel: "note", body: "Sent the deck" }));
    expect(spies.logLeadComm).toHaveBeenCalledTimes(1);
    expect(spies.createTask).not.toHaveBeenCalled();
  });
});
