import { describe, expect, it } from "vitest";
import { isSaId, luhn, redact, redactLane, REMOVED } from "./redact";

// 8001015009087: a valid SA ID (1980, citizen, Luhn check digit 7). 4111 1111 1111 1111: the Visa test card.
const lane = (...parts: [number, string][]) => parts.map(([s, text]) => ({ startMs: s * 1000, endMs: s * 1000 + 800, text }));

describe("redaction before storage (plan 05 A1; review 7b C2)", () => {
  it("knows an SA ID number by its date and checksum", () => {
    expect(isSaId("8001015009087")).toBe(true);
    expect(isSaId("8001015009088")).toBe(false); // check digit wrong
    expect(isSaId("8013015009081")).toBe(false); // month 13
    expect(luhn("4111111111111111")).toBe(true);
  });
  it("removes an ID written as digits, with or without separators", () => {
    expect(redact("My ID is 800101 5009 087, thanks.")).toEqual({ text: `My ID is ${REMOVED}, thanks.`, counts: { sa_id: 1 } });
    expect(redact("it's 8001015009087").counts).toEqual({ sa_id: 1 });
  });
  it("removes an ID read out as words, doubles and 'oh' included", () => {
    const spoken = "eight oh oh one oh one five oh oh nine oh eight seven";
    expect(redact(`Sure, ${spoken}.`)).toEqual({ text: `Sure, ${REMOVED}.`, counts: { sa_id: 1 } });
    expect(redact("eight double oh one oh one five double oh nine oh eight seven").counts).toEqual({ sa_id: 1 });
  });
  it("removes a card number", () => {
    expect(redact("card 4111-1111-1111-1111 expires")).toEqual({ text: `card ${REMOVED} expires`, counts: { card: 1 } });
  });
  it("leaves ordinary speech alone, and short numbers", () => {
    const text = "I'll call you back in one or two days, oh and the order was for 3 boxes at 12 30.";
    expect(redact(text)).toEqual({ text, counts: {} });
    expect(redact("my order is 48213 and the code 1234").counts).toEqual({});
  });

  describe("the ruling: any run of 9+ digits goes", () => {
    it("a phone number of 10 digits is removed too (accepted)", () => {
      expect(redact("call me on 082 555 1234")).toEqual({ text: `call me on ${REMOVED}`, counts: { long_number: 1 } });
    });
    it("a 12-digit run — one digit lost — and a bank account", () => {
      expect(redact("800101 500908").counts).toEqual({ long_number: 1 });
      expect(redact("4111 1111 1111").counts).toEqual({ long_number: 1 });
      expect(redact("account 62 0012 3456").counts).toEqual({ long_number: 1 });
    });
    it("eight digits stay", () => {
      expect(redact("4111 1111").counts).toEqual({});
    });
  });

  describe("review 7b R2: the spoken forms", () => {
    it.each([
      ["tens and teens", "eighty, zero one, zero one, fifty, zero nine, zero eight seven", "sa_id"],
      ["a filler inside the run", "eight zero zero one zero one, uh, five zero zero nine zero eight seven", "sa_id"],
      ["um and er", "eight zero zero one um zero one five er zero zero nine zero eight seven", "sa_id"],
      ["slash", "4111 / 1111 / 1111 / 1111", "card"],
      ["dash and space as words", "4111 dash 1111 space 1111 dash 1111", "card"],
      ["treble", "eight zero zero one zero one five treble 0 nine zero eight seven", "long_number"],
      ["triple a word", "four triple one, one one one one, one one one one, one one one one", "card"],
      ["nought", "eight nought nought one nought one five nought nought nine nought eight seven", "sa_id"],
      ["eighty-five, teens", "eighty-five fifteen nineteen twelve thirty", "long_number"],
    ])("%s", (_, text, kind) => {
      expect(redact(text).counts).toEqual({ [kind]: 1 });
      expect(redact(text).text).toBe(REMOVED);
    });
    it("eighty-five is 85 and eighty oh is 80 0", () => {
      expect(redact("eighty-five eleven twelve").counts).toEqual({}); // 851112: six digits
      expect(redact("eighty oh one oh one five oh oh nine oh eight seven").counts).toEqual({ sa_id: 1 });
    });
  });

  describe("review 7b R1: across utterances, per lane, within 20 s", () => {
    it("a card read in four groups with typing pauses, each its own utterance", () => {
      const r = redactLane(lane([1, "4111"], [3.5, "1111"], [6, "1111"], [8.5, "1111"]));
      expect(r).toEqual({ texts: [REMOVED, REMOVED, REMOVED, REMOVED], counts: { card: 1 } });
    });
    it("an ID read as date / middle / end, across a sentence end", () => {
      expect(redactLane(lane([1, "800101."], [2.8, "5009"], [4.6, "087."]))).toEqual({ texts: [`${REMOVED}.`, REMOVED, `${REMOVED}.`], counts: { sa_id: 1 } });
    });
    it("grouped with pauses and fillers, in words, over three utterances, with words before and after", () => {
      const r = redactLane(lane([0, "Okay my ID number is eight zero zero one"], [4, "zero one, uh, five"], [9, "zero zero nine zero eight seven."], [12, "Did you get that?"]));
      expect(r.counts).toEqual({ sa_id: 1 });
      expect(r.texts).toEqual([`Okay my ID number is ${REMOVED}`, REMOVED, `${REMOVED}.`, "Did you get that?"]);
    });
    it("a card over five utterances spoken as words", () => {
      const r = redactLane(lane([0, "four one one one"], [3, "one one"], [5, "one one one one"], [9, "one, one, one, one"], [14, "one one."]));
      expect(r.counts).toEqual({ card: 1 });
      expect(r.texts.every(t => t.startsWith(REMOVED))).toBe(true);
    });
    it("a gap over 20 s, or a real word between, ends the run", () => {
      expect(redactLane(lane([0, "4111 1111"], [30, "1111 1111"])).counts).toEqual({});
      expect(redactLane(lane([0, "4111 1111"], [3, "okay so 1111 1111"])).counts).toEqual({});
    });
    it("a goodbye after the number is kept", () => {
      expect(redactLane(lane([0, "8001015009087"], [2, "Thanks, bye."])).texts).toEqual([REMOVED, "Thanks, bye."]);
    });
  });
});
