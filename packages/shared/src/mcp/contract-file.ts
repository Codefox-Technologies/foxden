/**
 * The file half of the tool contract (`contract.ts`), for each product's
 * contract test: read the committed `mcp-contract.json`, diff the live tool
 * list against it, and re-record it when asked and nothing breaks.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import {
  contractBreaks,
  contractGaps,
  contractOf,
  formatContract,
  type ListedTool,
  type ToolContract,
} from "./contract.ts";

export interface ContractCheck {
  /** Changes an open session would trip over. Must be empty. */
  breaks: string[];
  /** Safe changes not yet recorded. Must be empty once re-recorded. */
  gaps: string[];
}

/**
 * `update` is the caller's `process.env.UPDATE_MCP_CONTRACT === "1"`. It writes
 * the file only when there are no breaks, so re-recording can never launder a
 * removal into the committed contract.
 */
export function checkContractFile(file: string, tools: readonly ListedTool[], update: boolean): ContractCheck {
  const recorded = (existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {}) as ToolContract;
  const current = contractOf(tools);
  const breaks = contractBreaks(recorded, current);
  let gaps = contractGaps(recorded, current);
  if (update && breaks.length === 0 && gaps.length > 0) {
    writeFileSync(file, formatContract(current));
    gaps = [];
  }
  return { breaks, gaps };
}
