import { sql } from "drizzle-orm";
import type { Actor } from "@/lib/audit/write";
import type { Tx } from "@/lib/db/client";
import { boards, reports, type BoardCard } from "@/lib/db/schema";
import { boardFingerprint } from "./boards";
import { reportFingerprint } from "./reports";
import { ERASED_CARD } from "./words";

/**
 * An erased person out of every saved definition: a filter's value or a text card's words may be their address or id
 * as typed. In the erase's transaction, before the contact goes: each such filter is taken off its report, and each
 * such text card says only that it named a person who was erased. A link or mail carrying one so changed goes back to
 * a person, as any change does.
 */
export async function forgetInReports(tx: Tx, person: { id: string; email: string; normalizedEmail: string }, actor: Actor | null = null, now = new Date()): Promise<number> {
  const names = [...new Set([person.id, person.email, person.normalizedEmail].map((s) => s.trim().toLowerCase()).filter(Boolean))];
  const like = sql.join(names.map((n) => sql`${`%${n.replace(/[\\%_]/g, (c) => `\\${c}`)}%`}`), sql`, `);
  const names_ = (v: unknown) => typeof v === "string" && names.some((n) => v.toLowerCase().includes(n));
  const changed: string[] = [];
  const rs = await tx.select().from(reports).where(sql`${reports.filters}::text ILIKE ANY (ARRAY[${like}]::text[])`).for("update");
  for (const r of rs) {
    const filters = (r.filters as Array<{ values?: unknown[] }>).filter((f) => !(f.values ?? []).some((v) => typeof v === "string" && names.includes(v.trim().toLowerCase())));
    if (filters.length === r.filters.length) continue;
    await tx.update(reports).set({ filters, fingerprint: reportFingerprint({ ...r, filters }), filtersDroppedAt: now }).where(sql`${reports.id} = ${r.id}`);
    changed.push(r.id);
  }
  const bs = await tx.select().from(boards).where(sql`${boards.cards}::text ILIKE ANY (ARRAY[${like}]::text[])`).for("update");
  for (const b of bs) {
    const cards: BoardCard[] = b.cards.map((c) => (c.kind === "text" && (names_(c.words) || names_(c.title)) ? { ...c, words: ERASED_CARD, title: null } : c));
    if (JSON.stringify(cards) === JSON.stringify(b.cards)) continue;
    await tx.update(boards).set({ cards, fingerprint: boardFingerprint({ ...b, cards }) }).where(sql`${boards.id} = ${b.id}`);
    changed.push(b.id);
  }
  if (changed.length) await (await import("./riders-changed")).ridersChanged(tx, actor?.type === "user" ? { id: actor.id } : null, changed, now);
  return changed.length;
}
