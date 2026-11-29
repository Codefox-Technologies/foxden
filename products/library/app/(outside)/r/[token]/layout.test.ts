import { beforeEach, describe, expect, it, vi } from "vitest";

const visit = vi.fn();
const look = vi.fn();
vi.mock("./load", () => ({ loadVisit: (t: string) => visit(t) }));
vi.mock("@/lib/rooms/look", () => ({ lookOf: () => look() }));
vi.mock("@/lib/db/client", () => ({ getDb: () => ({}) }));
vi.mock("@/lib/outsiders/session", () => ({ roomPath: (t: string) => `/r/${t}` }));

const { generateMetadata } = await import("./layout");
const meta = () => generateMetadata({ params: Promise.resolve({ token: "tok" }) });

describe("a room's tab icon", () => {
  beforeEach(() => {
    visit.mockResolvedValue({ step: "join", room: {} });
  });

  it("is the room's own logo, by its fingerprint", async () => {
    look.mockResolvedValue({ logo: { type: "image/png", sha256: "abcdef0123456789" }, logoUrl: null });
    expect(await meta()).toEqual({ icons: { icon: [{ url: "/r/tok/logo?v=abcdef012345", type: "image/png" }] } });
  });

  it("is the company's logo from Admin when the room has none of its own", async () => {
    look.mockResolvedValue({ logo: null, logoUrl: "https://admin.example.com/brand/logo.png" });
    expect(await meta()).toEqual({ icons: { icon: [{ url: "https://admin.example.com/brand/logo.png" }] } });
  });

  it("stays plain with no logo, and for a link that opens nothing", async () => {
    look.mockResolvedValue({ logo: null, logoUrl: null });
    expect(await meta()).toEqual({});
    visit.mockResolvedValue({ step: "gone" });
    expect(await meta()).toEqual({});
  });
});
