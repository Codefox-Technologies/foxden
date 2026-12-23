import { and, eq, isNull } from "drizzle-orm";
import type { Db } from "@/lib/db/client";
import { subscriptions, topics } from "@/lib/db/schema";
import { rulesNow } from "@/lib/revenue/module";
import { withSlots, type PageDocument, type PageSlot, type PersonaliseBlock } from "./document";
import type { KnownVisitor } from "./known";
import { countable } from "./visits";

/**
 * Chosen on the server, so the other slot's words are never sent to the visitor's browser. The slot for visitors you
 * know is shown only when every gate passes, in this order; anything else is the plain slot, with no error:
 * 1. Not a program and not a prefetch.
 * 2. A site that remembers holds this host and `_gv` names a visitor row.
 * 3. No no from the browser: `_gc` 0 or 2, or Global Privacy Control while the company treats it as a no
 * (`honour_gpc`).
 * 4. The visitor is joined to a contact.
 * 5. Where the visitor's region asks first, or the site remembers only after a yes, `said_yes_at` is set.
 * 6. No objection stands ("Stop connecting my visits to me").
 * 7. The block's audience: anyone joined (`known`), or a contact subscribed to its topic (`topic`).
 * Nothing about which slot a visitor saw is stored.
 */

export type SlotWhy = "program" | "no_site" | "said_no" | "not_joined" | "no_yes" | "objected" | "not_on_topic" | "chosen";

const TOPIC_MS = 30_000;
const topicHeld = new Map<string, { at: number; live: boolean; members: Map<string, { at: number; on: boolean }> }>();
export function forgetPersonalised(): void {
  topicHeld.clear();
}

async function onTopic(db: Db, topicId: string, contactId: string): Promise<boolean> {
  const now = Date.now();
  let held = topicHeld.get(topicId);
  if (!held || now - held.at >= TOPIC_MS) {
    const [t] = await db.select({ id: topics.id }).from(topics).where(and(eq(topics.id, topicId), isNull(topics.archivedAt))).limit(1);
    held = { at: now, live: Boolean(t), members: new Map() };
    topicHeld.set(topicId, held);
    if (topicHeld.size > 200) topicHeld.delete(topicHeld.keys().next().value!);
  }
  // A topic gone or archived: everyone gets the plain slot, and nothing errors.
  if (!held.live) return false;
  const member = held.members.get(contactId);
  if (member && now - member.at < TOPIC_MS) return member.on;
  const [row] = await db
    .select({ state: subscriptions.state })
    .from(subscriptions)
    .where(and(eq(subscriptions.topicId, topicId), eq(subscriptions.contactId, contactId), eq(subscriptions.state, "subscribed")))
    .limit(1);
  const on = Boolean(row);
  held.members.set(contactId, { at: now, on });
  if (held.members.size > 5_000) held.members.delete(held.members.keys().next().value!);
  return on;
}

const has = (doc: Pick<PageDocument, "blocks">) => doc.blocks.some((b) => b.type === "personalise");

/** Why a request gets the plain slot before any block's audience is read, or null when the visitor is one we know. */
export async function visitorGate(db: Db, req: { method: string; headers: { get(name: string): string | null } }, known: KnownVisitor | null): Promise<Exclude<SlotWhy, "not_on_topic" | "chosen"> | null> {
  if (!countable({ method: req.method === "HEAD" ? "GET" : req.method, headers: req.headers }, { signedInHere: false })) return "program";
  if (!known) return "no_site";
  const cookie = req.headers.get("cookie") ?? "";
  if (/(?:^|;\s*)_gc=[02](?:;|$)/.test(cookie)) return "said_no";
  const rules = await rulesNow(db);
  if (rules.honourGpc && req.headers.get("sec-gpc") === "1") return "said_no";
  const { visitor, site } = known;
  if (!visitor.contactId) return "not_joined";
  const region = visitor.yesRegion === "unknown" ? (rules.ruleUnknown === "ask" ? "ask" : rules.ruleElsewhere) : visitor.yesRegion === "eu" ? rules.ruleEu : visitor.yesRegion === "uk" ? rules.ruleUk : rules.ruleElsewhere;
  if ((region === "ask" || site.rememberAfterYes) && !visitor.saidYesAt) return "no_yes";
  if (known.objected) return "objected";
  return null;
}

export async function slotFor(db: Db, block: PersonaliseBlock, gate: SlotWhy | null, known: KnownVisitor | null): Promise<{ slot: PageSlot; why: SlotWhy }> {
  if (gate) return { slot: "no", why: gate };
  if (block.for.who === "topic" && !(block.for.topicId && (await onTopic(db, block.for.topicId, known!.visitor.contactId!)))) return { slot: "no", why: "not_on_topic" };
  return { slot: "yes", why: "chosen" };
}

/** A page with none is returned as it is, with nothing read. */
export async function personalised(db: Db, req: { method: string; headers: { get(name: string): string | null } }, doc: PageDocument, known: KnownVisitor | null): Promise<PageDocument> {
  if (!has(doc)) return doc;
  const gate = await visitorGate(db, req, known);
  const chosen = new Map<string, PageSlot>();
  for (const b of doc.blocks) if (b.type === "personalise") chosen.set(b.id, (await slotFor(db, b, gate, known)).slot);
  return withSlots(doc, (b) => chosen.get(b.id) ?? "no");
}

export const hasPersonalised = has;
