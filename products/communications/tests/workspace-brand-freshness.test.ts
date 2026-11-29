import { describe, expect, it } from "vitest";
import { createWorkspaceProfileRuntime } from "@codefox/shared/contracts/workspace-profile.ts";
import { WORKSPACE_REFRESH_MS } from "@/lib/org";

// Soft-launch test: a brand change in Admin reached the widget in 63 to 66 s. The reader answers from memory and
// refreshes behind the caller, so a change lands in Culpeo's interval plus one widget load; this holds that under a minute.
describe("a company brand change reaching the widget", () => {
  it("shows on a widget load within a minute of the change, at two Admin reads a minute", async () => {
    const start = 1_000_000;
    let clock = start;
    let accent = "#112233";
    let reads = 0;
    const runtime = createWorkspaceProfileRuntime({
      app: "communications",
      config: () => ({ origin: "https://admin.test", secret: "s".repeat(32) }),
      refreshIntervalMs: WORKSPACE_REFRESH_MS,
      now: () => clock,
      logger: { warn: () => {} },
      fetchImpl: (async () => {
        reads++;
        return Response.json({ v: 1, name: "Acme", domain: "acme.test", brand: { accent, logoUrl: null, paper: null, supportEmail: null } });
      }) as typeof fetch,
    });
    await runtime.current();
    expect(runtime.peek()?.brand?.accent).toBe("#112233");

    // Admin saves a new accent right after Culpeo read; the widget is reloaded every 3 s from then on.
    accent = "#445566";
    let seenAt: number | null = null;
    for (clock = start + 3_000; clock <= start + 120_000 && seenAt === null; clock += 3_000) {
      if (runtime.peek()?.brand?.accent === "#445566") seenAt = clock - start;
      await new Promise(resolve => setTimeout(resolve, 0));
    }
    expect(seenAt).not.toBeNull();
    expect(seenAt!).toBeLessThan(60_000);
    // Not hammering Admin: one read per interval, not one per load.
    expect(reads).toBeLessThanOrEqual(1 + Math.ceil(seenAt! / WORKSPACE_REFRESH_MS));
  });
});
