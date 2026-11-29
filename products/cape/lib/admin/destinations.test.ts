import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db/client", () => ({ db: {} }));
const { destinationCreate } = await import("./destinations");
const { suppressionPost } = await import("@/lib/outbound/suppression");
const { numberRefusal } = await import("@/lib/outbound/number");
const { destinationCreateIn } = await import("./destinations");
const { suppressionPostIn } = await import("@/lib/outbound/suppression");
const NUMBER_REFUSAL = numberRefusal("ZA");

describe("external transfer destinations: number input", () => {
  it("drops a bracketed trunk zero instead of dialling it (review DQ B1)", () => {
    expect(destinationCreate.parse({ label: "London office", e164: "+44 (0)20 7946 0018" }).e164).toBe("+442079460018");
  });
  it("still forgives spaces, dashes and brackets", () => {
    expect(destinationCreate.parse({ label: "Cape Town", e164: "+27 (21) 555-0100" }).e164).toBe("+27215550100");
  });
});

/** Do not call and Transfers read numbers differently. One field, one reading, one refusal. */
describe("Do not call and Transfers: one number validator", () => {
  const transfer = (typed: string) => destinationCreate.safeParse({ label: "Somewhere", e164: typed });
  const dnc = (typed: string) => suppressionPost.safeParse({ action: "add", number: typed });
  it("reads a typed number the same way on both screens", () => {
    for (const [typed, e164] of [["021 555 0100", "+27215550100"], ["+27 82 123 4567", "+27821234567"], ["0027821234567", "+27821234567"], ["+44 (0)20 7946 0018", "+442079460018"]]) {
      const a = transfer(typed), b = dnc(typed);
      expect(a.success && a.data.e164, typed).toBe(e164);
      expect(b.success && b.data.action === "add" && b.data.number, typed).toBe(e164);
    }
  });
  it("refuses the same numbers in the same words", () => {
    for (const typed of ["", "hello", "123", "+999 1234", "x".repeat(41)]) {
      const a = transfer(typed), b = dnc(typed);
      expect(a.success || a.error.issues.map(i => i.message), typed).toEqual([NUMBER_REFUSAL]);
      expect(b.success || b.error.issues.map(i => i.message), typed).toEqual([NUMBER_REFUSAL]);
    }
  });
});

/** 0100: both read a number without its country code in the tenant's home country, and refuse in its name. */
describe("Do not call and Transfers: the home country", () => {
  it("reads a national number in the home country, and an international one anywhere", () => {
    const transfer = destinationCreateIn("GB"), dnc = suppressionPostIn("GB");
    expect(transfer.parse({ label: "London office", e164: "020 7946 0018" }).e164).toBe("+442079460018");
    expect(dnc.parse({ action: "add", number: "07400 123456" })).toMatchObject({ number: "+447400123456" });
    expect(transfer.parse({ label: "Cape Town", e164: "+27 21 555 0100" }).e164).toBe("+27215550100");
    const r = transfer.safeParse({ label: "Somewhere", e164: "021 555 0100" });
    expect(r.success || r.error.issues.map(i => i.message)).toEqual(["That isn’t a number we can dial. Type it with its country code, or as a number in the United Kingdom."]);
  });
});
