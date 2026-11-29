import { describe, expect, it } from "vitest";

// Set before the module under test is imported: `env()` validates the whole
// schema on first read and caches it.
process.env.DATABASE_URL ??= "postgres://test:test@localhost:5432/test";
process.env.APP_SECRET ??= "test-secret-0123456789abcdef0123456789abcdef";
process.env.PAMPAS_ORIGIN = "https://forms.example.test";

const { partnerFormRefusal } = await import("./intake");

/** A Pampas that answers one form key with these hidden fields, and 404 for any other. */
const pampas = (hiddenFields: string[]) => {
  const asked: string[] = [];
  const fetcher = (async (url: string) => {
    asked.push(url);
    return url.endsWith("/api/public/forms/partner-lead")
      ? Response.json({ key: "partner-lead", definition: { fields: [], hiddenFields } })
      : Response.json({ error: "form_not_found" }, { status: 404 });
  }) as unknown as typeof fetch;
  return { fetcher, asked };
};

describe("the partner referral form a key names", () => {
  it("is taken when Pampas' form carries the hidden submission_token field", async () => {
    const p = pampas(["submission_token"]);
    expect(await partnerFormRefusal("partner-lead", p.fetcher)).toBeNull();
    expect(p.asked).toEqual(["https://forms.example.test/api/public/forms/partner-lead"]);
  });

  it("is refused when the form has no submission_token, since no partner would be credited", async () => {
    expect(await partnerFormRefusal("partner-lead", pampas(["utm_source"]).fetcher)).toMatch(/no hidden submission_token field/);
  });

  it("is refused when Pampas has no published form by that key", async () => {
    expect(await partnerFormRefusal("contact-us", pampas([]).fetcher)).toMatch(/no published form "contact-us"/);
  });

  it("saves as before when Pampas cannot be reached, and asks nothing for a blank key", async () => {
    const down = (async () => {
      throw new Error("ECONNREFUSED");
    }) as unknown as typeof fetch;
    expect(await partnerFormRefusal("partner-lead", down)).toBeNull();
    const p = pampas([]);
    expect(await partnerFormRefusal("", p.fetcher)).toBeNull();
    expect(p.asked).toEqual([]);
  });
});
