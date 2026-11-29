import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * /s/[token] — an expired link says so and nothing else; a missing one 404s.
 * The title of an expired link's meeting must not reach the tab either.
 */

const mocks = vi.hoisted(() => ({
  resolveMeetingLink: vi.fn(),
  getMeetingById: vi.fn(),
  orgBrand: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));
vi.mock("@/lib/meeting-links", () => ({ resolveMeetingLink: mocks.resolveMeetingLink }));
vi.mock("@/lib/db", () => ({ getMeetingById: mocks.getMeetingById }));
vi.mock("@/lib/org-brand", () => ({ orgBrand: mocks.orgBrand }));
vi.mock("@brand/react/LocalTime", () => ({ LocalTime: () => null }));

const { default: Page, generateMetadata } = await import("@/app/s/[token]/page");

const params = { params: Promise.resolve({ token: "tok" }) };
const link = (expiresAt: string | null) => ({
  meetingId: "m_1",
  link: { token: "tok", expiresAt },
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.orgBrand.mockResolvedValue({ name: "Acme", mark: "/m.svg" });
  mocks.getMeetingById.mockResolvedValue({ id: "m_1", orgId: "org_a", title: "Secret board meeting" });
});

describe("shared meeting page, expired link", () => {
  it("renders the expired notice with no meeting data", async () => {
    mocks.resolveMeetingLink.mockResolvedValue(link("2000-01-01T00:00:00.000Z"));
    const json = JSON.stringify(await Page(params));
    expect(json).toContain("This link has expired");
    expect(json).toContain("Ask the person who shared it for a new one.");
    expect(json).not.toContain("Secret board meeting");
    expect(mocks.getMeetingById).not.toHaveBeenCalled();
  });

  it("does not load the meeting for the metadata of an expired link", async () => {
    mocks.resolveMeetingLink.mockResolvedValue(link("2000-01-01T00:00:00.000Z"));
    await generateMetadata(params);
    expect(mocks.getMeetingById).not.toHaveBeenCalled();
    expect(mocks.orgBrand).toHaveBeenCalledWith(undefined);
  });

  it("still 404s a link that does not exist", async () => {
    mocks.resolveMeetingLink.mockResolvedValue(null);
    await expect(Page(params)).rejects.toThrow("NEXT_NOT_FOUND");
  });
});
