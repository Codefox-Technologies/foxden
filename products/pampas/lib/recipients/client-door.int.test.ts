/**
 * The forms waiting for somebody at a client. The attacks: an address the form was not sent to, a form that is closed,
 * withdrawn or filled in already, and an app other than Library asking.
 */
import { FormDefinitionSchema } from "@codefoxai/pampas-core";
import { eq } from "drizzle-orm";
import { expect, it, vi } from "vitest";
import { askerOf } from "@codefox/shared/testing/suite-door.ts";

const SECRET = vi.hoisted(() => {
  process.env.LIBRARY_ORIGIN = "https://library.test.invalid";
  return (process.env.LIBRARY_FILES_SECRET = "pampas-library-files-secret-0123456789abcdef");
});
const { doorHolds, doorOpen } = await import("@codefox/shared/suite/client-door-messages.ts");
const { db } = await import("@/lib/db/client");
const { forms, formVersions, recipients, responses } = await import("@/lib/db/schema");
const { newId } = await import("@/lib/ids");
const { loadRecipientByToken } = await import("@/lib/responses/drafts");
const { POST } = await import("@/app/api/suite/call/route");
const ask = askerOf(POST, "pampas", { library: SECRET, growth: SECRET });

const tag = newId("frm").toLowerCase().replace(/[^a-z0-9]/g, "");
const mona = `mona.${tag}@santini.test`;
const definition = FormDefinitionSchema.parse({ schemaVersion: 1, pages: [{ id: "p1" }], fields: [], screens: { thankYou: {} } });
async function sent(name: string, form: Partial<typeof forms.$inferInsert> = {}, to: Partial<typeof recipients.$inferInsert> = {}) {
  const [formId, versionId, id] = [newId("frm"), newId("fmv" as never), newId("rcp")];
  await db.insert(forms).values({ id: formId, key: `door_${formId.slice(-8).toLowerCase()}`, name, workingDefinition: definition });
  await db.insert(formVersions).values({ id: versionId, formId, number: 1, definition });
  await db.update(forms).set({ status: "published", publishedVersionId: versionId, ...form }).where(eq(forms.id, formId));
  const { hashToken } = await import("@/lib/responses/tokens");
  const { deriveRecipientToken } = await import("./tokens");
  await db.insert(recipients).values({ id, formId, email: mona.toUpperCase(), name: "Mona", tokenHash: hashToken(deriveRecipientToken(id)), status: "sent", ...to });
  return { id, formId, versionId };
}
const who = { email: mona, companyIds: ["cmp_1"] };

it("lists what was sent to them and is not filled in, and leads each to their own link", async () => {
  const intake = await sent("Site survey");
  const begun = await sent("Access times", {}, { status: "started" });
  await sent("Never sent", {}, { status: "created" });
  await sent("Closed", { status: "closed" });
  await sent("Too late", {}, { expiresAt: new Date(Date.now() - 1000) });
  await sent("Withdrawn", {}, { deletedAt: new Date() });
  const done = await sent("Filled in", {}, { status: "submitted" });
  const answered = await sent("Answered, status behind");
  await db.insert(responses).values({ id: newId("rsp"), formId: answered.formId, versionId: answered.versionId, recipientId: answered.id, status: "submitted", resumeTokenHash: `h_${answered.id}` });
  const pias = await sent("Pia's", {}, { email: `pia.${tag}@santini.test` });
  expect(await ask("library", doorHolds, who)).toEqual({ ok: true, data: { waiting: [{ id: intake.id, title: "Site survey", detail: null, act: "fill" }, { id: begun.id, title: "Access times", detail: "Started, not sent", act: "fill" }], shared: [] } });
  const said = await ask("library", doorOpen, { ...who, what: "waiting", id: intake.id });
  if (!said.ok || said.data.state !== "open") throw new Error(JSON.stringify(said));
  expect((await loadRecipientByToken(new URL(said.data.url).pathname.split("/").at(-1)!))?.recipient.id).toBe(intake.id);
  for (const id of [done.id, answered.id, pias.id, "rcp_none"]) expect(await ask("library", doorOpen, { ...who, what: "waiting", id })).toMatchObject({ data: { state: "gone" } });
});

it("answers Library alone", async () => {
  expect(await ask("growth", doorHolds, who)).toMatchObject({ ok: false });
});
