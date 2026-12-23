import { eq, isNotNull, sql } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { contacts, leads } from "@/db/schema";
import { writeAudit } from "@/modules/activities/service";
import { optionSlug } from "@/modules/settings/registry";

/**
 * A stored value becomes an option when the mapping names it (matched by slug, so the key also finds
 * "Sales Navigator"), else when its own spelling slugs to an option ("LUSHA"). Anything else is listed and
 * left. A value with nothing to slug ("", "-") is cleared: reports already read it as not set.
 */
export interface LeadSourceMove {
  /** Exactly as stored. */
  from: string;
  /** null to clear it; undefined when nothing maps it and it stays. */
  to: string | null | undefined;
  how: "unchanged" | "list" | "mapping" | "blank" | "unmapped";
  leads: number;
  contacts: number;
}

interface LeadSourcePlan {
  moves: LeadSourceMove[];
  /** Matched no value in use: usually a typo in the file. */
  unusedKeys: string[];
}

/** Reads only. */
export async function planLeadSourceMapping(
  db: DbOrTx,
  opts: { mapping: Readonly<Record<string, string>>; list: readonly string[] },
): Promise<LeadSourcePlan> {
  const targets = new Map<string, string>();
  for (const [key, target] of Object.entries(opts.mapping)) {
    const option = optionSlug(target);
    if (!opts.list.includes(option)) {
      throw new Error(`The mapping sends “${key}” to “${target}”, which is not on the list (${opts.list.join(", ")}).`);
    }
    targets.set(optionSlug(key), option);
  }

  const counted = new Map<string, { leads: number; contacts: number }>();
  const count = (rows: Array<{ value: string | null; n: number }>, kind: "leads" | "contacts") => {
    for (const { value, n } of rows) {
      if (value === null) continue;
      const entry = counted.get(value) ?? { leads: 0, contacts: 0 };
      entry[kind] = n;
      counted.set(value, entry);
    }
  };
  count(
    await db
      .select({ value: leads.leadSource, n: sql<number>`count(*)::int` })
      .from(leads)
      .where(isNotNull(leads.leadSource))
      .groupBy(leads.leadSource),
    "leads",
  );
  count(
    await db
      .select({ value: contacts.leadSource, n: sql<number>`count(*)::int` })
      .from(contacts)
      .where(isNotNull(contacts.leadSource))
      .groupBy(contacts.leadSource),
    "contacts",
  );

  const moves = [...counted].map(([from, n]): LeadSourceMove => {
    const key = optionSlug(from);
    const mapped = targets.get(key);
    const [to, how]: [string | null | undefined, LeadSourceMove["how"]] = !key
      ? [null, "blank"]
      : mapped
        ? [mapped, "mapping"]
        : opts.list.includes(key)
          ? [key, "list"]
          : [undefined, "unmapped"];
    return { from, to, how: to === from ? "unchanged" : how, ...n };
  });
  moves.sort((a, b) => b.leads + b.contacts - (a.leads + a.contacts) || a.from.localeCompare(b.from));

  const inUse = new Set([...counted.keys()].map(optionSlug));
  return { moves, unusedKeys: Object.keys(opts.mapping).filter((key) => !inUse.has(optionSlug(key))) };
}

/**
 * One audit row each. `updated_at` is left alone: tidying a label is not somebody editing the lead. Run
 * inside the transaction that made the plan; a second run finds nothing to do.
 */
export async function applyLeadSourceMapping(
  tx: DbOrTx,
  moves: readonly LeadSourceMove[],
): Promise<{ leads: number; contacts: number }> {
  const written = { leads: 0, contacts: 0 };
  for (const move of moves) {
    if (move.to === undefined || move.how === "unchanged") continue;
    const after = { leadSource: move.to };
    const before = { leadSource: move.from };
    const movedLeads = await tx
      .update(leads)
      .set(after)
      .where(eq(leads.leadSource, move.from))
      .returning({ id: leads.id });
    for (const { id } of movedLeads) {
      await writeAudit(tx, { action: "lead.lead_source_mapped", entityType: "lead", entityId: id, before, after });
    }
    const movedContacts = await tx
      .update(contacts)
      .set(after)
      .where(eq(contacts.leadSource, move.from))
      .returning({ id: contacts.id });
    for (const { id } of movedContacts) {
      await writeAudit(tx, { action: "contact.lead_source_mapped", entityType: "contact", entityId: id, before, after });
    }
    written.leads += movedLeads.length;
    written.contacts += movedContacts.length;
  }
  return written;
}
