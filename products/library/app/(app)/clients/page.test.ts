import { beforeEach, describe, expect, it, vi } from "vitest";

const linked = vi.fn();
const byKind = vi.fn();
vi.mock("@/lib/auth/require", () => ({ requirePageUser: async () => ({ organisationId: "org" }) }));
vi.mock("@/lib/db/client", () => ({ getDb: () => ({}) }));
vi.mock("@/lib/spaces/types", () => ({ companyType: () => linked(), spaceTypeBy: () => byKind() }));
vi.mock("next/navigation", () => ({
  notFound: () => { throw new Error("not found"); },
  redirect: (to: string) => { throw new Error(`redirect ${to}`); },
}));

const { default: ClientsAddress } = await import("./page");

// `/clients` was "never shared with you" wherever no space type was linked to Fennec, while the sidebar showed Clients.
describe("/clients typed bare", () => {
  beforeEach(() => {
    linked.mockResolvedValue(null);
    byKind.mockResolvedValue(null);
  });

  it("opens the type linked to Fennec companies", async () => {
    linked.mockResolvedValue({ key: "accounts" });
    byKind.mockResolvedValue({ key: "client" });
    await expect(ClientsAddress()).rejects.toThrow("redirect /spaces/accounts");
  });

  it("opens the Clients type when none is linked to Fennec", async () => {
    byKind.mockResolvedValue({ key: "client" });
    await expect(ClientsAddress()).rejects.toThrow("redirect /spaces/client");
  });

  it("is not found with neither", async () => {
    await expect(ClientsAddress()).rejects.toThrow("not found");
  });
});
