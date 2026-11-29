import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ getSessionCtx: vi.fn(), getMeeting: vi.fn(), redispatch: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth", () => ({ getSessionCtx: mocks.getSessionCtx }));
vi.mock("@/lib/db", () => ({ getMeeting: mocks.getMeeting, upsertMeeting: vi.fn() }));
vi.mock("@/lib/bot", () => ({ stopBot: vi.fn() }));
vi.mock("@/lib/meeting-handlers", () => ({ recordingControlRoute: vi.fn() }));
vi.mock("@/lib/meeting-dispatch", () => ({ redispatchMeeting: mocks.redispatch }));
vi.mock("@/lib/live", () => ({ publish: vi.fn() }));

const { POST } = await import("@/app/api/meetings/[id]/bot/route");
const params = { params: Promise.resolve({ id: "m_1" }) };
const send = () => POST(new Request("http://app.test/api/meetings/m_1/bot", { method: "POST", body: "{}" }), params);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getSessionCtx.mockResolvedValue({ userId: "u", orgId: "o", role: "member", email: "u@x.test" });
});

describe("sending a bot to an imported meeting", () => {
  it("is refused: there is no call to join", async () => {
    mocks.getMeeting.mockResolvedValue({ id: "m_1", source: "import", status: "done" });
    const res = await send();
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "This meeting was imported from a recording." });
    expect(mocks.redispatch).not.toHaveBeenCalled();
  });

  it("is untouched for every other meeting", async () => {
    mocks.getMeeting.mockResolvedValue({ id: "m_1", source: "manual", status: "failed" });
    mocks.redispatch.mockResolvedValue({ ok: true, meeting: { id: "m_1" } });
    expect((await send()).status).toBe(200);
  });
});
