import { describe, expect, it } from "vitest";
import { assertSmokeTarget } from "@/scripts/smoke-state";

describe("standalone smoke mutation guard", () => {
  it("refuses the ordinary Compose database without opening a connection", () => {
    expect(() => assertSmokeTarget({
      COMMUNICATIONS_SMOKE_PROOF: "true",
      DATABASE_URL: "postgres://communications@postgres:5432/communications",
    })).toThrow("disposable smoke database");
  });

  it("accepts only the distinct disposable smoke database identity", () => {
    expect(() => assertSmokeTarget({
      COMMUNICATIONS_SMOKE_PROOF: "true",
      DATABASE_URL: "postgres://communications_smoke@postgres:5432/communications_smoke",
    })).not.toThrow();
  });
});
