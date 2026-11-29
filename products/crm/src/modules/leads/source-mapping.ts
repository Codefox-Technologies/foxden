import { eq, isNotNull, sql } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { contacts, leads } from "@/db/schema";
import { writeAudit } from "@/modules/activities/service";
import { optionSlug } from "@/modules/settings/registry";

/**
 * Moving the lead sources already on records onto the workspace's fixed list
 * (Bastian's PRD, section 6), for `scripts/map-lead-sources.ts`.
 *
 * Until the list was enforced the column held whatever each path was given
 * ("Sales Navigator", "LUSHA", "Lusha; mobile DNC-flagged"), so one source read
 * as several in every report grouping by it. A stored value becomes an option
 * in one of two ways, the first that applies:
 *   - the mapping names it ("sales_navigator": "LinkedIn"), matched by the slug
 *     Settings stores an option as, so the key also finds "Sales Navigator";
 *   - its own spelling slugs to an option ("LUSHA" → lusha).
 * Anything else is listed and left as it is, for a person to add to the
 * mapping. A value with nothing to slug ("", "-") is cleared: every report
 * already reads it as not set. Leads and contacts both carry the column.
 */
export interface LeadSourceMove {
  /** The text exactly as stored. */
  from: string;
  /** What it becomes, null to clear it; undefined when nothing maps it and it stays. */
  to: string | null | undefined;
  how: "unchanged" | "list" | "mapping" | "blank" | "unmapped";
  leads: number;
  contacts: number;
}

interface LeadSourcePlan {
  moves: LeadSourceMove[];
  /** Mapping keys that matched no value in use: usually a typo in the file. */
  unusedKeys: string[];
}

/** Every value in use and what it would become. Reads only. */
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
 * Write a plan: every record carrying a moved value, one audit row each
 * (`lead.lead_source_mapped` / `contact.lead_source_mapped`, before and after).
 * `updated_at` is left alone: tidying a label is not somebody editing the lead.
 * Run inside the transaction that made the plan; a second run finds nothing to do.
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
