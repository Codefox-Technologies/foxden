import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GIVE_UP_MS, MAX_QUEUE, MAX_SERVER_ERRORS, createOutbox } from "./outbox.js";

/**
 * The bot's delivery queue: in order, one at a time, retried until the app
 * takes each event, and bounded in every direction that could hold a worker
 * or its memory forever.
 */

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

/** No jitter: random() = 0.5 puts every delay on its nominal value. */
const steady = () => 0.5;
const never = () => new Promise<number>(() => {});

/** A send that answers each body from its own script, then 200 forever. */
function scripted(script: Record<string, (number | "throw")[]>) {
  const sent: string[] = [];
  const send = vi.fn(async (body: string) => {
    sent.push(body);
    const next = script[body]?.shift();
    if (next === "throw") throw new Error("ECONNREFUSED");
    return next ?? 200;
  });
  return { send, sent };
}

describe("outbox delivery", () => {
  it("keeps emit order across a 503, holding later events until the head lands", async () => {
    const { send, sent } = scripted({ a: [503] });
    const box = createOutbox({ send, random: steady });
    box.push("a");
    box.push("b");
    box.push("c");
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).toEqual(["a"]);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(sent).toEqual(["a", "a", "b", "c"]);
    expect(box.stats()).toMatchObject({ delivered: 3, retried: 1, pending: 0 });
  });

  it("drops an event the app rejects with a 4xx and moves on", async () => {
    const { send, sent } = scripted({ a: [401] });
    const box = createOutbox({ send, random: steady });
    box.push("a");
    box.push("b");
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).toEqual(["a", "b"]);
    expect(box.stats()).toMatchObject({ rejected: 1, delivered: 1, retried: 0 });
  });

  it(`drops the head after ${MAX_SERVER_ERRORS} 5xx answers so it cannot stall the meeting`, async () => {
    const { send, sent } = scripted({ a: Array(20).fill(500) });
    const box = createOutbox({ send, random: steady });
    box.push("a");
    box.push("b");
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(sent.filter((b) => b === "a")).toHaveLength(MAX_SERVER_ERRORS);
    expect(sent.at(-1)).toBe("b");
    expect(box.stats()).toMatchObject({ exhausted: 1, delivered: 1, pending: 0 });
  });

  it("retries transport errors, 408 and 429 past the 5xx cap", async () => {
    const { send } = scripted({
      a: Array(10).fill("throw"),
      b: [408, 429, 429, 429, 429, 429, 429, 429, 429, 429],
    });
    const box = createOutbox({ send, random: steady });
    box.push("a");
    box.push("b");
    await vi.advanceTimersByTimeAsync(20 * 60_000);
    expect(box.stats()).toMatchObject({ delivered: 2, retried: 20, exhausted: 0, pending: 0 });
  });

  it("backs off from 1 s, doubling to a 30 s cap", async () => {
    const at: number[] = [];
    const box = createOutbox({
      send: async () => {
        at.push(Date.now());
        throw new Error("down");
      },
      random: steady,
    });
    box.push("a");
    await vi.advanceTimersByTimeAsync(91_000);
    const gaps = at.slice(1).map((t, i) => t - at[i]);
    expect(gaps).toEqual([1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000]);
  });

  it("jitters each delay by at most 20%", async () => {
    for (const [random, first] of [
      [() => 0, 800],
      [() => 1, 1_200],
    ] as const) {
      const at: number[] = [];
      const box = createOutbox({
        send: async () => {
          at.push(Date.now());
          return 503;
        },
        random,
      });
      box.push("a");
      await vi.advanceTimersByTimeAsync(first);
      expect(at[1] - at[0]).toBe(first);
      box.close();
      await vi.advanceTimersByTimeAsync(GIVE_UP_MS + 60_000);
    }
  });
});

describe("outbox give-up", () => {
  it("retries a down app for as long as the meeting runs", async () => {
    const box = createOutbox({
      send: async () => {
        throw new Error("down");
      },
      random: steady,
    });
    box.push("a");
    box.push("b");
    await vi.advanceTimersByTimeAsync(4 * 60 * 60_000);
    expect(box.stats()).toMatchObject({ pending: 2, abandoned: 0 });
  });

  it("drops what is left 15 minutes after close, and counts it", async () => {
    let last = 0;
    const box = createOutbox({
      send: async () => {
        last = Date.now();
        throw new Error("down");
      },
      random: steady,
    });
    box.push("a");
    box.push("b");
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    const closedAt = Date.now();
    box.close();
    await vi.advanceTimersByTimeAsync(GIVE_UP_MS - 1_000);
    expect(box.stats()).toMatchObject({ pending: 2, abandoned: 0 });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(box.stats()).toMatchObject({ pending: 0, abandoned: 2, delivered: 0 });
    expect(await box.drain(1)).toBe(true);
    // The backoff's last sleep ended on the deadline, and the head got that try.
    expect(last).toBe(closedAt + GIVE_UP_MS);
  });

  it("still gives a late event one attempt after the give-up has passed", async () => {
    const send = vi.fn(async () => 200);
    const box = createOutbox({ send, random: steady });
    box.close();
    await vi.advanceTimersByTimeAsync(GIVE_UP_MS * 2);
    box.push("late");
    await vi.advanceTimersByTimeAsync(0);
    expect(box.stats()).toMatchObject({ delivered: 1, abandoned: 0 });
  });
});

describe("outbox bounds", () => {
  it("drops new events at the cap but never a status event", async () => {
    const box = createOutbox({ send: never, random: steady });
    for (let i = 0; i < MAX_QUEUE; i++) box.push(`line ${i}`);
    box.push("one line too many");
    expect(box.stats()).toMatchObject({ pending: MAX_QUEUE, overflowed: 1 });
    box.push('{"type":"status","status":"done"}', true);
    expect(box.stats()).toMatchObject({ pending: MAX_QUEUE + 1, overflowed: 1 });
  });

  it("drains at once when empty", async () => {
    const box = createOutbox({ send: never, random: steady });
    expect(await box.drain(30_000)).toBe(true);
  });

  it("stops waiting at the drain bound when the app never answers", async () => {
    const box = createOutbox({ send: never, random: steady });
    box.push("a");
    const drained = box.drain(30_000);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await drained).toBe(false);
    expect(box.stats().pending).toBe(1);
  });

  it("resolves a drain the moment the queue empties", async () => {
    const { send } = scripted({ a: [503] });
    const box = createOutbox({ send, random: steady });
    box.push("a");
    const drained = box.drain(30_000);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await drained).toBe(true);
  });

  it("reports counts only, never an event body", async () => {
    const { send } = scripted({ secret: [401] });
    const box = createOutbox({ send, random: steady });
    box.push("secret");
    box.push('{"text":"the quarterly numbers are bad"}');
    await vi.advanceTimersByTimeAsync(0);
    const stats = box.stats();
    expect(Object.values(stats).every((v) => typeof v === "number")).toBe(true);
    expect(JSON.stringify(stats)).not.toMatch(/secret|quarterly/);
  });
});
