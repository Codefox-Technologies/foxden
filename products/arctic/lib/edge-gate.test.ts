import { describe, expect, it } from "vitest";
import { LINK_SHARING_COPY } from "@codefox/shared/access";
import { edgeGateOn, shareLinkNote } from "./edge-gate";

describe("edgeGateOn", () => {
  it("is on while a user is set and the gate is not retired", () => {
    expect(edgeGateOn({ ARCTIC_BASIC_AUTH_USER: "arctic" })).toBe(true);
    expect(edgeGateOn({ ARCTIC_BASIC_AUTH_USER: "arctic", ARCTIC_BASIC_AUTH_GATE: "" })).toBe(true);
    expect(edgeGateOn({ ARCTIC_BASIC_AUTH_USER: "arctic", ARCTIC_BASIC_AUTH_GATE: "on" })).toBe(true);
  });

  it("is off only for the literal off, or with no user", () => {
    expect(edgeGateOn({ ARCTIC_BASIC_AUTH_USER: "arctic", ARCTIC_BASIC_AUTH_GATE: "off" })).toBe(false);
    expect(edgeGateOn({})).toBe(false);
    expect(edgeGateOn({ ARCTIC_BASIC_AUTH_USER: "  " })).toBe(false);
  });
});

describe("shareLinkNote", () => {
  it("never promises no sign-in behind the server password", () => {
    const gated = shareLinkNote({ ARCTIC_BASIC_AUTH_USER: "arctic" });
    expect(gated).toBe(LINK_SHARING_COPY.gatedNote);
    expect(gated).not.toMatch(/without signing in/i);
  });

  it("promises no sign-in only where nothing stands in front of the page", () => {
    expect(shareLinkNote({ ARCTIC_BASIC_AUTH_USER: "arctic", ARCTIC_BASIC_AUTH_GATE: "off" })).toBe(
      LINK_SHARING_COPY.anyoneNote,
    );
    expect(shareLinkNote({})).toBe(LINK_SHARING_COPY.anyoneNote);
  });
});
