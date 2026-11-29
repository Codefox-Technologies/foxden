/**
 * `confirmGate`: the confirm-or-`--yes` gate restore, restart, domain and email
 * share. Each command's own tests pin its exact refusal; these pin the gate's
 * three answers and the refusal's shape once.
 */
import "../support/pin-terminal.ts";
import { describe, expect, test } from "bun:test";
import { confirmGate, scriptedAsk } from "../../src/term/ask.ts";
import { resolveCapabilities } from "../../src/term/capabilities.ts";
import { captured } from "../support/ops-box.ts";

const caps = resolveCapabilities({ argv: [], env: {}, isTTY: false });
const base = { question: "Do it?", declined: "foxden x: cancelled.", json: false, caps, refusal: "foxden x: this would do it" };

describe("confirmGate", () => {
  test("yes goes, asking the question once", async () => {
    const ask = scriptedAsk([true]);
    expect(await confirmGate({ ...base, canAsk: true, ask })).toBe("go");
    expect(ask.asked).toEqual([{ kind: "confirm", message: "Do it?" }]);
  });

  test("no says the declined line and exits 0; cancel exits 130", async () => {
    const no = await captured(() => confirmGate({ ...base, canAsk: true, ask: scriptedAsk([false]) }));
    expect(no.value).toBe(0);
    expect(no.err).toBe("foxden x: cancelled.\n");
    expect(await confirmGate({ ...base, canAsk: true, ask: scriptedAsk([Symbol("cancel")]) })).toBe(130);
  });

  test("nothing to ask refuses with code 2, the --yes hint, any extra hints and needsConfirmation first", async () => {
    const r = await captured(() =>
      confirmGate({ ...base, json: true, canAsk: false, ask: scriptedAsk([]), hints: ["  → foxden x --dry-run   look first"], extra: { plan: 1 } }),
    );
    expect(r.value).toBe(2);
    const message =
      "foxden x: this would do it, and nothing here can confirm it.\n" +
      "  → re-run with --yes to confirm, or run it on a terminal that can ask\n" +
      "  → foxden x --dry-run   look first";
    expect(r.err).toBe(`${message}\n`);
    expect(r.out).toBe(
      `${JSON.stringify({
        v: 1,
        ok: false,
        error: message,
        hints: ["re-run with --yes to confirm, or run it on a terminal that can ask", "foxden x --dry-run   look first"],
        needsConfirmation: true,
        plan: 1,
      })}\n`,
    );
  });

  test("a command's own refusal closure gets the message and options", async () => {
    const seen: unknown[] = [];
    const code = await confirmGate({
      ...base,
      canAsk: false,
      ask: scriptedAsk([]),
      role: "error",
      fail: (message, opts) => {
        seen.push(message, opts);
        return 7;
      },
    });
    expect(code).toBe(7);
    expect(seen[1]).toEqual({ role: "error", extra: { needsConfirmation: true }, code: 2 });
  });
});
