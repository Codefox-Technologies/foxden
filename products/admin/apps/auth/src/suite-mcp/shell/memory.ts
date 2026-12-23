import type { FolderListing } from "@codefox/shared/mcp/files.ts";
import type { TypeSummary } from "@codefox/shared/query/contract.ts";

const FOLDERS_TTL_MS = 60_000;
/** How long a revision a person was shown still stands for "they have read this file". */
const REVISION_TTL_MS = 12 * 60 * 60_000;

class Kept<T> {
  private entries = new Map<string, { at: number; value: T }>();
  private readonly max: number;
  private readonly ttlMs: number;
  constructor(max: number, ttlMs: number) {
    this.max = max;
    this.ttlMs = ttlMs;
  }
  get(key: string, now: number): T | undefined {
    const hit = this.entries.get(key);
    return hit && now - hit.at < this.ttlMs ? hit.value : undefined;
  }
  set(key: string, value: T, now: number): void {
    this.entries.delete(key);
    this.entries.set(key, { at: now, value });
    if (this.entries.size > this.max) this.entries.delete(this.entries.keys().next().value!);
  }
  delete(key: string): void {
    this.entries.delete(key);
  }
}

/** In this process only: nothing a restart may not lose. */
export class ShellMemory {
  folders = new Kept<FolderListing[]>(2_000, FOLDERS_TTL_MS);
  types = new Kept<TypeSummary[]>(2_000, FOLDERS_TTL_MS);
  /**
   * As this conversation last saw it, so a script may rewrite a file an earlier one printed. The product still
   * refuses it when someone else has saved the file since.
   */
  revisions = new Kept<string>(20_000, REVISION_TTL_MS);
}
