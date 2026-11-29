// Sync the shared app registry's hues from the brand tokens.
//
// For each product in tokens/products.json that carries an accent, rewrites
// the `color` on its SUITE_APPS entry in packages/shared/src/apps/registry.ts
// to the accent's light value, and adds the generated marker above SUITE_APPS
// if absent. Registry entries with no products.json counterpart (e.g.
// `management`) are left untouched on purpose — their renames land via their
// own migration plans, not this script.
//
// Idempotent: running it twice changes nothing.
import { readFileSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const products = JSON.parse(
  readFileSync(join(root, "tokens/products.json"), "utf8"),
);
const regPath = join(root, "../shared/src/apps/registry.ts");
let src = readFileSync(regPath, "utf8");

const marker =
  "/* hues @generated-from @codefox/brand -- do not edit hues by hand:" +
  " edit tokens/products.json, then `npm run sync-registry` in packages/brand */";
if (!src.includes("@generated-from @codefox/brand")) {
  src = src.replace(/^export const SUITE_APPS/m, `${marker}\nexport const SUITE_APPS`);
}

for (const p of products.filter((p) => p.accent && !p.dormant)) {
  // A SUITE_APPS entry is a flat object literal, so [^{}]* stays inside it.
  const entry = new RegExp(`\\{[^{}]*\\bid: "${p.id}"[^{}]*\\}`).exec(src);
  if (!entry || !/color: "#[0-9A-Fa-f]{6}"/.test(entry[0])) {
    console.warn(`registry: no entry with a color for ${p.id}, skipped`);
    continue;
  }
  const updated = entry[0].replace(
    /color: "#[0-9A-Fa-f]{6}"/,
    `color: "${p.accent.light.toUpperCase()}"`,
  );
  src = src.slice(0, entry.index) + updated + src.slice(entry.index + entry[0].length);
}

writeFileSync(regPath, src);
console.log("registry synced");
