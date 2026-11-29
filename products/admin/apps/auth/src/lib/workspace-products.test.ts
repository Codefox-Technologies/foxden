import { describe, expect, it } from "vitest";
import { peopleManagedLabel, productName } from "./workspace-products";

describe("peopleManagedLabel", () => {
  it("says Admin when the product hands its people to Admin", () => {
    expect(peopleManagedLabel({ app: "fennec", peopleManagedBy: "admin", membershipManagedBy: null })).toBe("Managed in Admin");
  });

  it("says both halves when access is Admin's and levels stay in the product (Arctic paired)", () => {
    expect(peopleManagedLabel({ app: "recall", peopleManagedBy: "arctic", membershipManagedBy: "admin" })).toBe(
      `Access in Admin, levels in ${productName("recall")}`,
    );
  });

  it("names the product when it manages its own people, and says nothing when it reports nothing", () => {
    expect(peopleManagedLabel({ app: "recall", peopleManagedBy: "arctic", membershipManagedBy: null })).toBe(`Managed in ${productName("recall")}`);
    expect(peopleManagedLabel({ app: "corsac", peopleManagedBy: null })).toBeNull();
  });
});
