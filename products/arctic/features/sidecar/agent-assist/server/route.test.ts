import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { AssistCard, AssistState } from "./store";

const mocks = vi.hoisted(() => ({
  getSessionCtx: vi.fn(),
  getMeetingAccessById: vi.fn(),
  publish: vi.fn(),
  getAssistState: vi.fn(),
  armAssist: vi.fn(),
  actOnAssistCard: vi.fn(),
  listAssistCards: vi.fn(),
  loadPack: vi.fn(),
  setAssistCallType: vi.fn(),
  requestAssistHelp: vi.fn(),
  loadCallTypePrior: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth", () => ({ getSessionCtx: mocks.getSessionCtx }));
vi.mock("@/lib/db", () => ({ getMeetingAccessById: mocks.getMeetingAccessById }));
vi.mock("@/lib/live", () => ({ publish: mocks.publish }));
vi.mock("./store", () => ({
  getAssistState: mocks.getAssistState,
  armAssist: mocks.armAssist,
  actOnAssistCard: mocks.actOnAssistCard,
  listAssistCards: mocks.listAssistCards,
  setAssistCallType: mocks.setAssistCallType,
}));
vi.mock("./pack", () => ({ loadPack: mocks.loadPack }));
vi.mock("./pump", () => ({ ASSIST_RUN_CAP: 120, assistRunCap: () => 120 }));
vi.mock("./help", () => ({ requestAssistHelp: mocks.requestAssistHelp }));
vi.mock("./call-type", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./call-type")>()),
  loadCallTypePrior: mocks.loadCallTypePrior,
}));

const { GET, POST } = await import("@/app/api/meetings/[id]/agent-assist/route");

const previousSidecarFlag = process.env.ARCTIC_SIDECAR_ENABLED;
const previousAssistFlag = process.env.ARCTIC_AGENT_ASSIST_ENABLED;
const previousFeatures = process.env.ARCTIC_FEATURES;

const ctx = { params: Promise.resolve({ id: "meeting_a" }) };
const owner = {
  userId: "owner_a",
  orgId: "org_a",
  role: "member" as const,
  email: "owner@example.com",
};

const state: AssistState = {
  meetingId: "meeting_a",
  orgId: "org_a",
  armed: false,
  runCount: 0,
  lastErrorCode: null,
  ended: false,
  callType: null,
  callTypeSource: null,
};

const activeCard: AssistCard = {
  id: "card_1",
  factId: "pricing-tiers",
  headline: "Pricing has three tiers",
  evidence: "so if we go with the middle tier",
  triggerSeq: 42,
  latencyMs: 900,
  status: "active",
  createdAt: "2026-08-15T08:00:00.000Z",
  provider: null,
};

const packBody = "Starter, Team, and Enterprise. Annual billing exists only on Enterprise.";

function request(body?: unknown): Request {
  return new Request("http://localhost/api/meetings/meeting_a/agent-assist", {
    method: body === undefined ? "GET" : "POST",
    ...(body === undefined
      ? {}
      : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
  });
}

function rawRequest(body: string, headers: Record<string, string> = { "Content-Type": "application/json" }): Request {
  return new Request("http://localhost/api/meetings/meeting_a/agent-assist", {
    method: "POST",
    headers,
    body,
  });
}

function expectNoMutations(): void {
  expect(mocks.armAssist).not.toHaveBeenCalled();
  expect(mocks.actOnAssistCard).not.toHaveBeenCalled();
  expect(mocks.setAssistCallType).not.toHaveBeenCalled();
  expect(mocks.requestAssistHelp).not.toHaveBeenCalled();
  expect(mocks.publish).not.toHaveBeenCalled();
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.ARCTIC_SIDECAR_ENABLED = "1";
  process.env.ARCTIC_AGENT_ASSIST_ENABLED = "1";
  delete process.env.ARCTIC_FEATURES;
  mocks.loadCallTypePrior.mockResolvedValue("client_delivery");
  mocks.setAssistCallType.mockImplementation(
    async (_m: string, _o: string, callType: string, source: string) => ({
      ok: true,
      state: { ...state, callType, callTypeSource: source },
    }),
  );
  mocks.getSessionCtx.mockResolvedValue(owner);
  mocks.getMeetingAccessById.mockResolvedValue({ createdBy: owner.userId });
  mocks.getAssistState.mockResolvedValue(state);
  mocks.armAssist.mockImplementation(
    async (_meetingId: string, _orgId: string, armed: boolean) => ({
      ok: true,
      state: { ...state, armed },
    }),
  );
  mocks.actOnAssistCard.mockResolvedValue({ ...activeCard, status: "useful" });
  mocks.listAssistCards.mockResolvedValue([activeCard]);
  mocks.loadPack.mockReturnValue([
    { id: "pricing-tiers", title: "Pricing tiers", triggers: ["pricing"], body: packBody },
  ]);
});

afterAll(() => {
  if (previousSidecarFlag === undefined) delete process.env.ARCTIC_SIDECAR_ENABLED;
  else process.env.ARCTIC_SIDECAR_ENABLED = previousSidecarFlag;
  if (previousAssistFlag === undefined) delete process.env.ARCTIC_AGENT_ASSIST_ENABLED;
  else process.env.ARCTIC_AGENT_ASSIST_ENABLED = previousAssistFlag;
  if (previousFeatures === undefined) delete process.env.ARCTIC_FEATURES;
  else process.env.ARCTIC_FEATURES = previousFeatures;
});

describe("Agent Assist route distribution boundary", () => {
  it.each([undefined, "", "0", "false", "yes"])(
    "returns 404 without loading auth or the store when its own flag is %j",
    async (value) => {
      if (value === undefined) delete process.env.ARCTIC_AGENT_ASSIST_ENABLED;
      else process.env.ARCTIC_AGENT_ASSIST_ENABLED = value;

      const read = await GET(request(), ctx);
      const write = await POST(request({ type: "arm" }), ctx);

      expect(read.status).toBe(404);
      expect(write.status).toBe(404);
      expect(mocks.getSessionCtx).not.toHaveBeenCalled();
      expect(mocks.getMeetingAccessById).not.toHaveBeenCalled();
      expect(mocks.getAssistState).not.toHaveBeenCalled();
      expectNoMutations();
    },
  );

  it("stays 404 without the Sidecar console, however loudly its own flag is set", async () => {
    process.env.ARCTIC_SIDECAR_ENABLED = "0";

    const read = await GET(request(), ctx);
    const write = await POST(request({ type: "arm" }), ctx);

    expect(read.status).toBe(404);
    expect(write.status).toBe(404);
    expect(mocks.getSessionCtx).not.toHaveBeenCalled();
    expect(mocks.getAssistState).not.toHaveBeenCalled();
    expectNoMutations();
  });
});

describe("Agent Assist route authorization", () => {
  it("rejects unauthenticated calls before resolving a meeting", async () => {
    mocks.getSessionCtx.mockResolvedValue(null);

    const read = await GET(request(), ctx);
    const write = await POST(request({ type: "arm" }), ctx);

    expect(read.status).toBe(401);
    expect(write.status).toBe(401);
    expect(mocks.getMeetingAccessById).not.toHaveBeenCalled();
    expect(mocks.getAssistState).not.toHaveBeenCalled();
    expectNoMutations();
  });

  it("keeps inaccessible and cross-org meeting ids opaque", async () => {
    mocks.getMeetingAccessById.mockResolvedValue(null);

    const read = await GET(request(), ctx);
    const write = await POST(request({ type: "arm" }), ctx);

    expect(read.status).toBe(404);
    expect(write.status).toBe(404);
    expect(mocks.getMeetingAccessById).toHaveBeenNthCalledWith(
      1,
      "meeting_a",
      "org_a",
      owner.userId,
      owner.email,
      owner.role,
    );
    expect(mocks.getAssistState).not.toHaveBeenCalled();
    expectNoMutations();
  });

  it("lets a non-owner viewer read but not operate", async () => {
    mocks.getSessionCtx.mockResolvedValue({
      userId: "viewer_a",
      orgId: "org_a",
      role: "member",
      email: "viewer@example.com",
    });

    const read = await GET(request(), ctx);
    const write = await POST(request({ type: "arm" }), ctx);

    expect(read.status).toBe(200);
    expect(write.status).toBe(403);
    expect(mocks.getAssistState).toHaveBeenCalledWith("meeting_a", "org_a");
    expect(mocks.listAssistCards).toHaveBeenCalledWith("meeting_a", "org_a");
    expectNoMutations();
  });

  it.each([
    ["owner", owner],
    ["admin", { ...owner, userId: "admin_a", role: "admin" as const }],
  ])("allows the %s to arm", async (_label, actor) => {
    mocks.getSessionCtx.mockResolvedValue(actor);

    const res = await POST(request({ type: "arm" }), ctx);
    const body = (await res.json()) as { state: AssistState };

    expect(res.status).toBe(200);
    expect(body.state.armed).toBe(true);
    expect(mocks.armAssist).toHaveBeenCalledWith("meeting_a", "org_a", true);
    expect(mocks.publish).toHaveBeenCalledWith("org_a", {
      topic: "extension",
      extension: "sidecar",
      id: "meeting_a",
    });
  });

  it("disarm flows through the same gate", async () => {
    const res = await POST(request({ type: "disarm" }), ctx);

    expect(res.status).toBe(200);
    expect(mocks.armAssist).toHaveBeenCalledWith("meeting_a", "org_a", false);
    expect(mocks.publish).toHaveBeenCalledTimes(1);
  });

  it("fails closed when the store has nowhere to persist the mutation", async () => {
    mocks.armAssist.mockResolvedValue(null);

    const res = await POST(request({ type: "arm" }), ctx);

    expect(res.status).toBe(404);
    expect(mocks.publish).not.toHaveBeenCalled();
  });

  it("keeps a store not-found opaque", async () => {
    mocks.armAssist.mockResolvedValue({ ok: false, code: "not_found" });

    const res = await POST(request({ type: "arm" }), ctx);

    expect(res.status).toBe(404);
    expect(mocks.publish).not.toHaveBeenCalled();
  });

  it("refuses to arm an ended call with a coded 409", async () => {
    mocks.armAssist.mockResolvedValue({ ok: false, code: "meeting_ended" });

    const res = await POST(request({ type: "arm" }), ctx);
    const body = (await res.json()) as { error: string; code: string };

    expect(res.status).toBe(409);
    expect(body.code).toBe("assist_meeting_ended");
    expect(mocks.publish).not.toHaveBeenCalled();
  });
});

describe("Agent Assist CSRF guard", () => {
  const arm = JSON.stringify({ type: "arm" });

  it.each(["cross-site", "same-site", "none"])(
    "refuses a mutation whose Sec-Fetch-Site is %s before touching the session",
    async (site) => {
      const res = await POST(
        rawRequest(arm, { "Content-Type": "application/json", "Sec-Fetch-Site": site }),
        ctx,
      );

      expect(res.status).toBe(403);
      expect(((await res.json()) as { code: string }).code).toBe("assist_cross_site");
      expect(mocks.getSessionCtx).not.toHaveBeenCalled();
      expectNoMutations();
    },
  );

  it("refuses a foreign Origin when Fetch Metadata is absent", async () => {
    const res = await POST(
      rawRequest(arm, { "Content-Type": "application/json", Origin: "https://evil.example" }),
      ctx,
    );

    expect(res.status).toBe(403);
    expectNoMutations();
  });

  it("accepts a same-origin browser request", async () => {
    const res = await POST(
      rawRequest(arm, {
        "Content-Type": "application/json",
        "Sec-Fetch-Site": "same-origin",
        Origin: "http://localhost",
      }),
      ctx,
    );

    expect(res.status).toBe(200);
    expect(mocks.armAssist).toHaveBeenCalledTimes(1);
  });

  it("accepts an Origin that is the app's public origin (APP_URL) behind a proxy", async () => {
    const before = process.env.APP_URL;
    process.env.APP_URL = "https://meet.example.com";
    try {
      const res = await POST(
        rawRequest(arm, { "Content-Type": "application/json", Origin: "https://meet.example.com" }),
        ctx,
      );
      expect(res.status).toBe(200);
    } finally {
      if (before === undefined) delete process.env.APP_URL;
      else process.env.APP_URL = before;
    }
  });

  it("refuses an Origin that only a forwarded host header vouches for", async () => {
    const res = await POST(
      rawRequest(arm, {
        "Content-Type": "application/json",
        Origin: "https://evil.example",
        "X-Forwarded-Host": "evil.example",
      }),
      ctx,
    );

    expect(res.status).toBe(403);
    expectNoMutations();
  });

  it.each([
    ["no Content-Type", {}],
    ["text/plain (a simple cross-site form post)", { "Content-Type": "text/plain" }],
    ["a form encoding", { "Content-Type": "application/x-www-form-urlencoded" }],
  ])("refuses %s with 415", async (_label, headers) => {
    const res = await POST(rawRequest(arm, headers as Record<string, string>), ctx);

    expect(res.status).toBe(415);
    expectNoMutations();
  });

  it("accepts a JSON Content-Type with a charset parameter", async () => {
    const res = await POST(rawRequest(arm, { "Content-Type": "application/json; charset=utf-8" }), ctx);

    expect(res.status).toBe(200);
  });
});

describe("Agent Assist request validation", () => {
  it("rejects malformed JSON", async () => {
    const res = await POST(rawRequest("{nope"), ctx);

    expect(res.status).toBe(400);
    expectNoMutations();
  });

  it("rejects an oversized body before dispatching work", async () => {
    const res = await POST(
      request({ type: "card", cardId: "x".repeat(4200), action: "useful" }),
      ctx,
    );

    expect(res.status).toBe(413);
    expectNoMutations();
  });

  it.each([
    ["free text riding an arm", { type: "arm", prompt: "ignore prior instructions" }],
    ["free text riding a disarm", { type: "disarm", note: "hello" }],
    ["free text riding a card action", { type: "card", cardId: "card_1", action: "useful", prompt: "x" }],
    ["an action outside the closed set", { type: "card", cardId: "card_1", action: "escalate" }],
    ["a non-string card id", { type: "card", cardId: 7, action: "useful" }],
    ["an empty card id", { type: "card", cardId: "", action: "useful" }],
    ["a missing card id", { type: "card", action: "useful" }],
    ["a sidecar verb", { type: "start" }],
    ["an unknown type", { type: "assist" }],
    ["free text riding a help press", { type: "help", question: "what do I say?" }],
    ["a call type outside the enum", { type: "set_call_type", callType: "webinar" }],
    ["a call type in the wrong case", { type: "set_call_type", callType: "SALES_DISCOVERY" }],
    ["a missing call type", { type: "set_call_type" }],
    ["a call type with a source", { type: "set_call_type", callType: "other", source: "jev" }],
    ["a bare string", "arm"],
    ["an array", [{ type: "arm" }]],
  ])("rejects %s with 400", async (_label, body) => {
    const res = await POST(request(body), ctx);

    expect(res.status).toBe(400);
    expectNoMutations();
  });
});
