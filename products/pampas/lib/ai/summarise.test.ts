import { describe, expect, it } from "vitest";
import { summariseResponses } from "@/lib/ai/summarise";

describe("summariseResponses", () => {
  it("never sends deleted responses to a model", async () => {
    // Refused before anything is read: no database, no client, no model call.
    expect(await summariseResponses("frm_any", { filter: "deleted" })).toEqual({ status: "unavailable", reason: "deleted_responses" });
  });
});
