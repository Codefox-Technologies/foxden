// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { readMeetParticipantCount } from "./meet.js";

/**
 * Fixtures reconstruct the toolbar/pill DOM `participantCount` reads to decide
 * leave-when-alone. They exist to catch the failure that let the bot sit alone
 * for 12 minutes on a live call (m_91225785f3a1, 2026-08-14): the pill read was
 * case-SENSITIVE, so a "Participants (2)"-style label read as UNKNOWN forever
 * and the alone timer never armed — Google's lone-participant ejection is what
 * actually ended the call.
 */

afterEach(() => {
  document.body.innerHTML = "";
});

describe("readMeetParticipantCount", () => {
  it("reads Meet's data-participant-count attribute (preferred source)", () => {
    document.body.innerHTML = `<div data-participant-count="3"></div>`;
    expect(readMeetParticipantCount(null)).toBe(3);
  });

  it("reads a capitalized aria-label pill — the read the live watcher missed", () => {
    document.body.innerHTML = `<button aria-label="Participants (2)"></button>`;
    expect(readMeetParticipantCount(null)).toBe(2);
  });

  it("skips digit-less matches instead of stopping at the first element", () => {
    // The People toggle matches the selector but carries no count; the pill
    // beside it does. First-element semantics returned null on this DOM.
    document.body.innerHTML =
      `<button aria-label="People"></button>` +
      `<div aria-label="2 people in the call"></div>`;
    expect(readMeetParticipantCount(null)).toBe(2);
  });

  it("prefers data-participant-count over aria-label digit mining", () => {
    document.body.innerHTML =
      `<div data-participant-count="4"></div>` +
      `<div aria-label="9 people reacted"></div>`;
    expect(readMeetParticipantCount(null)).toBe(4);
  });

  it("falls through a data-participant-count that carries no usable number", () => {
    document.body.innerHTML =
      `<div data-participant-count=""></div>` +
      `<div aria-label="3 participants"></div>`;
    expect(readMeetParticipantCount(null)).toBe(3);
  });

  it("takes the max digit run — a '1 of 5 people' label must not read as alone", () => {
    // A false LOW read is the one unacceptable direction: two consecutive <=1
    // reads arm the leave timer and end a live meeting. Overcounting merely
    // keeps the bot in the call, where the end-screen safety net still applies.
    document.body.innerHTML = `<div aria-label="1 of 5 people"></div>`;
    expect(readMeetParticipantCount(null)).toBe(5);
  });

  it("overcounts, never undercounts, when several labels disagree", () => {
    document.body.innerHTML =
      `<div aria-label="1 of 5 people"></div>` +
      `<button aria-label="Participants (4)"></button>`;
    expect(readMeetParticipantCount(null)).toBe(5);
  });

  it("takes the max across duplicate data-participant-count markers", () => {
    document.body.innerHTML =
      `<div data-participant-count="2"></div>` +
      `<div data-participant-count="4"></div>`;
    expect(readMeetParticipantCount(null)).toBe(4);
  });

  it("reads the People button Meet draws since Nov 2026 (aria-labelledby, bare digit)", () => {
    // Shape read off a live call: no aria-label anywhere, the
    // button is named by a span, and the count is a sibling text node.
    document.body.innerHTML = `
      <div role="button" aria-haspopup="dialog" aria-labelledby="ppl-label">
        <div><span id="ppl-label" style="display:none">People</span>2</div>
      </div>`;
    expect(readMeetParticipantCount(null)).toBe(2);
  });

  it("reads the same People button as alone when only the bot is left", () => {
    document.body.innerHTML = `
      <div role="button" aria-labelledby="ppl-label">
        <div><span id="ppl-label">People</span>1</div>
      </div>`;
    expect(readMeetParticipantCount(null)).toBe(1);
  });

  it("ignores aria-labelledby controls that are not about people", () => {
    document.body.innerHTML = `
      <div role="button" aria-labelledby="t"><span id="t">Meeting details</span>3</div>`;
    expect(readMeetParticipantCount(null)).toBe(null);
  });

  it("returns null on the post-call end screen (no pill anywhere)", () => {
    // Exact accessible names dumped by openChatPanel's roster diagnostic on the
    // real end screen (bot-1 log, 12:34:27Z).
    document.body.innerHTML = `
      <button>Rejoin</button>
      <button>Return to home screen</button>
      <button aria-label="Rate the meeting 5 stars out of 5."></button>`;
    expect(readMeetParticipantCount(null)).toBe(null);
  });
});
