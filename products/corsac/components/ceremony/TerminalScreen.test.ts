import { describe, expect, it } from "vitest";
import TerminalScreen from "./TerminalScreen";

// The screen's title as the element carries it, without a renderer.
const title = (role?: string) => (TerminalScreen({ kind: "already_signed", role, testMode: false }).props as { title: string }).title;

describe("TerminalScreen, already done", () => {
  it("says what an approver or a viewer did, not that they signed", () => {
    expect(title("approver")).toBe("You’ve already approved this");
    expect(title("viewer")).toBe("You’ve already confirmed you read this");
  });

  it("keeps the signer's words", () => {
    expect(title("signer")).toBe("You’ve already signed");
  });
});
