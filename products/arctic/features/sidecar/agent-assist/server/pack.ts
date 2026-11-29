import "server-only";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export interface PackEntry {
  id: string;
  title: string;
  triggers: string[];
  /**
   * The curated one-line "what to say" — the card's headline, verbatim. The
   * model only picks which entry; it never writes displayed substance.
   * Falls back to the title for an entry without a `say:` line.
   */
  say: string;
  /** sales/-relative files the entry's claims come from (audit trail, not shown). */
  sources: string[];
  body: string;
}

/** ~4k tokens. The CI test on this constant IS the vector-DB unlock tripwire. */
export const PACK_CHAR_BUDGET = 16_000;

const HEADER = /^##\s+(\S+)\s+—\s+(.+)$/;

export function parsePack(markdown: string): PackEntry[] {
  const entries: PackEntry[] = [];
  const blocks = markdown.split(/^## /m).filter((b) => b.trim());
  for (const block of blocks) {
    const lines = ("## " + block).trimEnd().split("\n");
    const header = lines[0].match(HEADER);
    const triggersLine = lines[1]?.match(/^triggers:\s*(.+)$/);
    if (!header || !triggersLine) throw new Error("pack_entry_invalid");
    // Optional metadata lines directly under `triggers:`, in either order;
    // lifted out so the expanded body stays the curated bullets only.
    let say: string | null = null;
    let sources: string[] = [];
    let rest = 2;
    for (; rest < lines.length; rest++) {
      const meta = lines[rest].match(/^(say|source):\s*(.+)$/);
      if (!meta) break;
      if (meta[1] === "say") say = meta[2].trim();
      else sources = meta[2].split(",").map((s) => s.trim()).filter(Boolean);
    }
    entries.push({
      id: header[1],
      title: header[2].trim(),
      triggers: triggersLine[1].split(",").map((t) => t.trim().toLowerCase()).filter(Boolean),
      say: say || header[2].trim(),
      sources,
      body: lines.slice(rest).join("\n").trim(),
    });
  }
  return entries;
}

let cached: { raw: string; entries: PackEntry[] } | null = null;
function load(): { raw: string; entries: PackEntry[] } {
  if (!cached) {
    // The pack is the operator's own talking points. Codefox's stays out of the public export, so a box without a
    // pack.md has no facts to offer, and the assist says nothing rather than failing the call.
    const file = join(process.cwd(), "features", "sidecar", "agent-assist", "pack.md");
    const raw = existsSync(file) ? readFileSync(file, "utf8") : "";
    cached = { raw, entries: parsePack(raw) };
  }
  return cached;
}
export function loadPack(): PackEntry[] { return load().entries; }
export function packSource(): string { return load().raw; }
