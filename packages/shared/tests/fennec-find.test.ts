import { describe, expect, it } from "vitest";
import { fennecArcticMeetingPath, fennecPampasResponsePath, isFindableId } from "../src/contracts/fennec-find.ts";

describe("Fennec find paths", () => {
  it("name a record by the other app's own id", () => {
    expect(fennecArcticMeetingPath("mtg_01H8")).toBe("/from/arctic/meetings/mtg_01H8");
    expect(fennecPampasResponsePath("rsp_9x-Y")).toBe("/from/pampas/responses/rsp_9x-Y");
  });

  it("ATTACK: an id that is a path, an address or a query never becomes one", () => {
    for (const hostile of ["", "../admin", "a/b", "https://evil.example", "x?next=//evil", "%2e%2e", "a b", "x".repeat(121)]) {
      expect(isFindableId(hostile), hostile).toBe(false);
      expect(fennecArcticMeetingPath(hostile), hostile).toBeNull();
      expect(fennecPampasResponsePath(hostile), hostile).toBeNull();
    }
  });
});
