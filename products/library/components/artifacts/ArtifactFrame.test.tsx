// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ArtifactFrame } from "./ArtifactFrame";
import { STILL_MS } from "./frame-messages";

/**
 * The page's half of the sandbox (./ArtifactFrame.tsx), drawn for real: the key each frame is given, what the page
 * does about a load after the first, and the window an app asks for. What the browsers themselves do with a sealed
 * frame is not this test's to say: scripts/seal-probe.ts shows that, in three engines.
 */
const GUARD = "frame-src https://library.test/_f/";
const answer = (mode: "scripts" | "static" = "scripts") => ({ src: "https://library.test/_f/TOKEN", token: "TOKEN", mode });

async function draw(mode: "scripts" | "static" = "scripts") {
  const report = vi.fn(async () => {});
  const mint = vi.fn(async () => answer(mode));
  const onSection = vi.fn();
  const view = render(<ArtifactFrame title="A page" guard={GUARD} mint={mint} report={report} onSection={onSection} />);
  await act(async () => {});
  const frame = view.container.querySelector("iframe")!;
  const asked: Array<{ type: string; n: string }> = [];
  const inner = frame.contentWindow!;
  vi.spyOn(inner, "postMessage").mockImplementation(((m: { type: string; n: string }) => void asked.push(m)) as never);
  /** What the frame's own window says to the page around it, from the opaque origin a sealed frame has. */
  const say = (data: unknown, from: { source?: unknown; origin?: string } = {}) =>
    act(() => {
      const event = new MessageEvent("message", { data, origin: from.origin ?? "null" });
      Object.defineProperty(event, "source", { value: "source" in from ? from.source : inner });
      window.dispatchEvent(event);
    });
  const state = () => view.container.querySelector(".lib-artifact")!.getAttribute("data-state");
  const onScreen = () => view.container.querySelector(".lib-artifact")!.getAttribute("data-visible-sections");
  return { view, frame, asked, say, state, report, mint, onSection, onScreen, key: frame.getAttribute("name")! };
}

