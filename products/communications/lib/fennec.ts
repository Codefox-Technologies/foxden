import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import type { z } from "zod/v4";
import {
  CULPEO_LEAD_PATH,
  CULPEO_LOOKUP_PATH,
  culpeoLeadResponseSchema,
  culpeoLookupResponseSchema,
  signCulpeoRequest,
  type CulpeoLeadResponse,
  type CulpeoMatch,
} from "@codefox/shared/contracts/culpeo-fennec.ts";
import { originFor } from "@codefox/shared/apps/registry.ts";
import { libraryClientSpacePath } from "@codefox/shared/contracts/library-fennec.ts";
import type { StaffUser } from "@/lib/auth/types";
import { config, fennecPeer } from "@/lib/config";
import type { Database } from "@/lib/db/client";
import { getConversation } from "@/lib/domain/staff";
import { AppError } from "@/lib/errors";
import { conversationLink } from "@/lib/slack/render";

/**
 * Culpeo and Fennec know each other's people (FNC-550). The conversation panel says who the visitor is in Fennec, by
 * the email they gave, and "Add as a lead" asks Fennec to open an inbound lead from the conversation. Both are asked
 * by this server, never the browser (the pair secret never leaves it), signed over `${timestamp}.${body}`
 * (`@codefox/shared/contracts/culpeo-fennec.ts`).
 *
 * - `off`: no pair, or no email to ask by. Nothing is drawn.
 * - `unreachable`: Fennec did not answer, or refused. One quiet line, never a broken panel.
 * - `known`: who Fennec has on the address, at most five; several are offered as a choice, never guessed between.
 *   `unverified` says the address is the visitor's word: a web chat's email is never checked.
 */
export type FennecView =
  | { state: "off" }
  | { state: "unreachable" }
  | { state: "known"; matches: FennecMatch[]; unverified: boolean };

/** What Fennec answered, plus the company's client space in Vulpes Library when it named a company (else null). */
export type FennecMatch = CulpeoMatch & { libraryUrl: string | null };

/**
 * "Open in Vulpes": the company's client space in Library (`/clients/<Fennec company id>`, the link Fennec's company
 * record draws), built from Library's configured origin and the id, never from a URL the answer carried. Null with no
 * company id or no http(s) Library origin.
 */
export function libraryClientSpaceUrl(companyId: string | null | undefined, env: Record<string, string | undefined> = process.env): string | null {
  if (!companyId) return null;
  const origin = originFor("library", env);
  return origin && /^https?:\/\//i.test(origin) ? `${origin}${libraryClientSpacePath(companyId)}` : null;
}

/** The panel waits this long; a lead is a person's press, so it may take longer. */
export const LOOKUP_BUDGET_MS = 3000;
const LEAD_BUDGET_MS = 10_000;

type Fetch = typeof fetch;
type Options = { fetchImpl?: Fetch };

async function ask<S extends z.ZodType>(path: string, body: unknown, schema: S, timeoutMs: number, opts: Options): Promise<z.infer<S> | null> {
  const peer = fennecPeer();
  if (!peer) return null;
  const raw = JSON.stringify(body);
  try {
    const response = await (opts.fetchImpl ?? fetch)(`${peer.origin}${path}`, {
      method: "POST", body: raw, redirect: "error", cache: "no-store",
      headers: signCulpeoRequest(raw, peer.secret), signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      return null;
    }
    const parsed = schema.safeParse(await response.json().catch(() => null));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** A link drawn on Culpeo's screens is only ever one on Fennec's own origin, whatever the answer said. */
function onFennec(url: string, fallback: string): string {
  const origin = fennecPeer()?.origin;
  try {
    return origin && new URL(url).origin === new URL(origin).origin ? url : fallback;
  } catch {
    return fallback;
  }
}

export async function fennecViewFor(db: Database, actor: StaffUser, conversationId: string, opts: Options = {}): Promise<FennecView> {
  if (!fennecPeer()) return { state: "off" };
  const conversation = await getConversation(db, actor, conversationId);
  if (!conversation.contactEmail) return { state: "off" };
  const answer = await ask(CULPEO_LOOKUP_PATH, { email: conversation.contactEmail }, culpeoLookupResponseSchema, LOOKUP_BUDGET_MS, opts);
  if (!answer) return { state: "unreachable" };
  const origin = fennecPeer()!.origin;
  return {
    state: "known",
    matches: answer.matches.map((m) => ({
      ...m,
      url: onFennec(m.url, `${origin}/contacts/${encodeURIComponent(m.contactId)}`),
      libraryUrl: libraryClientSpaceUrl(m.companyId),
    })),
    unverified: conversation.channel === "web",
  };
}

/**
 * "Add as a lead": the visitor's name and email, their first message as the lead's note, and a link back to this
 * conversation for the trace on Fennec's timeline. The lead goes to the Fennec user with the presser's email, when
 * there is one. Fennec answers the same lead to a second press for the same conversation. Audited here as
 * `fennec_lead_added`; Fennec keeps its own `lead.from_culpeo`.
 */
export async function addLeadInFennec(db: Database, actor: StaffUser, conversationId: string, opts: Options = {}): Promise<CulpeoLeadResponse> {
  if (!fennecPeer()) throw new AppError("fennec_not_paired", 409, "Culpeo is not connected to Fennec.");
  const conversation = await getConversation(db, actor, conversationId);
  if (!conversation.contactEmail) throw new AppError("fennec_no_email", 409, "The visitor left no email to add them by.");
  const [first] = (await db.execute(sql`
    select body from messages where conversation_id = ${conversationId} and kind = 'incoming' order by created_at, id limit 1
  `)) as unknown as { body: string }[];
  const answer = await ask(CULPEO_LEAD_PATH, {
    conversationId,
    conversationUrl: conversationLink(config().BASE_URL, conversationId),
    name: conversation.contactName,
    email: conversation.contactEmail,
    company: null,
    message: first?.body.slice(0, 5000) ?? null,
    staffEmail: actor.email,
  }, culpeoLeadResponseSchema, LEAD_BUDGET_MS, opts);
  if (!answer) throw new AppError("fennec_unreachable", 502, "Fennec did not answer. Try again in a moment.");
  await db.execute(sql`
    insert into audit_events (id, conversation_id, actor_user_id, action, details)
    values (${randomUUID()}, ${conversationId}, ${actor.id}::uuid, 'fennec_lead_added',
      ${JSON.stringify({ leadId: answer.leadId, created: answer.created })}::jsonb)
  `);
  return { ...answer, url: onFennec(answer.url, `${fennecPeer()!.origin}/leads/${encodeURIComponent(answer.leadId)}`) };
}
