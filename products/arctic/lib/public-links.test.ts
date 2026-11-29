import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const mocks = vi.hoisted(() => ({
  getDb: vi.fn(() => null),
  getBookingType: vi.fn(),
  updateBookingType: vi.fn(),
  createBookingType: vi.fn(),
}));
// "@/lib/db" and "./db" are one module; the handlers import it by the relative name.
vi.mock("@/lib/db", () => ({ dbConfigured: () => true, getCalendarConnection: vi.fn(), getDb: mocks.getDb }));
vi.mock("./db", () => ({ dbConfigured: () => true, getCalendarConnection: vi.fn(), getDb: mocks.getDb }));
vi.mock("./booking", async (orig) => ({
  ...((await orig()) as object),
  getBookingType: mocks.getBookingType,
  updateBookingType: mocks.updateBookingType,
  createBookingType: mocks.createBookingType,
  listBookingTypes: async () => [],
}));
vi.mock("./calendar-booking", () => ({ BOOKING_NOT_OFFERED: "x", bookingBlocker: () => null, bookingLinksOffered: () => true }));
vi.mock("./calendar-provider", () => ({ configuredProviders: () => ({}) }));
vi.mock("./crm-notify", () => ({ crmDestination: () => null }));

const { createMeetingLink, resolveMeetingLink } = await import("./meeting-links");
const { createBookingTypeRoute, updateBookingTypeRoute } = await import("./booking-handlers");
const { PUBLIC_LINKS_OFF_REFUSAL, publicLinksOff } = await import("./playground");

const ctx = { userId: "u1", orgId: "o1", email: "ada@acme.test", role: "member" } as never;
const req = (body: unknown) => new Request("http://app.test/x", { method: "POST", body: JSON.stringify(body) });

beforeEach(() => {
  delete process.env.ARCTIC_PUBLIC_LINKS;
  delete process.env.PLAYGROUND_MODE;
  vi.clearAllMocks();
});
afterEach(() => {
  delete process.env.ARCTIC_PUBLIC_LINKS;
});

describe("ARCTIC_PUBLIC_LINKS", () => {
  it("is off only for `off`, trimmed, any case", () => {
    expect(publicLinksOff({})).toBe(false);
    expect(publicLinksOff({ ARCTIC_PUBLIC_LINKS: "" })).toBe(false);
    expect(publicLinksOff({ ARCTIC_PUBLIC_LINKS: "on" })).toBe(false);
    expect(publicLinksOff({ ARCTIC_PUBLIC_LINKS: " OFF " })).toBe(true);
  });

  it("refuses a new meeting link and leaves existing resolution alone", async () => {
    process.env.ARCTIC_PUBLIC_LINKS = "off";
    await expect(createMeetingLink("m1", "u1", null)).rejects.toThrow(PUBLIC_LINKS_OFF_REFUSAL);
    expect(mocks.getDb).not.toHaveBeenCalled();
    // Resolving only reads, so a seeded link is not refused by the switch (no database here: null, not a throw).
    await expect(resolveMeetingLink("tok")).resolves.toBeNull();
    expect(mocks.getDb).toHaveBeenCalled();
  });

  it("takes a new meeting link as before when unset", async () => {
    await expect(createMeetingLink("m1", "u1", null)).resolves.toBeNull(); // no database in this test, so null, never a refusal
  });

  it("refuses to create a booking page, and takes it when unset", async () => {
    process.env.ARCTIC_PUBLIC_LINKS = "off";
    const res = await createBookingTypeRoute(ctx, req({ title: "Intro" }));
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: string }).error).toBe(PUBLIC_LINKS_OFF_REFUSAL);
    expect(mocks.createBookingType).not.toHaveBeenCalled();

    delete process.env.ARCTIC_PUBLIC_LINKS;
    mocks.createBookingType.mockResolvedValue({ slug: "ada-intro" });
    expect((await createBookingTypeRoute(ctx, req({ title: "Intro" }))).status).toBe(201);
  });

  it("refuses to switch a dormant booking page on, but lets a live one be edited", async () => {
    process.env.ARCTIC_PUBLIC_LINKS = "off";
    const base = { slug: "ada-intro", title: "Intro", durationMin: 30, timeZone: "UTC" };
    mocks.getBookingType.mockResolvedValue({ ...base, id: "b1", active: false });
    const res = await updateBookingTypeRoute(ctx, req({ active: true }), "b1");
    expect(res.status).toBe(403);
    expect(mocks.updateBookingType).not.toHaveBeenCalled();

    mocks.getBookingType.mockResolvedValue({ ...base, id: "b1", active: true });
    mocks.updateBookingType.mockResolvedValue({ ...base, id: "b1", active: true });
    expect((await updateBookingTypeRoute(ctx, req({ title: "Renamed" }), "b1")).status).toBe(200);
  });
});
