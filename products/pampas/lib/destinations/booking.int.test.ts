import { beforeEach, describe, expect, it, vi } from "vitest";

/** A form that ends on picking a time: the booking link says who answered, and only when Fennec will know them. */
const SECRET = vi.hoisted(() => {
  const secret = "pampas-fennec-pair-secret-0123456789abcdef";
  Object.assign(process.env, { FENNEC_ORIGIN: "https://crm.example.test", FENNEC_WEBSITE_SECRET: secret, RECALL_ORIGIN: "https://meet.example.test" });
  return secret;
});
const { BOOKING_LINK_REF_PARAM } = await import("@codefox/shared/contracts/arctic-fennec.ts");
const { readResponseBookingRef } = await import("@codefox/shared/contracts/response-booking.ts");
const { bookingLinks } = await import("@codefox/shared/suite/app-messages.ts");
const { answers } = await import("@codefox/shared/suite/door.ts");
const { standInDoor } = await import("@codefox/shared/testing/suite-door.ts");
const { sql } = await import("@/lib/db/client");
const { publishForm } = await import("@/lib/forms/publish");
const { importDefinition } = await import("@/lib/forms/service");
const { createDraft } = await import("@/lib/responses/drafts");
const { submitDraft } = await import("@/lib/responses/submit");
const { resetDb } = await import("@/lib/test/db");
const { bookingChoices } = await import("./booking");
const { setFennecLeads } = await import("./service");

const LINK = "https://meet.example.test/b/ruth-intro";
const ruth = { type: "user", id: "usr_ruth" } as const;

async function form(redirectUrl: string, leads: "every" | "asked" | null) {
  const { formId } = await importDefinition(
    {
      schemaVersion: 1,
      pages: [{ id: "p1", title: "Talk to us" }],
      fields: [
        { id: "email", key: "email", type: "email", label: "Email", pageId: "p1" },
        { id: "phone", key: "phone", type: "phone", label: "Phone", pageId: "p1" },
      ],
      logic: [], variables: [], hiddenFields: [], screens: { thankYou: { title: "Thanks", redirectUrl } }, layout: "classic", theme: { density: "regular" }, settings: { locale: "en" },
    },
    { key: "talk", name: "Talk to us", dev: true },
  );
  await publishForm(formId, { type: "system" }, { retention: { responseDays: 365, fileDays: 365 } });
  if (leads) await setFennecLeads(ruth, formId, leads);
}
async function answer(given: Record<string, string>, hp?: string) {
  const draft = await createDraft({ formKey: "talk", hidden: {}, utm: {} });
  if ("error" in draft) throw new Error(draft.error);
  await sql`UPDATE responses SET started_at = started_at - interval '60 seconds' WHERE id = ${draft.responseId}`;
  const submit = async () => {
    const sent = await submitDraft(draft.resumeToken, { answers: given as never, hp }, { nowDate: "2026-12-22" });
    if (!sent.ok) throw new Error(sent.code);
    return new URL(sent.thankYou.redirectUrl!);
  };
  return { responseId: draft.responseId, submit };
}
const named = (url: URL) => readResponseBookingRef(url.searchParams.get(BOOKING_LINK_REF_PARAM), SECRET);

beforeEach(resetDb);

describe("where a finished form sends somebody", () => {
  it("names their response on a booking link, again when they press twice, and keeps none of it", async () => {
    await form(LINK, "every");
    const { responseId, submit } = await answer({ email: "ana@northwind.example" });
    const first = await submit();
    expect(`${first.origin}${first.pathname}`).toBe(LINK);
    expect(named(first)).toBe(responseId);
    expect((await submit()).href).toBe(first.href);
    const [row] = await sql`SELECT meta::text AS meta FROM responses WHERE id = ${responseId}`;
    expect(row!.meta).not.toContain("fnc.r.");
  });

  it("names nobody when no lead will be there: only when asked, no lead at all, no address, or held as spam", async () => {
    await form(LINK, "asked");
    expect((await (await answer({ email: "ana@northwind.example" })).submit()).href).toBe(LINK);
    await resetDb();
    await form(LINK, null);
    expect((await (await answer({ email: "ana@northwind.example" })).submit()).href).toBe(LINK);
    await resetDb();
    await form(LINK, "every");
    expect((await (await answer({ phone: "+442079460958" })).submit()).href).toBe(LINK);
    expect((await (await answer({ email: "ana@northwind.example" }, "a robot")).submit()).href).toBe(LINK);
  });

  it("attack: leaves every other address alone", async () => {
    await form("https://elsewhere.example/b/ruth-intro", "every");
    expect((await (await answer({ email: "ana@northwind.example" })).submit()).href).toBe("https://elsewhere.example/b/ruth-intro");
  });
});

describe("the booking links a form can end on", () => {
  const fennec = (state: "ready" | "calendar") =>
    standInDoor("fennec", SECRET, [answers(bookingLinks, () => ({ state, links: [{ url: LINK, title: "Intro", durationMin: 30 }, { url: "https://elsewhere.example/b/x", title: "Not ours", durationMin: 30 }] }))]);

  it("are the person's own in Meetings, while somebody could book with them", async () => {
    expect(await bookingChoices("ruth@example.test", fennec("ready"))).toEqual([{ url: LINK, title: "Intro", durationMin: 30 }]);
    expect(await bookingChoices("ruth@example.test", fennec("calendar"))).toEqual([]);
  });

  it("are none while Customers is down or too old", async () => {
    expect(await bookingChoices("ruth@example.test", (async () => { throw new Error("down"); }) as typeof fetch)).toEqual([]);
    expect(await bookingChoices("ruth@example.test", standInDoor("fennec", SECRET, []))).toEqual([]);
  });
});
