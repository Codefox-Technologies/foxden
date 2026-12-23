import { expect, it } from "vitest";
import { refusalSchema, type Refusal } from "../src/contracts/do-not-contact.ts";

const refusal: Refusal = { channels: ["phone"], address: "+27820007316", scope: { kind: "client", name: "Northwind" }, reason: "asked", from: null,
  recordedBy: "Ada", at: "2026-12-01T10:00:00.000Z", expiresAt: null, liftedAt: null };

it("a scope nobody here knows is refused, never read as everybody's; an unknown reason stays a refusal", () => {
  expect(refusalSchema.safeParse({ ...refusal, scope: { kind: "region", name: "North" } }).success).toBe(false);
  expect(refusalSchema.parse({ ...refusal, reason: "something newer" }).reason).toBe("unknown");
});
