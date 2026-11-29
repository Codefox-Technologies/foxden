#!/usr/bin/env tsx
// usage: DATABASE_URL=… NODE_ENV=development tsx scripts/dev-seed.ts
// Idempotent: seeds the contact template (published) under key "contact" and
// a test-mode copy under key "contact-test", skipping any key that already exists.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { and, eq } from "drizzle-orm";
import { db, sql } from "@/lib/db/client";
import { destinations, forms } from "@/lib/db/schema";
import { importDefinition } from "@/lib/forms/service";
import { publishForm } from "@/lib/forms/publish";
import { newId } from "@/lib/ids";

const templatePath = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "templates", "contact.json");
const contact = JSON.parse(readFileSync(templatePath, "utf8"));

async function seed(key: string, name: string, testMode: boolean): Promise<string> {
  const [existing] = await db.select().from(forms).where(eq(forms.key, key)).limit(1);
  if (existing) { console.log(`skip ${key} (already exists)`); return existing.id; }
  const { formId } = await importDefinition(contact, { key, name, testMode, dev: process.env.NODE_ENV === "development" });
  // Explicit retention choice (§7, ruling 5): the seed states 365/365 outright —
  // publishForm demands a choice and defaults nothing silently.
  const v = await publishForm(formId, { type: "system" }, { retention: { responseDays: 365, fileDays: 365 } });
  console.log(`seeded ${key} → ${formId} (v${v.number})`);
  return formId;
}

async function seedEmailNotify(formId: string): Promise<void> {
  const [existing] = await db.select().from(destinations).where(and(eq(destinations.formId, formId), eq(destinations.type, "email_notify"))).limit(1);
  if (existing) { console.log(`skip email_notify destination (already exists)`); return; }
  await db.insert(destinations).values({
    id: newId("dst"),
    formId,
    type: "email_notify",
    config: { type: "email_notify", to: [process.env.SEED_NOTIFY_TO ?? "hello@codefox.ai"], subject: "@{field.name|New enquiry}" },
  });
  console.log(`seeded email_notify destination for ${formId}`);
}

// Wrapped in an async fn rather than top-level await: package.json has no
// "type": "module", so Node/tsx treat this .ts file as CommonJS, which
// esbuild rejects for top-level await (see lib/jobs/worker.ts for the same
// convention).
async function main() {
  const contactFormId = await seed("contact", "Contact", false);
  await seedEmailNotify(contactFormId);
  await seed("contact-test", "Contact (test mode)", true);
  await sql.end();
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
