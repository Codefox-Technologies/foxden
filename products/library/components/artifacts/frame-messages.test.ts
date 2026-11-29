import { describe, expect, it } from "vitest";
import { groundTone, laterLoad, readFrameMessage, STILL_MS, stillThere } from "./frame-messages";

describe("a load of the frame after its first", () => {
  it("is asked about where something can answer, and let be where nothing can", () => {
    expect(laterLoad("scripts")).toBe("ask");
    expect(laterLoad("static")).toBe("ignore");
    expect(STILL_MS).toBe(2000);
  });

  it("is the page that was given when the frame answers that question with its key, and only then", () => {
    const here = (over: Record<string, unknown> = {}) => readFrameMessage({ type: "library:here", n: "7", k: "0123abcd", ...over })!;
    expect(stillThere(here(), "7", "0123abcd")).toBe(true);
    // Another question's number, another key, and a frame drawn with no key at all.
    expect(stillThere(here(), "8", "0123abcd")).toBe(false);
    expect(stillThere(here({ k: "0123abce" }), "7", "0123abcd")).toBe(false);
    expect(stillThere(here({ k: "" }), "7", "")).toBe(false);
    // Any other message is no answer.
    expect(stillThere(readFrameMessage({ type: "library:ready" })!, "7", "0123abcd")).toBe(false);
  });

  it("takes the answer and an app's request for a window in their exact shapes", () => {
    expect(readFrameMessage({ type: "library:window" })).toEqual({ type: "library:window" });
    expect(readFrameMessage({ type: "library:here", n: "7", k: "0123abcd" })).toEqual({ type: "library:here", n: "7", k: "0123abcd" });
    for (const bad of [
      { type: "library:window", height: 900 },
      { type: "library:here", n: "7" },
      { type: "library:here", k: "0123abcd" },
      { type: "library:here", n: "", k: "0123abcd" },
      { type: "library:here", n: 7, k: "0123abcd" },
      { type: "library:here", n: "7", k: "x".repeat(65) },
      { type: "library:here", n: "x".repeat(65), k: "0123abcd" },
      { type: "library:here", n: "7", k: "0123abcd", also: "this" },
    ])
      expect(readFrameMessage(bad), JSON.stringify(bad)).toBeNull();
  });
});

describe("what a frame may tell its page", () => {
  it("accepts a height that is a whole number in range, and nothing else in its place", () => {
    expect(readFrameMessage({ type: "library:height", px: 640 })).toEqual({ type: "library:height", px: 640 });
    for (const bad of [
      { type: "library:height", px: 640.5 },
      { type: "library:height", px: -1 },
      { type: "library:height", px: 1_000_001 },
      { type: "library:height", px: "640" },
      { type: "library:height", px: Number.NaN },
      { type: "library:height" },
      { type: "library:height", px: 640, also: "this" },
      { type: "library:resize", px: 640 },
      { px: 640 },
      "library:height",
      null,
    ])
      expect(readFrameMessage(bad), JSON.stringify(bad)).toBeNull();
  });

  it("takes a room's three messages in their exact shapes: an item's name, a question's words, a plain colour", () => {
    expect(readFrameMessage({ type: "library:open", item: "The proposal" })).toEqual({ type: "library:open", item: "The proposal" });
    expect(readFrameMessage({ type: "library:ask", body: "When can we start?" })).toEqual({ type: "library:ask", body: "When can we start?" });
    expect(readFrameMessage({ type: "library:tone", ground: "rgb(229, 30, 33)" })).toEqual({ type: "library:tone", ground: "rgb(229, 30, 33)" });
    for (const bad of [
      // An address, a token or an item id rides along with nothing: an extra key is not read at all.
      { type: "library:open", item: "The proposal", href: "https://evil.test/" },
      { type: "library:open", item: "" },
      { type: "library:open", item: "x".repeat(201) },
      { type: "library:open", item: 7 },
      { type: "library:open" },
      { type: "library:ask", body: "" },
      { type: "library:ask", body: "x".repeat(2001) },
      { type: "library:ask", body: "Hello", item: "rit_another", token: "t", confirmed: true },
      { type: "library:ask", body: ["Hello"] },
      // A colour is the three numbers a computed style writes, never anything a style sheet could carry.
      { type: "library:tone", ground: "rgb(0,0,0);background:url(https://evil.test/)" },
      { type: "library:tone", ground: "url(https://evil.test/)" },
      { type: "library:tone", ground: "red" },
      { type: "library:tone", ground: "rgba(0, 0, 0, 0.5)" },
      { type: "library:tone", ground: "var(--fx-accent)" },
      // What the page tells the frame is never taken from a frame.
      { type: "library:room", room: {} },
      { type: "library:asked", ok: true, note: "" },
      { type: "library:reader", fields: {} },
    ])
      expect(readFrameMessage(bad), JSON.stringify(bad).slice(0, 80)).toBeNull();
  });

  it("hears that the reader did something inside the frame, with nothing riding along", () => {
    expect(readFrameMessage({ type: "library:active" })).toEqual({ type: "library:active" });
    for (const bad of [{ type: "library:active", seconds: 20 }, { type: "library:active", item: "rit_another" }]) expect(readFrameMessage(bad), JSON.stringify(bad)).toBeNull();
  });

  it("inks what the room draws on a reported ground so it holds its contrast", () => {
    expect(groundTone("rgb(255, 255, 255)")).toBe("light");
    expect(groundTone("rgb(244, 244, 245)")).toBe("light");
    expect(groundTone("rgb(215, 215, 215)")).toBe("mid");
    expect(groundTone("rgb(26, 26, 26)")).toBe("dark");
    expect(groundTone("rgb(142, 15, 18)")).toBe("dark");
    expect(groundTone("rgb(229, 30, 33)")).toBe("dark");
    expect(groundTone("rgb(240, 160, 60)")).toBe("mid");
    expect(groundTone("rgb(999, 0, 0)")).toBe("mid");
    expect(groundTone("red")).toBeNull();
  });
});
