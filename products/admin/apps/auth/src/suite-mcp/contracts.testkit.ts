import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Test-only, for `names.test.ts`; vitest does not collect it. */

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../../../../../..");

export const CONTRACTS: Record<string, string> = {
  arctic: "products/arctic/lib/mcp-contract.json",
  fennec: "products/crm/src/mcp/mcp-contract.json",
  corsac: "products/corsac/lib/mcp/mcp-contract.json",
  pampas: "products/pampas/lib/mcp/mcp-contract.json",
  cape: "products/cape/lib/mcp/mcp-contract.json",
  pulse: "products/pulse/apps/api/src/mcp/mcp-contract.json",
  admin: "products/admin/apps/auth/src/mcp/mcp-contract.json",
  culpeo: "products/communications/lib/mcp/mcp-contract.json",
  library: "products/library/lib/mcp/mcp-contract.json",
  sechura: "products/sechura/lib/mcp/mcp-contract.json",
  growth: "products/growth/lib/mcp/mcp-contract.json",
};

/** A product whose directory is not in this tree has no contract to read. */
export const inTree = (file: string) => existsSync(resolve(repo, file.split("/").slice(0, 2).join("/")));

interface ContractEntry {
  params: string[];
  required: string[];
}

/** Empty when the product is not in this tree. */
export function contract(prefix: string): Record<string, ContractEntry> {
  const file = CONTRACTS[prefix];
  if (!file) throw new Error(`no contract file named for ${prefix}`);
  if (!inTree(file)) return {};
  return JSON.parse(readFileSync(resolve(repo, file), "utf8")) as Record<string, ContractEntry>;
}
