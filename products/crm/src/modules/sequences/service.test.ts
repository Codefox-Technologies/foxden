import { afterEach, describe, expect, it } from "vitest";
import type { LlmClient } from "@codefox/shared/ai/index.ts";
import type { DbOrTx } from "@/db/client";
import { tickSequences } from "./service";
import { generateTeamNarrative } from "@/modules/insights/service";
import { predictDeal } from "@/modules/predictions/service";

/**
 * A module that is switched off stops doing things, not just stops being
 * visible.
 *
 * `DISABLED_MODULES` was honoured in five places, none of them the worker. The
 * one that mattered: `sequence.tick` runs every ten minutes, and `tickSequences`
 * advances every active enrolment and sends the next step through Resend. The
 * *enrol* half was already gated, which is exactly why nobody noticed — no new
 * enrolment could start, while every enrolment that existed when the client
 * switched the module off kept mailing their customers. `/sequences` 404s once
 * the module is off, so there was no screen left on which to see it happening.
 *
 * Each of these three reaches for the database (or a paid LLM call) as its next
 * statement, so a database that throws on contact is a sufficient witness that
 * the guard came first.
 */
const explodes = new Proxy(
  {},
  {
    get() {
      throw new Error("the guard did not fire — this module reached the database");
    },
  },
) as DbOrTx;

/**
 * A gateway that is present and would cost money. It has to be passed in: the
 * real default is a parameter default, so it is built before the function body
 * runs and calls `env()`, which needs a database URL this unit context has no
 * reason to carry.
 */
const paidClient = {
  configured: true,
  provider: "test",
  complete: () => {
    throw new Error("the guard did not fire — this module called the LLM gateway");
  },
  completeDetailed: () => {
    throw new Error("the guard did not fire — this module called the LLM gateway");
  },
} as unknown as LlmClient;

const saved = process.env.DISABLED_MODULES;
afterEach(() => {
  if (saved === undefined) delete process.env.DISABLED_MODULES;
  else process.env.DISABLED_MODULES = saved;
});

describe("a switched-off module does no background work", () => {
  it("sequences: the tick advances nothing, sends nothing, and stops what was live", async () => {
    process.env.DISABLED_MODULES = "sequences";
    // `tickSequences` does one write when the module is off and nothing else,
    // so the fake is an update recorder rather than the explosive proxy: what
    // is being asserted is that it stops the enrolments instead of leaving
    // them to fire in a burst when the module comes back.
    const updates: Array<Record<string, unknown>> = [];
    const stopper = {
      update: () => ({ set: (values: Record<string, unknown>) => ({ where: () => { updates.push(values); return Promise.resolve(); } }) }),
      select: () => {
        throw new Error("the guard did not fire — the tick read due enrolments");
      },
    } as unknown as DbOrTx;
    await expect(tickSequences(stopper)).resolves.toBe(0);
    expect(updates).toEqual([{ status: "stopped", stopReason: "module_off", nextRunAt: null }]);
  });

  it("insights: no deal prediction is bought", async () => {
    process.env.DISABLED_MODULES = "insights";
    await expect(predictDeal(explodes, "dl_whatever", paidClient)).resolves.toEqual({
      skipped: "module_off",
    });
  });

  it("insights: no nightly narrative is bought", async () => {
    process.env.DISABLED_MODULES = "insights";
    await expect(generateTeamNarrative(explodes, "2026-09-15", paidClient)).resolves.toEqual({
      skipped: "module_off",
    });
  });

  it("control: with nothing switched off, each one gets as far as the database", async () => {
    delete process.env.DISABLED_MODULES;
    await expect(tickSequences(explodes)).rejects.toThrow(/reached the database/);
    await expect(predictDeal(explodes, "dl_whatever", paidClient)).rejects.toThrow(
      /reached the database/,
    );
    await expect(generateTeamNarrative(explodes, "2026-09-15", paidClient)).rejects.toThrow(
      /reached the database/,
    );
  });
});

/**
 * No gateway is insights switched off by circumstance rather than by a line in
 * `DISABLED_MODULES`: no prediction can be bought, so no deal should be read to
 * buy one with.
 */
describe("insights with no LLM gateway", () => {
  it("reads no deal for a prediction nobody can make", async () => {
    delete process.env.DISABLED_MODULES;
    const noGateway = { ...paidClient, configured: false } as LlmClient;
    await expect(predictDeal(explodes, "dl_whatever", noGateway)).resolves.toEqual({
      skipped: "gateway_unconfigured",
    });
  });
});
