import { expect, it, vi } from "vitest";
import { handOverAnswer, handOverAnswerSchema, holdingsAnswerSchema } from "../src/contracts/hand-over.ts";

it("moves nothing for a person nobody here knows, or to themselves", async () => {
  const handOver = vi.fn(async () => []);
  const deps = { app: "fennec" as const, handOver, holdings: async (person: string) => (person === "usr_sam" ? { person: "on" as const, holdings: [] } : null) };
  expect(await handOverAnswer(deps, { person: "usr_nobody", to: "usr_ann", by: null })).toEqual({ error: "unknown_person" });
  expect(await handOverAnswer(deps, { person: "usr_sam", to: "usr_sam", by: null })).toEqual({ error: "unknown_receiver" });
  expect(handOver).not.toHaveBeenCalled();
});

it("an answer has no room for a title, a name or an address", () => {
  const answer = { v: 1, app: "fennec", person: "on", holdings: [{ kind: "deals", count: 1, private: 1, left: null }] };
  expect(holdingsAnswerSchema.safeParse({ ...answer, holdings: [{ ...answer.holdings[0], titles: ["Northwind renewal"] }] }).success).toBe(false);
  expect(holdingsAnswerSchema.safeParse({ ...answer, name: "Sam" }).success).toBe(false);
  expect(handOverAnswerSchema.safeParse({ v: 1, app: "fennec", moved: [{ kind: "deals", moved: 1, private: 0, left: 0, reason: null, ids: ["dl_1"] }] }).success).toBe(false);
});
