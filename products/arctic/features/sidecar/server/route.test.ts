import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createEmptySidecarSession } from "./core";

const mocks = vi.hoisted(() => ({
  getSessionCtx: vi.fn(),
  getMeetingAccessById: vi.fn(),
  publish: vi.fn(),
  enqueueSidecarArtifact: vi.fn(),
  requestSidecarObservation: vi.fn(),
  getSidecarRecord: vi.fn(),
  getSidecarSession: vi.fn(),
  mutateSidecarSession: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth", () => ({ getSessionCtx: mocks.getSessionCtx }));
vi.mock("@/lib/db", () => ({ getMeetingAccessById: mocks.getMeetingAccessById }));
vi.mock("@/lib/live", () => ({ publish: mocks.publish }));
vi.mock("./queue", () => ({
  enqueueSidecarArtifact: mocks.enqueueSidecarArtifact,
  requestSidecarObservation: mocks.requestSidecarObservation,
}));
vi.mock("./store", () => ({
  getSidecarRecord: mocks.getSidecarRecord,
  getSidecarSession: mocks.getSidecarSession,
  mutateSidecarSession: mocks.mutateSidecarSession,
}));

const { GET, POST } = await import("@/app/api/meetings/[id]/sidecar/route");

const previousSidecarFlag = process.env.ARCTIC_SIDECAR_ENABLED;

const ctx = { params: Promise.resolve({ id: "meeting_a" }) };
const owner = {
  userId: "owner_a",
  orgId: "org_a",
  role: "member" as const,
  email: "owner@example.com",
};
const meeting = { id: "meeting_a", orgId: "org_a", createdBy: owner.userId };

function request(body?: unknown): Request {
  return new Request("http://localhost/api/meetings/meeting_a/sidecar", {
    method: body === undefined ? "GET" : "POST",
    ...(body === undefined
      ? {}
      : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.ARCTIC_SIDECAR_ENABLED = "1";
  const session = createEmptySidecarSession("2026-08-12T08:00:00.000Z");
  mocks.getSessionCtx.mockResolvedValue(owner);
  mocks.getMeetingAccessById.mockResolvedValue({ createdBy: meeting.createdBy });
  mocks.getSidecarSession.mockResolvedValue(session);
  mocks.getSidecarRecord.mockResolvedValue({
    meetingId: meeting.id,
    orgId: "org_a",
    enabled: true,
    runCount: 0,
    session,
  });
  mocks.mutateSidecarSession.mockImplementation(
    async (_meetingId: string, _orgId: string, updater: (current: typeof session) => typeof session) =>
      updater(session),
  );
  mocks.requestSidecarObservation.mockResolvedValue(undefined);
});

afterAll(() => {
  if (previousSidecarFlag === undefined) delete process.env.ARCTIC_SIDECAR_ENABLED;
  else process.env.ARCTIC_SIDECAR_ENABLED = previousSidecarFlag;
});

describe("Sidecar route distribution boundary", () => {
  it.each([undefined, "", "0", "false", "yes"])(
    "returns 404 without loading auth or Sidecar when the flag is %s",
    async (value) => {
      if (value === undefined) delete process.env.ARCTIC_SIDECAR_ENABLED;
      else process.env.ARCTIC_SIDECAR_ENABLED = value;

      const read = await GET(request(), ctx);
      const write = await POST(request({ type: "start" }), ctx);

      expect(read.status).toBe(404);
      expect(write.status).toBe(404);
      expect(mocks.getSessionCtx).not.toHaveBeenCalled();
      expect(mocks.getMeetingAccessById).not.toHaveBeenCalled();
      expect(mocks.getSidecarSession).not.toHaveBeenCalled();
      expect(mocks.mutateSidecarSession).not.toHaveBeenCalled();
    },
  );
});

describe("Sidecar route authorization", () => {
  it("rejects unauthenticated reads before resolving a meeting", async () => {
    mocks.getSessionCtx.mockResolvedValue(null);

    const res = await GET(request(), ctx);

    expect(res.status).toBe(401);
    expect(mocks.getMeetingAccessById).not.toHaveBeenCalled();
    expect(mocks.getSidecarSession).not.toHaveBeenCalled();
  });

  it("keeps inaccessible and cross-org meeting ids opaque", async () => {
    mocks.getMeetingAccessById.mockResolvedValue(null);

    const read = await GET(request(), ctx);
    const write = await POST(request({ type: "start" }), ctx);

    expect(read.status).toBe(404);
    expect(write.status).toBe(404);
    expect(mocks.getMeetingAccessById).toHaveBeenCalledTimes(2);
    expect(mocks.getMeetingAccessById).toHaveBeenNthCalledWith(
      1,
      "meeting_a",
      "org_a",
      owner.userId,
      owner.email,
      owner.role,
    );
    expect(mocks.getMeetingAccessById).toHaveBeenNthCalledWith(
      2,
      "meeting_a",
      "org_a",
      owner.userId,
      owner.email,
      owner.role,
    );
    expect(mocks.getSidecarSession).not.toHaveBeenCalled();
    expect(mocks.mutateSidecarSession).not.toHaveBeenCalled();
    expect(mocks.requestSidecarObservation).not.toHaveBeenCalled();
  });

  it("does not let a manager bypass the meeting privacy predicate", async () => {
    mocks.getSessionCtx.mockResolvedValue({ ...owner, userId: "admin_a", role: "admin" });
    // getMeetingAccessById applies private owner/invitee visibility before the route's
    // separate owner/admin mutation rule. An admin who cannot view stays hidden.
    mocks.getMeetingAccessById.mockResolvedValue(null);

    const res = await POST(request({ type: "start" }), ctx);

    expect(res.status).toBe(404);
    expect(mocks.getMeetingAccessById).toHaveBeenCalledWith(
      "meeting_a",
      "org_a",
      "admin_a",
      owner.email,
      // The viewer's role rides along now: getMeetingAccessById needs it to
      // decide the `admins` rung. It changes nothing here — the point of this
      // test is that an admin who cannot VIEW the meeting still gets a 404,
      // whatever the route's separate owner/admin mutation rule would say.
      "admin",
    );
    expect(mocks.mutateSidecarSession).not.toHaveBeenCalled();
    expect(mocks.requestSidecarObservation).not.toHaveBeenCalled();
  });

  it("lets an authorized participant read but not operate the shared console", async () => {
    mocks.getSessionCtx.mockResolvedValue({
      userId: "participant_a",
      orgId: "org_a",
      role: "member",
      email: "participant@example.com",
    });

    const read = await GET(request(), ctx);
    const write = await POST(request({ type: "start" }), ctx);

    expect(read.status).toBe(200);
    expect(write.status).toBe(403);
    expect(mocks.getSidecarSession).toHaveBeenCalledWith("meeting_a", "org_a");
    expect(mocks.mutateSidecarSession).not.toHaveBeenCalled();
  });

  it.each([
    ["owner", owner],
    ["admin", { ...owner, userId: "admin_a", role: "admin" as const }],
  ])("allows the %s to start Sidecar", async (_label, actor) => {
    mocks.getSessionCtx.mockResolvedValue(actor);

    const res = await POST(request({ type: "start" }), ctx);

    expect(res.status).toBe(200);
    expect(mocks.mutateSidecarSession).toHaveBeenCalledWith(
      "meeting_a",
      "org_a",
      expect.any(Function),
      { enabled: true, lastErrorCode: null },
    );
    expect(mocks.requestSidecarObservation).toHaveBeenCalledWith("meeting_a", "org_a", {
      force: true,
      immediate: true,
    });
    expect(mocks.publish).toHaveBeenCalledWith("org_a", {
      topic: "extension",
      extension: "sidecar",
      id: "meeting_a",
    });
  });
});

describe("Sidecar route request validation", () => {
  it("rejects actions outside the server-owned closed set", async () => {
    const res = await POST(request({ type: "action", action: "deploy" }), ctx);

    expect(res.status).toBe(400);
    expect(mocks.enqueueSidecarArtifact).not.toHaveBeenCalled();
  });

  it("rejects an oversized body before dispatching work", async () => {
    const res = await POST(request({ type: "command", command: "x".repeat(17_000) }), ctx);

    expect(res.status).toBe(413);
    expect(mocks.enqueueSidecarArtifact).not.toHaveBeenCalled();
  });

  it("rejects an insight id that is not in this meeting's session", async () => {
    const res = await POST(
      request({ type: "action", action: "draft_response", insightId: "other-insight" }),
      ctx,
    );

    expect(res.status).toBe(404);
    expect(mocks.enqueueSidecarArtifact).not.toHaveBeenCalled();
  });
});
