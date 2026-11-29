import { describe, expect, it } from "vitest";
import { ruleInputSchema } from "./service";

/**
 * The two senses of "owner" in a notify action. `owner` is the record's owner —
 * a person — and must survive untouched; `owners` was the role, renamed to
 * `admins` by migration 0062. Getting these two confused sends an SLA breach to
 * the wrong people, silently, so the distinction is worth a test.
 */
function audienceOf(input: string) {
  const parsed = ruleInputSchema.parse({
    name: "SLA breach",
    trigger: "task_overdue",
    actions: [{ type: "notify", message: "overdue", audience: input }],
  });
  const action = parsed.actions[0];
  return action?.type === "notify" ? action.audience : null;
}

describe("notify audience", () => {
  it("canonicalises the legacy role word", () => {
    expect(audienceOf("owners")).toBe("admins");
  });

  it("leaves the record owner alone", () => {
    // If this ever returns "admins", every rule that pings the assigned rep
    // starts paging the whole admin bench instead.
    expect(audienceOf("owner")).toBe("owner");
  });

  it("passes the canonical words through", () => {
    expect(audienceOf("admins")).toBe("admins");
    expect(audienceOf("all")).toBe("all");
  });

  it("still rejects a word that means nothing", () => {
    expect(() => audienceOf("founders")).toThrow();
  });
});
