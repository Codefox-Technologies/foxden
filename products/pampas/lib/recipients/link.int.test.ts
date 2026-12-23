import { FormDefinitionSchema } from "@codefoxai/pampas-core";
import { eq } from "drizzle-orm";
import { expect, it } from "vitest";
import { env } from "@/lib/config/env";
import { db } from "@/lib/db/client";
import { forms } from "@/lib/db/schema";
import { clearLinkTemplate } from "@/lib/forms/share-settings";
import { newId } from "@/lib/ids";
import { linkTemplateOf, recipientLinkFor } from "./service";

const form = (respondentLinkTemplate: string | undefined, ...allowedOrigins: string[]) => ({ settings: { respondentLinkTemplate }, allowedOrigins });
const hosted = () => `${env().FORMS_ORIGIN}/r/tok`;

it("sends a personal link to the form's own site only where its stored address is https, has {token} and is allowed", () => {
  const own = "https://client.example/intake/{token}";
  expect(recipientLinkFor(form(own, "https://client.example"), "tok")).toBe("https://client.example/intake/tok");
  for (const refused of [form(own), form(own, "https://other.example"), form("http://client.example/{token}", "http://client.example"), form("https://client.example/intake", "https://client.example"), form("not a url {token}", "https://client.example")]) {
    expect(recipientLinkFor(refused, "tok")).toBe(hosted());
    expect(linkTemplateOf(refused)?.used).toBe(false);
  }
  expect(recipientLinkFor(form(undefined, "https://client.example"), "tok")).toBe(hosted());
  expect(linkTemplateOf(form(undefined))).toBeNull();
});

it("clearing the stored address keeps the form's other settings", async () => {
  const id = newId("frm");
  await db.insert(forms).values({ id, key: `link_${id.slice(-6).toLowerCase()}`, name: "Intake", workingDefinition: FormDefinitionSchema.parse({ schemaVersion: 1, pages: [{ id: "p1" }], fields: [], screens: { thankYou: {} } }), settings: { respondentLinkTemplate: "https://client.example/{token}", aiEnabled: false } });
  expect(await clearLinkTemplate(id, { type: "system" })).toBe("saved");
  const [row] = await db.select({ settings: forms.settings }).from(forms).where(eq(forms.id, id));
  expect(row!.settings).toEqual({ aiEnabled: false });
});
