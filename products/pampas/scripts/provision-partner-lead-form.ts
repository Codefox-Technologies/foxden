#!/usr/bin/env tsx
// usage: DATABASE_URL=… tsx scripts/provision-partner-lead-form.ts --portal-origin https://crm.codefox.ai [--update-definition] [--apply]
//
// Stands up the partner referral form a Fennec portal embeds (Fennec Phase 3).
// A dry run (the default) prints what it would do and changes nothing; the
// steps, and why each is safe to repeat, are in lib/forms/partner-lead-provision.ts.
// --update-definition also brings an EXISTING form, and its Fennec mapping, to
// the code's definition and republishes it; the dry run lists each change first.
import { sql } from "@/lib/db/client";
import { PARTNER_LEAD_FORM_KEY } from "@/lib/forms/partner-lead";
import { provisionPartnerLeadForm } from "@/lib/forms/partner-lead-provision";

// Not top-level await: this .ts is CommonJS to tsx (see scripts/import-form.ts).
async function main() {
  const args = process.argv.slice(2);
  const at = args.indexOf("--portal-origin");
  const origin = at >= 0 ? args[at + 1] : undefined;
  if (!origin) {
    console.error("usage: provision-partner-lead-form.ts --portal-origin https://crm.example.com [--update-definition] [--apply]");
    process.exit(2);
  }
  const apply = args.includes("--apply");
  const updateDefinition = args.includes("--update-definition");
  const result = await provisionPartnerLeadForm({ portalOrigin: origin, apply, updateDefinition, dev: process.env.NODE_ENV === "development" });
  console.log(`${apply ? "Provisioned" : "Dry run:"} ${PARTNER_LEAD_FORM_KEY} for ${origin}`);
  for (const s of result.steps) {
    console.log(`  ${s.already ? "ok     " : apply ? "done   " : "would  "} ${s.step.padEnd(12)} ${s.detail}`);
    for (const line of s.changes ?? []) console.log(`  ${" ".repeat(20)} ${line}`);
  }
  if (result.blocked) console.error(`  BLOCKED ${result.blocked}`);
  else if (apply) console.log(`On Fennec, set partner_lead_form to ${PARTNER_LEAD_FORM_KEY} to show the portal's Upload a lead page.`);
  else console.log(`Nothing was changed. Run again with --apply${updateDefinition ? " (and --update-definition)" : ""}.`);
  await sql.end();
  if (result.blocked) process.exit(1);
}

main().catch(async (err) => {
  console.error(err instanceof Error ? err.message : err);
  await sql.end().catch(() => {});
  process.exit(1);
});
