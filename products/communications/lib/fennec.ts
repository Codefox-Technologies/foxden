import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import type { ContactNumbersResponse } from "@codefox/shared/contracts/contact-lookup.ts";
import {
  CULPEO_LOOKUP_MAX_MATCHES,
  type CulpeoLeadResponse,
  type CulpeoMatch,
} from "@codefox/shared/contracts/culpeo-fennec.ts";
import { libraryClientSpaceUrl } from "@codefox/shared/contracts/library-fennec.ts";
import { askPeer } from "@codefox/shared/suite/call.ts";
import { contactByEmail, contactNumbers, leadFromConversation } from "@codefox/shared/suite/fennec-messages.ts";
import type { SuiteMessage } from "@codefox/shared/suite/message.ts";
import type { StaffUser } from "@/lib/auth/types";
import { config, fennecPeer } from "@/lib/config";
import { onProduct } from "@/lib/cape";
import type { Database } from "@/lib/db/client";
import { getConversation } from "@/lib/domain/staff";
import { AppError } from "@/lib/errors";
import { conversationLink } from "@/lib/slack/render";

/**
 * Culpeo and Fennec know each other's people (FNC-550). The conversation panel says who the visitor is in Fennec, by
 * the email they gave, and "Add as a lead" asks Fennec to open an inbound lead from the conversation. Both are asked
 * by this server, never the browser (the pair secret never leaves it), signed over `${timestamp}.${path}.${body}`
 * (`@codefox/shared/contracts/culpeo-fennec.ts`).
 *
 * - `off`: no pair, or no email to ask by. Nothing is drawn.
 * - `unreachable`: Fennec did not answer, or refused. One quiet line, never a broken panel.
 * - `unchecked`: an email whose sender could not be checked (lib/mailbox/read.ts). Fennec is not asked: the card would
 *   vouch for somebody who only wrote that address on their mail.
 * - `known`: who Fennec has on the address, at most five; several are offered as a choice, never guessed between.
 *   `unverified` says the address is the visitor's word: a web chat's email is never checked.
 */
export type FennecView =
  | { state: "off" }
  | { state: "unreachable" }
  | { state: "unchecked" }
  | { state: "known"; matches: FennecMatch[]; unverified: boolean };

/**
 * What Fennec answered, plus the company's client space in Vulpes Library when it named a company (else null). Their
 * last Arctic meeting and last Cape call are kept only when the link opens the Arctic and the Cape this instance knows.
 */
type FennecMatch = CulpeoMatch & { libraryUrl: string | null };

/** The panel waits this long; a lead is a person's press, so it may take longer. */
const LOOKUP_BUDGET_MS = 3000;
const LEAD_BUDGET_MS = 10_000;

type Fetch = typeof fetch;
type Options = { fetchImpl?: Fetch };

/** One question to Fennec. */
async function ask<Ask, Answer>(message: SuiteMessage<Ask, Answer>, data: Ask, timeoutMs: number, opts: Options): Promise<Answer | null> {
  const peer = fennecPeer();
  if (!peer) return null;
  const r = await askPeer(message, data, { from: "communications", to: "fennec", peer, timeoutMs, fetchImpl: opts.fetchImpl });
  return r.ok ? r.data : null;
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

/** Whether an email conversation's sender was shown to be who they say (`lib/mailbox/read.ts`). */
async function senderChecked(db: Database, conversationId: string): Promise<boolean> {
  const [sender] = await db.execute(sql`select ct.email_verified from conversations c join contacts ct on ct.id = c.contact_id where c.id = ${conversationId}`);
  return sender?.email_verified === true;
}

export async function fennecViewFor(db: Database, actor: StaffUser, conversationId: string, opts: Options = {}): Promise<FennecView> {
  if (!fennecPeer()) return { state: "off" };
  const conversation = await getConversation(db, actor, conversationId);
  if (!conversation.contactEmail) return { state: "off" };
  if (conversation.channel === "email" && !(await senderChecked(db, conversationId))) return { state: "unchecked" };
  const answer = await ask(contactByEmail, { email: conversation.contactEmail, reader: actor.email }, LOOKUP_BUDGET_MS, opts);
  if (!answer) return { state: "unreachable" };
  const origin = fennecPeer()!.origin;
  return {
    state: "known",
    matches: answer.matches.map((m) => ({
      ...m,
      url: onFennec(m.url, `${origin}/contacts/${encodeURIComponent(m.contactId)}`),
      libraryUrl: libraryClientSpaceUrl(m.companyId),
      lastMeeting: onProduct(m.lastMeeting, "recall"),
      lastCall: onProduct(m.lastCall, "cape"),
    })),
    unverified: conversation.channel === "web",
  };
}

/**
 * Who in Fennec looks after the person with this email: the owner's address and, when only one person has the email,
 * that person's name. Asked by the worker with nobody looking, so no `reader`: Fennec leaves out meetings and calls.
 * Null when nobody owns them, or when it would be a guess: two owners, or more people than one answer holds.
 */
export async function fennecOwnerOf(address: string, opts: Options = {}): Promise<{ email: string; client: string | null } | null | "unreachable"> {
  const answer = await ask(contactByEmail, { email: address, owner: true }, LEAD_BUDGET_MS, opts);
  if (!answer) return "unreachable";
  const owners = new Set(answer.matches.flatMap((m) => (m.ownerEmail ? [m.ownerEmail.toLowerCase()] : [])));
  if (owners.size !== 1 || answer.matches.length >= CULPEO_LOOKUP_MAX_MATCHES) return null;
  return { email: [...owners][0]!, client: answer.matches.length === 1 ? answer.matches[0]!.name : null };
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
  // Fennec adds a lead's words to the open lead that has the address, so only its owner's words may go there.
  if (conversation.channel === "email" && !(await senderChecked(db, conversationId))) throw new AppError("fennec_sender_unchecked", 409, "This email could not be shown to come from its sender. Add them in Customers by hand.");
  const [first] = (await db.execute(sql`
    select body from messages where conversation_id = ${conversationId} and kind = 'incoming' order by created_at, id limit 1
  `)) as unknown as { body: string }[];
  const answer = await ask(leadFromConversation, {
    conversationId,
    conversationUrl: conversationLink(config().BASE_URL, conversationId),
    name: conversation.contactName,
    email: conversation.contactEmail,
    company: null,
    message: first?.body.slice(0, 5000) ?? null,
    staffEmail: actor.email,
  }, LEAD_BUDGET_MS, opts);
  if (!answer) throw new AppError("fennec_unreachable", 502, "Fennec did not answer. Try again in a moment.");
  await db.execute(sql`
    insert into audit_events (id, conversation_id, actor_user_id, action, details)
    values (${randomUUID()}, ${conversationId}, ${actor.id}::uuid, 'fennec_lead_added',
      ${JSON.stringify({ leadId: answer.leadId, created: answer.created })}::jsonb)
  `);
  return { ...answer, url: onFennec(answer.url, `${fennecPeer()!.origin}/leads/${encodeURIComponent(answer.leadId)}`) };
}

/**
 * A Fennec contact's numbers by id (an outreach product, B6): a template it asks for names the person by Fennec's id,
 * never by number, and the number is read here. Null when Fennec is not paired or did not answer.
 */
export async function fennecNumbers(contactId: string, opts: Options = {}): Promise<ContactNumbersResponse | null> {
  return ask(contactNumbers, { contactId }, LEAD_BUDGET_MS, opts);
}
