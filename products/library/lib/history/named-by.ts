import { and, desc, eq, inArray } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { audit, users, versions } from "@/lib/db/schema";

/**
 * Who gave each version its name (§6.4), read back from the `version.named` row every naming writes
 * (lib/write/versions.ts `auditName`), for `page_history`'s `named_by`: the person or agent, and how, on screen
 * or over MCP. A person's own Claude names as the person, so `how` is what tells the two apart. Outside Library
 * (a deck emailed as a PDF), a version a person named on screen is the sign-off.
 */
export interface NamedBy {
  name: string;
  kind: "person" | "agent";
  how: "screen" | "mcp";
  at: Date;
}

interface Named {
  number: number;
  name: string | null;
  channel: string;
}

/**
 * Each named version's naming, by number; a version with no name, or whose name nobody is on record giving (an
 * import's), is absent. A row from before 0048 says no `how`: the History screen's is on screen, and a name given
 * as a version was saved is on screen for the editor's own cut and over MCP for any other.
 */
export async function namedBy(db: DbOrTx, organisationId: string, pageId: string, window: Named[]): Promise<Map<number, NamedBy>> {
  const out = new Map<number, NamedBy>();
  const named = window.filter((v) => v.name !== null);
  if (!named.length) return out;
  const rows = await db
    .select({ number: versions.number, detail: audit.detail, at: audit.createdAt, name: users.name, kind: users.kind })
    .from(versions)
    .innerJoin(audit, and(eq(audit.organisationId, versions.organisationId), eq(audit.action, "version.named"), eq(audit.subjectId, versions.id)))
    .leftJoin(users, and(eq(users.organisationId, audit.organisationId), eq(users.id, audit.actorId)))
    .where(and(eq(versions.organisationId, organisationId), eq(versions.pageId, pageId), inArray(versions.number, named.map((v) => v.number))))
    .orderBy(desc(audit.createdAt), desc(audit.id));
  const byNumber = new Map(named.map((v) => [v.number, v]));
  const read = new Set<number>();
  for (const r of rows) {
    // Only the newest naming counts: the one that gave the name the version has now. One that cleared it,
    // gave another, or names nobody here tells nothing.
    if (read.has(r.number)) continue;
    read.add(r.number);
    const v = byNumber.get(r.number)!;
    const d = r.detail as { to?: string | null; at?: string; how?: string };
    if (d.to !== v.name || r.name === null || r.kind === null) continue;
    const how = d.how === "screen" || d.how === "mcp" ? d.how : d.at === "history" || v.channel === "editor" ? "screen" : "mcp";
    out.set(r.number, { name: r.name, kind: r.kind, how, at: r.at });
  }
  return out;
}

/** A naming as MCP answers it, or null for none on record. */
export const namedByJson = (n: NamedBy | undefined) => (n ? { name: n.name, kind: n.kind, how: n.how, at: n.at.toISOString() } : null);
