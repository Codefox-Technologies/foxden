#!/usr/bin/env tsx
// usage: DATABASE_URL=… tsx scripts/import-form.ts <file.json> <key> "<name>" [--publish] [--test-mode] [--samples]
import { readFileSync } from "node:fs";
import { importDefinition } from "@/lib/forms/service";
import { publishForm } from "@/lib/forms/publish";
import { sql } from "@/lib/db/client";
import { loadSampleResponses, readSampleResponses } from "./load-samples";

// Wrapped in an async fn rather than top-level await: package.json has no
// "type": "module", so Node/tsx treat this .ts file as CommonJS, which
// esbuild rejects for top-level await (see lib/jobs/worker.ts for the same
// convention).
async function main() {
  const [file, key, name, ...flags] = process.argv.slice(2);
  if (!file || !key || !name) { console.error("usage: import-form.ts <file.json> <key> <name> [--publish] [--test-mode] [--samples]"); process.exit(2); }
  const withSamples = flags.includes("--samples");
  if (withSamples && !flags.includes("--publish")) { console.error("--samples requires --publish"); process.exit(2); }
  // Preflight the sidecar before creating the form so a missing sample file
  // cannot leave behind an imported or published form.
  const samples = withSamples ? await readSampleResponses(file) : null;
  const input = JSON.parse(readFileSync(file, "utf8"));
  const { formId, stripped } = await importDefinition(input, { key, name, testMode: flags.includes("--test-mode") || withSamples, dev: process.env.NODE_ENV === "development" });
  if (stripped.length) console.warn("stripped keys:", stripped.join(", "));
  console.log(`imported ${key} → ${formId}`);
  // Explicit retention choice (§7, ruling 5): script publishes state 365/365
  // outright — publishForm demands a choice and defaults nothing silently.
  if (flags.includes("--publish")) { const v = await publishForm(formId, { type: "system" }, { retention: { responseDays: 365, fileDays: 365 } }); console.log(`published v${v.number} (${v.versionId})`); }
  if (samples) {
    const result = await loadSampleResponses(key, samples);
    console.log(`loaded ${result.loaded} sample responses`);
  }
  await sql.end();
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
