import type { EmailPreferences } from "@codefox/shared/notifications/email.ts";
import { beforeEach, describe, expect, it, vi } from "vitest";

/** The notification settings route at its HTTP boundary: who may ask, what a change may say, and what it stores. */
const mocks = vi.hoisted(() => ({
  requireApiUser: vi.fn(),
  isSameOrigin: vi.fn(),
  preferencesOf: vi.fn(),
  apply: vi.fn(),
  backend: { value: "smtp" },
}));

vi.mock("@/lib/auth/require-api-user", () => ({ requireApiUser: mocks.requireApiUser }));
vi.mock("@/lib/auth/request-guard", () => ({ isSameOrigin: mocks.isSameOrigin }));
vi.mock("@/lib/config/env", () => ({ env: () => ({ EMAIL_BACKEND: mocks.backend.value }) }));
vi.mock("@/lib/db/client", () => ({ db: { transaction: (fn: (tx: unknown) => unknown) => fn("tx") } }));
vi.mock("@/lib/notifications/service", () => ({ preferences: { preferencesOf: mocks.preferencesOf, apply: mocks.apply } }));

const { GET, PATCH } = await import("./route");
const { TOPICS } = await import("@/lib/notifications/topics");

const unauthorized = () => Response.json({ code: "unauthorized" }, { status: 401 });
const person = { id: "usr_1", role: "member" };
const wire: EmailPreferences = {
  mail: true,
  settingsHref: null,
  topics: TOPICS.map((t) => ({ id: t.id, label: t.label, hint: t.hint, offers: t.offers, email: "off", own: false, inbox: true })),
};
const patch = (body: unknown) =>
  PATCH(new Request("http://pampas.test/api/notifications/preferences", { method: "PATCH", body: typeof body === "string" ? body : JSON.stringify(body) }));

beforeEach(() => {
  mocks.requireApiUser.mockReset().mockResolvedValue(person);
  mocks.isSameOrigin.mockReset().mockReturnValue(true);
  mocks.preferencesOf.mockReset().mockResolvedValue(wire);
  mocks.apply.mockReset().mockResolvedValue(undefined);
  mocks.backend.value = "smtp";
});

describe("GET /api/notifications/preferences", () => {
  it("passes the 401 through when nobody is signed in", async () => {
    mocks.requireApiUser.mockResolvedValue(unauthorized());
    expect((await GET()).status).toBe(401);
    expect(mocks.preferencesOf).not.toHaveBeenCalled();
  });

  it("answers the caller's own choices over every topic, with no settings page", async () => {
    const res = await GET();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual(wire);
    expect(mocks.preferencesOf).toHaveBeenCalledWith(expect.anything(), "usr_1", TOPICS, { mail: true });
  });

  it("says mail is off when this Pampas sends none", async () => {
    mocks.backend.value = "none";
    await GET();
    expect(mocks.preferencesOf).toHaveBeenCalledWith(expect.anything(), "usr_1", TOPICS, { mail: false });
  });
});

describe("PATCH /api/notifications/preferences", () => {
  it("refuses another origin before reading the session", async () => {
    mocks.isSameOrigin.mockReturnValue(false);
    expect((await patch({ choices: { responses: "now" } })).status).toBe(403);
    expect(mocks.requireApiUser).not.toHaveBeenCalled();
    expect(mocks.apply).not.toHaveBeenCalled();
  });

  it("passes the 401 through when nobody is signed in", async () => {
    mocks.requireApiUser.mockResolvedValue(unauthorized());
    expect((await patch({ choices: { responses: "now" } })).status).toBe(401);
  });

  it.each([
    ["no body", "not json"],
    ["an empty change", {}],
    ["an unknown topic", { choices: { invoices: "now" } }],
    ["a digest Pampas does not send", { choices: { responses: "digest" } }],
    ["a digest schedule", { digest: "daily" }],
    ["an inbox switch that is not a boolean", { inbox: { spam: "off" } }],
  ])("400s %s and stores nothing", async (_name, body) => {
    const res = await patch(body);
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("bad_body");
    expect(mocks.apply).not.toHaveBeenCalled();
  });

  it("stores a change for the caller and answers with what they now have", async () => {
    const next = { ...wire, topics: wire.topics.map((t) => (t.id === "responses" ? { ...t, email: "now" as const, own: true } : t)) };
    mocks.preferencesOf.mockResolvedValueOnce(wire).mockResolvedValueOnce(next);
    const res = await patch({ choices: { responses: "now" }, inbox: { spam: false } });
    expect(res.status).toBe(200);
    expect(mocks.apply).toHaveBeenCalledWith("tx", "usr_1", TOPICS, { email: { responses: "now" }, inbox: { spam: false } });
    expect(await res.json()).toEqual(next);
  });
});
