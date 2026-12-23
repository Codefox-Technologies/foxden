import { describe, expect, it } from "vitest";
import type { Refusal } from "@codefox/shared/contracts/do-not-contact.ts";
import { stopsWords, whyWords } from "@/lib/do-not-contact-words";
import { find, gather, mayStillGetMarketing, narrow, type ProductRead } from "./gather";

const NUMBER = "+27820007316";
const refusal = (over: Partial<Refusal> = {}): Refusal => ({ channels: ["phone"], address: NUMBER, scope: { kind: "company", name: null }, reason: "asked",
  from: null, recordedBy: null, at: "2026-12-01T10:00:00.000Z", expiresAt: null, liftedAt: null, ...over });
const read = (app: ProductRead["app"], entries: Refusal[], total = entries.length): ProductRead => ({ app, answer: { v: 1, app, entries, total, unlisted: [] } });
const differs = (...reads: ProductRead[]) => gather(reads)[0]?.differs;

describe("where products differ", () => {
  it("says which one lacks a no from the whole company, and nothing when both have it", () => {
    expect(differs(read("cape", [refusal()]), read("fennec", []))).toEqual([{ app: "fennec", how: "missing" }]);
    expect(differs(read("cape", [refusal()]), read("fennec", [refusal()]))).toEqual([]);
  });

  it("keeps one client's no that client's: nobody else is said to lack it", () => {
    const [one] = gather([read("cape", [refusal({ scope: { kind: "client", name: "Northwind" } })]), read("fennec", [])]);
    expect(one!.differs).toEqual([]);
    expect(stopsWords(one!.refusals[0]!)).toBe("All calls, only for Northwind");
  });

  it("shows a client's no that another product holds for everybody, and a no to sales calls alone", () => {
    const partly = [{ app: "cape", how: "part" }];
    expect(differs(read("cape", [refusal({ scope: { kind: "client", name: "Northwind" } })]), read("fennec", [refusal({ from: "cape" })]))).toEqual(partly);
    expect(differs(read("cape", [refusal({ channels: ["phone.sales"] })]), read("fennec", [refusal()]))).toEqual(partly);
  });

  it("never claims a product lacks one when its list was not read, or not read whole", () => {
    expect(differs(read("cape", [refusal()]), { app: "fennec", notRead: "too_old" })).toEqual([]);
    expect(differs(read("cape", [refusal()]), read("fennec", [], 60_000))).toEqual([]);
  });

  it("shows a no that another product lifted, and drops an address every product lifted", () => {
    const lifted = refusal({ liftedAt: "2026-12-03T10:00:00.000Z" });
    const [one] = gather([read("cape", [refusal()]), read("fennec", [lifted])]);
    expect(one!.differs).toEqual([{ app: "fennec", how: "allowed" }]);
    expect(one!.refusals).toHaveLength(2);
    expect(gather([read("cape", [lifted]), read("fennec", [lifted])])).toEqual([]);
  });
});

describe("a no to a sales email that marketing email may still get past", () => {
  const no = (address: string, over: Partial<Refusal> = {}) => refusal({ channels: ["email.direct"], address, ...over });
  const all = (address: string, over: Partial<Refusal> = {}) => no(address, { channels: ["email.marketing", "email.direct"], ...over });
  const one = { scope: { kind: "sequence" as const, name: "Spring" } };
  const count = (...reads: ProductRead[]) => mayStillGetMarketing(reads, gather(reads))?.map((a) => a.address).sort() ?? null;

  it("is each person once: AI read it, they pressed No, or nobody confirmed the stop", () => {
    expect(count(read("growth", [
      no("ai@x.com", { ...one, reason: "read_by_ai" }), no("ai@x.com", { ...one, reason: "unverified" }), no("ask@x.com"), no("stop@x.com", { ...one, reason: "unverified" }),
      no("listed@x.com"), all("listed@x.com"), all("new-ai@x.com", { reason: "read_by_ai" }), no("colleague@x.com", { recordedBy: "Ada" }), no("whatsapp@x.com", one),
      no("whatsapp@x.com", { channels: ["whatsapp"] }), all("back@x.com", { liftedAt: "2026-12-03T10:00:00.000Z" }),
    ]))).toEqual(["ai@x.com", "ask@x.com", "stop@x.com"]);
  });

  it("is not counted from a list that was not read, or not read whole", () => {
    expect(count(read("growth", [no("ask@x.com")], 60_000))).toBeNull();
    expect(count({ app: "growth", notRead: "too_old" }, read("fennec", [no("ask@x.com")]))).toBeNull();
  });
});

it("narrows, and finds a number however it is typed", () => {
  const all = gather([read("cape", [refusal()]), read("fennec", [refusal({ channels: ["email.marketing", "email.direct"], address: "ada@example.com", at: null })])]);
  expect(all.map((a) => a.address)).toEqual([NUMBER, "ada@example.com"]);
  expect(narrow(all, { medium: "email" })).toHaveLength(1);
  expect(narrow(all, { app: "cape", differs: true })).toHaveLength(1);
  expect(find(all, "082 000 7316")).toHaveLength(1);
  expect(find(all, " ADA@example ")).toHaveLength(1);
  expect(find(all, "nobody")).toEqual([]);
});

it("says where a refusal came from, and that no reason was kept", () => {
  expect(whyWords({ reason: "unknown", from: "fennec", recordedBy: null })).toBe("Copied from Fennec CRM");
  expect(whyWords({ reason: "unknown", from: null, recordedBy: null })).toBe("No reason kept");
  expect(whyWords({ reason: "asked", from: null, recordedBy: "Ada" })).toBe("They asked, recorded by Ada");
});
