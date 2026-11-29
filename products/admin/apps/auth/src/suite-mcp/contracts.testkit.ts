import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * The products' committed MCP contracts, for the gateway's tests (`names.test.ts`, `workflows.test.ts`).
 * Test-only: nothing outside a `*.test.ts` imports it, and vitest does not collect it.
 */

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../../../../../..");

/** Each gateway prefix's `mcp-contract.json`, from the repository root. */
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
};

/** Pulse stays out of the public export: a product whose directory is not in this tree has no contract to read. */
export const inTree = (file: string) => existsSync(resolve(repo, file.split("/").slice(0, 2).join("/")));

export interface ContractEntry {
  params: string[];
  required: string[];
}

/** One product's committed contract, by tool name; empty when the product is not in this tree. */
export function contract(prefix: string): Record<string, ContractEntry> {
  const file = CONTRACTS[prefix];
  if (!file) throw new Error(`no contract file named for ${prefix}`);
  if (!inTree(file)) return {};
  return JSON.parse(readFileSync(resolve(repo, file), "utf8")) as Record<string, ContractEntry>;
}

/** One product's committed tool names. */
export const contractTools = (prefix: string): string[] => Object.keys(contract(prefix));
