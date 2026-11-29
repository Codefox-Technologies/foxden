import { describe, expect, it, vi } from "vitest";

// service.ts imports @/lib/db/client, which parses env at import time. No row below reaches the database.
vi.hoisted(() => {
  process.env.DATABASE_URL = "postgres://test:test@localhost:5432/test";
  process.env.APP_SECRET = "recipient-service-unit-test-secret-32";
  process.env.BASE_URL = "https://forms.example.test";
  process.env.ORG_NAME = "Pampas Test";
  process.env.EMAIL_BACKEND = "none";
});

import { addRecipients, parseRecipientLines } from "./service";

const ACTOR = { type: "user", id: "usr_test" } as const;
const OPTS = { authMode: "link", singleUse: false } as const;

describe("an address longer than 254 characters is refused", () => {
  const long = "a".repeat(288) + "@example.com";

  it("in a pasted list", () => {
    const parsed = parseRecipientLines(`${long}\nok@example.com`);
    expect(long.length).toBeGreaterThan(254);
    expect(parsed.rows).toEqual([{ email: "ok@example.com" }]);
    expect(parsed.invalid).toEqual([long]);
  });

  it("in a batch, without reaching the database", async () => {
    await expect(addRecipients("frm_test", ACTOR, [{ email: long }], OPTS)).resolves.toEqual({ created: 0, invalid: 1, duplicates: 0 });
  });

  it("quickly, however long it is", async () => {
    const huge = "a@" + ".".repeat(100_000) + "@";
    const started = performance.now();
    expect(parseRecipientLines(huge).invalid).toHaveLength(1);
    await expect(addRecipients("frm_test", ACTOR, [{ email: huge }], OPTS)).resolves.toMatchObject({ created: 0, invalid: 1 });
    expect(performance.now() - started).toBeLessThan(100);
  });
});
