import { expect, it } from "vitest";
import { outsideShareSchema, type OutsideShare } from "../src/contracts/outside-shares.ts";

const share: OutsideShare = { id: "mtg_1", kind: "meeting_link", title: null, sharedBy: "Ada", people: null, since: "2026-12-01T10:00:00.000Z", until: null, lastOpenedAt: null, manage: null };

it("an entry never carries a link, an address or a kind nobody here knows", () => {
  expect(outsideShareSchema.safeParse({ ...share, url: "https://meet.example.com/s/token" }).success).toBe(false);
  expect(outsideShareSchema.safeParse({ ...share, to: ["client@example.com"] }).success).toBe(false);
  expect(outsideShareSchema.safeParse({ ...share, manage: "https://elsewhere.example.com/x" }).success).toBe(false);
  expect(outsideShareSchema.safeParse({ ...share, manage: "//elsewhere.example.com/x" }).success).toBe(false);
  expect(outsideShareSchema.safeParse({ ...share, kind: "something newer" }).success).toBe(false);
  // Not knowing when it was last opened is not "never opened".
  const { lastOpenedAt: _, ...unknown } = share;
  expect(outsideShareSchema.parse(unknown).lastOpenedAt).toBeUndefined();
});
