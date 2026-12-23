import { beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { db, sql } from "@/lib/db/client";
import { deliveries, destinations } from "@/lib/db/schema";
import { publishForm } from "@/lib/forms/publish";
import { importDefinition } from "@/lib/forms/service";
import { createDraft } from "@/lib/responses/drafts";
import { submitDraft } from "@/lib/responses/submit";
import { resetDb } from "@/lib/test/db";

const fennec = vi.hoisted(() => ({ posts: [] as string[], status: 202 }));
vi.mock("./pairing", () => ({
  getPairing: async () => ({ baseUrl: "https://crm.example.test", secretEnc: "sealed" }),
  markPairingOk: async () => {},
}));
vi.mock("@/lib/crypto/secretbox", async (original) => ({ ...(await original<object>()), decryptSecret: () => "a-pairing-secret-of-some-length" }));
vi.mock("./outbound", async (original) => ({
  ...(await original<object>()),
  resolveOutboundUrl: async () => [{ address: "203.0.113.7", family: 4 }],
  pinnedPost: async ({ body }: { body: string }) => {
    fennec.posts.push(body);
    return { status: fennec.status, headers: {}, body: "" };
  },
}));

import { leadsState, makeLead } from "./leads";
import { setFennecLeads, updateDestination } from "./service";

/** A response becomes a lead once, when a person asks or by itself, and never when it must not. */
const ruth = { type: "user", id: "usr_ruth" } as const;
const FORM = {
  schemaVersion: 1,
  pages: [{ id: "p1", title: "Call me" }],
  fields: [
    { id: "name", key: "name", type: "short_text", label: "Your name", pageId: "p1", required: true },
    { id: "phone", key: "phone", type: "phone", label: "Phone", pageId: "p1" },
  ],
  logic: [], variables: [], hiddenFields: [], screens: { thankYou: { title: "Thanks" } }, layout: "classic", theme: { density: "regular" }, settings: { locale: "en" },
};

async function form() {
  const { formId } = await importDefinition(FORM, { key: "callback", name: "Call me", dev: true });
  await publishForm(formId, { type: "system" }, { retention: { responseDays: 365, fileDays: 365 } });
  return formId;
}
async function answer(answers: Record<string, string>, opts: { hp?: string } = {}) {
  const draft = await createDraft({ formKey: "callback", hidden: {}, utm: {} });
  if ("error" in draft) throw new Error(draft.error);
  await sql`UPDATE responses SET started_at = started_at - interval '60 seconds' WHERE id = ${draft.responseId}`;
  const sent = await submitDraft(draft.resumeToken, { answers: answers as never, hp: opts.hp }, { nowDate: "2026-12-22" });
  if (!sent.ok) throw new Error(sent.code);
  return sent.responseId;
}

beforeEach(async () => {
  fennec.posts = [];
  fennec.status = 202;
  await resetDb();
});

describe("a response as a lead", () => {
  it("is made once from a phone number alone, however many people press, and names its response", async () => {
    const formId = await form();
    const responseId = await answer({ name: "Ivo Santini", phone: "+14155550123" });
    const pressed = await Promise.all([makeLead(ruth, formId, responseId), makeLead(ruth, formId, responseId)]);
    expect(pressed.every((p) => "ok" in p)).toBe(true);
    expect(await makeLead(ruth, formId, responseId)).toEqual({ ok: true, already: true });
    expect(await db.select().from(deliveries).where(eq(deliveries.responseId, responseId))).toHaveLength(1);
    expect(await db.select().from(destinations)).toHaveLength(1);
    expect(new Set(fennec.posts).size).toBe(1);
    const lead = JSON.parse(fennec.posts[0]!);
    expect(lead).toMatchObject({ name: "Ivo Santini", phone: "+14155550123", pampasResponseId: responseId });
    expect(lead).not.toHaveProperty("email");
  });

  it("asking for one does not send the next by itself; saying so does, and an edit of the mapping changes neither", async () => {
    const formId = await form();
    await makeLead(ruth, formId, await answer({ name: "Ivo", phone: "+14155550123" }));
    const [dest] = await db.select().from(destinations);
    expect(await updateDestination(ruth, formId, dest!.id, { type: "fennec", mapping: { phone: "phone" } })).toEqual({ ok: true });
    const next = await answer({ name: "Ada", phone: "+14155550124" });
    expect(await db.select().from(deliveries).where(eq(deliveries.responseId, next))).toHaveLength(0);
    expect(await setFennecLeads(ruth, formId, "every")).toEqual({ ok: true });
    expect(await leadsState(formId, FORM as never)).toBe("every");
    const after = await answer({ name: "Bea", phone: "+14155550125" });
    expect(await db.select().from(deliveries).where(eq(deliveries.responseId, after))).toHaveLength(1);
  });

  it("refuses suspected spam and a person nobody can reach, and says why Fennec did not take one", async () => {
    const formId = await form();
    expect(await makeLead(ruth, formId, await answer({ name: "Bot", phone: "+14155550126" }, { hp: "x" }))).toEqual({ error: "lead_held" });
    expect(await makeLead(ruth, formId, await answer({ name: "Nobody" }))).toEqual({ error: "lead_no_contact" });
    expect(fennec.posts).toHaveLength(0);
    fennec.status = 401;
    expect(await makeLead(ruth, formId, await answer({ name: "Ivo", phone: "+14155550127" }))).toEqual({
      error: "lead_not_delivered",
      reason: "The Customers app refused it: the secret the two share does not match. It is tried again by itself.",
    });
  });
});
