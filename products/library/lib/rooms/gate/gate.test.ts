/**
 * The gate's pure rules (docs/gate.md): how a fact moves a state, what the steps' states make of the gate,
 * which addresses a verify step takes, how the owner's questions are read, and where a visitor's gate may
 * send them once it opens.
 */
import { describe, expect, it } from "vitest";
import { decisionOf } from "./engine";
import { moves } from "./events";
import { gateHref, withinLink } from "./paths";
import { parseQuestions } from "./steps/answer-questions";
import { mayVerify } from "./steps/verify-email";

const t = (m: number) => new Date(Date.UTC(2026, 10, 1, 12, m));

describe("a fact moves a state", () => {
  it("when it is newer, or at the same instant only to closed; never when older", () => {
    expect(moves({ sourceAt: null, done: false }, { at: t(0), done: true })).toBe(true);
    expect(moves({ sourceAt: t(1), done: true }, { at: t(2), done: false })).toBe(true);
    expect(moves({ sourceAt: t(2), done: false }, { at: t(1), done: true })).toBe(false);
    expect(moves({ sourceAt: t(2), done: true }, { at: t(2), done: false })).toBe(true);
    expect(moves({ sourceAt: t(2), done: false }, { at: t(2), done: true })).toBe(false);
  });
});

describe("what the steps make of the gate", () => {
  it("is shut with none, open with all done, and says why when shut", () => {
    expect(decisionOf([])).toEqual({ open: false, reason: "no-steps" });
    expect(decisionOf([{ state: "done", at: null }, { state: "done", at: t(0) }])).toEqual({ open: true });
    expect(decisionOf([{ state: "done", at: null }, { state: "todo" }])).toEqual({ open: false, reason: "locked" });
    expect(decisionOf([{ state: "todo" }, { state: "locked", why: "unavailable" }])).toEqual({ open: false, reason: "unavailable" });
    expect(decisionOf([{ state: "locked", why: "unavailable" }, { state: "locked", why: "unconfirmed" }])).toEqual({ open: false, reason: "unconfirmed" });
  });
});

describe("a verify step's addresses", () => {
  const room = { allowedDomains: [], blockedDomains: ["rival.test"] };
  const invitee = { email: "willem@apex.test" };
  it("is the invitation's address with no lists, and what the lists cover with them; a blocked domain always loses", () => {
    expect(mayVerify(room, { addresses: [], domains: [] }, invitee, "willem@apex.test")).toBe(true);
    expect(mayVerify(room, { addresses: [], domains: [] }, invitee, "w@apex.test")).toBe(false);
    const lists = { addresses: ["willem@home.test"], domains: ["apex.co.za", "rival.test"] };
    expect(mayVerify(room, lists, invitee, "willem@home.test")).toBe(true);
    expect(mayVerify(room, lists, invitee, "w@legal.apex.co.za")).toBe(true);
    expect(mayVerify(room, lists, invitee, "willem@apex.test")).toBe(false);
    expect(mayVerify(room, lists, invitee, "spy@rival.test")).toBe(false);
  });
});

describe("the owner's questions", () => {
  it("keep their ids, are given ids, and are refused when they do not hold", () => {
    const qs = parseQuestions(JSON.stringify([{ id: "q7", label: "  Why?  ", type: "short", required: true }, { label: "Team", type: "choice", options: ["A", "A", " B ", ""] }, { id: "q7", label: "Again" }]));
    expect(qs).toEqual([
      { id: "q7", label: "Why?", type: "short", options: [], required: true },
      { id: "q2", label: "Team", type: "choice", options: ["A", "B"], required: false },
      { id: "q3", label: "Again", type: "short", options: [], required: false },
    ]);
    expect(() => parseQuestions("[]")).toThrow(/at least one/);
    expect(() => parseQuestions("{")).toThrow(/could not be read/);
    expect(() => parseQuestions(JSON.stringify([{ label: "" }]))).toThrow(/needs its words/);
    expect(() => parseQuestions(JSON.stringify([{ label: "Pick", type: "choice", options: ["One"] }]))).toThrow(/at least two/);
    expect(() => parseQuestions(JSON.stringify(Array.from({ length: 21 }, () => ({ label: "x" }))))).toThrow(/at most 20/);
  });
});

describe("where the gate sends a visitor once it opens", () => {
  it("is one of this link's own pages, or nowhere", () => {
    expect(withinLink("tok", "/r/tok/doc/a")).toBe("/r/tok/doc/a");
    expect(withinLink("tok", "/r/other/doc/a")).toBeNull();
    expect(withinLink("tok", "https://evil.test/r/tok/")).toBeNull();
    expect(withinLink("tok", "/r/tok//evil.test")).toBeNull();
    expect(gateHref("tok", "/r/tok/doc/a")).toBe("/r/tok/gate?then=%2Fr%2Ftok%2Fdoc%2Fa");
    expect(gateHref("tok", "/elsewhere")).toBe("/r/tok/gate");
  });
});