beforeEach(() => {
  vi.useFakeTimers();
  (globalThis as { CSS?: unknown }).CSS ??= { escape: (s: string) => s.replace(/["\\]/g, "\\$&") };
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("the frame as the page draws it", () => {
  it("is given a key of its own as its name, and the sandbox the header gives it", async () => {
    const a = await draw();
    expect(a.key).toMatch(/^[0-9a-f]{32}$/);
    expect(a.frame.getAttribute("sandbox")).toBe("allow-scripts allow-forms");
    expect(a.frame.getAttribute("src")).toBe("https://library.test/_f/TOKEN");
    cleanup();
    const b = await draw();
    expect(b.key).toMatch(/^[0-9a-f]{32}$/);
    expect(b.key).not.toBe(a.key);
    cleanup();
    expect((await draw("static")).frame.getAttribute("sandbox")).toBe("");
  });
});

describe("a load of the frame after its first", () => {
  it("asks the frame whether its page is still there, and carries on when it answers with the key", async () => {
    const f = await draw();
    fireEvent.load(f.frame);
    expect(f.asked).toEqual([]);
    fireEvent.load(f.frame);
    expect(f.asked).toHaveLength(1);
    expect(f.asked[0]).toMatchObject({ type: "library:still" });
    f.say({ type: "library:here", n: f.asked[0]!.n, k: f.key });
    await act(async () => void vi.advanceTimersByTime(STILL_MS * 3));
    expect(f.state()).toBe("shown");
    expect(f.report).not.toHaveBeenCalled();
    // Each later load is asked about by a number of its own.
    fireEvent.load(f.frame);
    expect(f.asked).toHaveLength(2);
    expect(f.asked[1]!.n).not.toBe(f.asked[0]!.n);
    f.say({ type: "library:here", n: f.asked[1]!.n, k: f.key });
    await act(async () => void vi.advanceTimersByTime(STILL_MS * 3));
    expect(f.state()).toBe("shown");
  });

  it("ends the frame and reports it when nothing answers in time", async () => {
    const f = await draw();
    fireEvent.load(f.frame);
    fireEvent.load(f.frame);
    await act(async () => void vi.advanceTimersByTime(STILL_MS - 1));
    expect(f.state()).toBe("shown");
    await act(async () => void vi.advanceTimersByTime(2));
    expect(f.view.container.querySelector("iframe")).toBeNull();
    expect(f.report).toHaveBeenCalledWith("TOKEN");
  });

  it("is not answered by another key, another question's number, another window or another origin", async () => {
    const f = await draw();
    fireEvent.load(f.frame);
    fireEvent.load(f.frame);
    const n = f.asked[0]!.n;
    f.say({ type: "library:here", n, k: "0".repeat(32) });
    f.say({ type: "library:here", n: "another", k: f.key });
    f.say({ type: "library:here", n, k: f.key }, { source: window });
    f.say({ type: "library:here", n, k: f.key }, { origin: "https://library.test" });
    f.say({ type: "library:here", n, k: f.key, also: "this" });
    await act(async () => void vi.advanceTimersByTime(STILL_MS + 1));
    expect(f.view.container.querySelector("iframe")).toBeNull();
    expect(f.report).toHaveBeenCalledTimes(1);
  });

  it("is let be with scripts off, where nothing could answer and nothing can send the frame anywhere", async () => {
    const f = await draw("static");
    fireEvent.load(f.frame);
    fireEvent.load(f.frame);
    fireEvent.load(f.frame);
    await act(async () => void vi.advanceTimersByTime(STILL_MS * 3));
    expect(f.asked).toEqual([]);
    expect(f.view.container.querySelector("iframe")).not.toBeNull();
    expect(f.report).not.toHaveBeenCalled();
  });
});

describe("the sections a page reports", () => {
  it("are on screen while the page shows them, and none is once it reports none", async () => {
    const f = await draw();
    f.say({ type: "library:sections", items: [{ id: "shop", top: 0, height: 200 }] });
    expect(f.onScreen()).toBe("shop");
    expect(f.onSection.mock.calls).toEqual([["shop", true]]);
    // An app swaps its screen: the old one is off, the new one on.
    f.say({ type: "library:sections", items: [{ id: "checkout", top: 0, height: 200 }] });
    expect(f.onScreen()).toBe("checkout");
    expect(f.onSection.mock.calls.slice(1)).toEqual([["checkout", true], ["shop", false]]);
    // Between two screens it shows none, and none is counted.
    f.say({ type: "library:sections", items: [] });
    expect(f.onScreen()).toBe("");
    expect(f.onSection.mock.calls.at(-1)).toEqual(["checkout", false]);
  });

  it("are off when the frame is stopped, so nothing goes on being counted to the last one shown", async () => {
    const f = await draw();
    f.say({ type: "library:sections", items: [{ id: "shop", top: 0, height: 200 }] });
    fireEvent.load(f.frame);
    fireEvent.load(f.frame);
    await act(async () => void vi.advanceTimersByTime(STILL_MS + 1));
    expect(f.view.container.querySelector("iframe")).toBeNull();
    expect(f.onScreen()).toBe("");
    expect(f.onSection.mock.calls).toEqual([["shop", true], ["shop", false]]);
  });
});

describe("an app's window", () => {
  it("gives a page that asks for one a fixed frame that scrolls within, placed from where the frame stands", async () => {
    const f = await draw();
    expect(f.frame.hasAttribute("data-window")).toBe(false);
    f.say({ type: "library:window" });
    expect(f.frame.hasAttribute("data-window")).toBe(true);
    expect(f.frame.hasAttribute("data-scrolls")).toBe(true);
    expect(f.frame.style.getPropertyValue("--lib-frame-top")).toBe("0px");
    expect(f.frame.style.height).toBe("");
  });

  it("is a sheet as tall as its content for a page that does not", async () => {
    const f = await draw();
    f.say({ type: "library:height", px: 640 });
    expect(f.frame.hasAttribute("data-window")).toBe(false);
    expect(f.frame.style.height).toBe("640px");
  });
});
