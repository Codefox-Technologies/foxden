// Writes the n8n node's and the Zapier kit's files from the event catalogue. Run from products/growth after a
// catalogue change:
// npx tsx --tsconfig tsconfig.json scripts/gen-n8n-events.ts
// A new event means a new minor version of the node.
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { kitFiles } from "@/lib/outgoing-events/kits";

const root = resolve(fileURLToPath(new URL("../../../", import.meta.url)));
for (const [path, text] of Object.entries(kitFiles())) {
  writeFileSync(resolve(root, path), text);
  console.log(`wrote ${path}`);
}
