import { describe, expect, it } from "vitest";
import { APP_IDS } from "@codefox/shared/contracts/events.ts";
import { isRoleValid } from "@codefox/shared/auth/grants.ts";
import { MANAGES, ownerIsBehind, ownerManages } from "./owner-rule";

describe("the Owner rule", () => {
  it("covers every product, and neither the console itself nor the internal tool", () => {
    expect(ownerManages("management")).toBe(false);
    expect(ownerManages("pulse")).toBe(false);
    for (const app of APP_IDS.filter((id) => id !== "management" && id !== "pulse")) expect(ownerManages(app), app).toBe(true);
  });

  it("writes a word every product it covers understands as its own", () => {
    // The attack this names: a rule that wrote a word a product does not have would be refused there, or worse, read
    // as something else. `admin` is in each covered product's vocabulary, so nothing is ever translated.
    for (const app of APP_IDS.filter(ownerManages)) expect(isRoleValid(app, MANAGES), app).toBe(true);
  });

  it("names what an Owner is missing, and nothing for anybody else", () => {
    const products = ["fennec", "corsac", "cape"] as const;
    expect(ownerIsBehind([{ app: "management", role: "owner" }, { app: "fennec", role: "admin" }, { app: "corsac", role: "member" }], products))
      .toEqual(["corsac", "cape"]);
    expect(ownerIsBehind([{ app: "management", role: "owner" }, ...products.map((app) => ({ app, role: "admin" }))], products)).toEqual([]);
    // View only is not the rule, and neither is a product's manager who is no Owner.
    expect(ownerIsBehind([{ app: "management", role: "member" }], products)).toEqual([]);
    expect(ownerIsBehind([{ app: "fennec", role: "admin" }], products)).toEqual([]);
  });
});
