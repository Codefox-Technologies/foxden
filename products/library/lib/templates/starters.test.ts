import { describe, expect, it } from "vitest";
import type { DbOrTx } from "@/lib/db/client";
import { AUTHORED_CHANNELS, watchWhatTheyWrote } from "@/lib/watches/auto";
import { SEED_AUTHOR, seededVersion } from "./starters";

// What a fresh organisation starts with is not its first person's writing (the newcomer test: the
// Owner's Home said "Welcome back", listed the starters as theirs, and they watched every one).
describe("seededVersion: the starters and the Wiki's instructions", () => {
  it("names nobody here as their author, and says they came from Vulpes", () => {
    expect(seededVersion("usr_owner")).toEqual({ authorIds: [], channel: "import", imported: { by: "usr_owner", author: SEED_AUTHOR } });
  });

  it("is on a channel no watch follows, so its first person watches none of it", async () => {
    expect(AUTHORED_CHANNELS).not.toContain(seededVersion("usr_owner").channel);
    const untouched = new Proxy({}, { get: () => { throw new Error("no watch is looked up for an import"); } }) as DbOrTx;
    await expect(watchWhatTheyWrote(untouched, { organisationId: "org_1", pageId: "pge_1", ...seededVersion("usr_owner") })).resolves.toEqual([]);
  });
});
