import { sql } from "drizzle-orm";
import { originFor, suiteLinks } from "@codefox/shared/apps/registry.ts";
import type { Database } from "@/lib/db/client";

/**
 * "Call with Cape" on a conversation that has a phone number (a WhatsApp one: the number is the visitor's identity
 * there). Culpeo never places a call: the link opens Cape's small hand-off window (`/console/dial?to=`), the one
 * Fennec's call button opens, which passes the number to the agent's open console, and the agent presses Call.
 *
 * Offered only while Cape's address is known here by the app switcher's rule (`suiteLinks`): `CAPE_ORIGIN` named
 * outright, or the apex's while `CODEFOX_SUITE` lists Cape. An apex alone names a host for a Cape nobody installed.
 */

const E164 = /^\+[1-9]\d{6,14}$/;

/** Cape's address as the app switcher knows it, or null. */
export function capeOrigin(env: Record<string, string | undefined> = process.env): string | null {
  return suiteLinks("communications", env).find((link) => link.id === "cape")?.href || null;
}

/** Cape's hand-off address for this number, or null: no number that can be dialled, or no Cape known here. */
export function capeDialUrl(number: string | null | undefined, env: Record<string, string | undefined> = process.env): string | null {
  const e164 = `+${(number ?? "").trim().replace(/^\+/, "")}`;
  const origin = capeOrigin(env);
  if (!origin || !E164.test(e164)) return null;
  const url = new URL("/console/dial", origin);
  url.searchParams.set("to", e164);
  return url.toString();
}

/** The link for one conversation: its visitor's WhatsApp number handed to Cape, or null on any other channel. */
export async function capeCallUrl(db: Database, conversation: { id: string; channel: string }): Promise<string | null> {
  if (conversation.channel !== "whatsapp" || !capeOrigin()) return null;
  const [identity] = (await db.execute(sql`
    select ci.external_id from conversations c
    join channel_identities ci on ci.inbox_id = c.inbox_id and ci.contact_id = c.contact_id and ci.channel = 'whatsapp'
    where c.id = ${conversation.id}::uuid
    order by ci.created_at, ci.id limit 1
  `)) as unknown as { external_id: string }[];
  return capeDialUrl(identity?.external_id);
}

/**
 * "Last meeting" and "Last call" (everything said with this person): Fennec's answer names when it was and where it
 * opens. Kept only when that address is on the origin this instance knows the product by, so a link drawn here never
 * leads anywhere else; otherwise left out, and no line is drawn.
 */
export function onProduct<T extends { url: string }>(said: T | null | undefined, app: "recall" | "cape", env: Record<string, string | undefined> = process.env): T | undefined {
  const origin = originFor(app, env);
  try {
    return said && origin && new URL(said.url).origin === new URL(origin).origin ? said : undefined;
  } catch {
    return undefined;
  }
}
