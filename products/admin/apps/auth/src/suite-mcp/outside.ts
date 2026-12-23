import { textResult } from "./results";

/**
 * The one list of calls that reach somebody outside the company: `callTool` keeps such a call, and the
 * person's click on `/waiting` makes exactly it (`modules/suite-waiting`). A call is here when it mails,
 * messages or posts to an outsider, or opens something to anyone with a link. Not here:
 * - what an app with a hold of its own sends, which waits there;
 * - a call placed on the person's own phone, and the notetaker joining a meeting;
 * - an invitation that opens nothing without its one-time link, and a draft. An invited address that may sign
 * in at once is here, emailed or not.
 * A new tool that reaches outside gets its row here in the same pull request.
 */
interface Outside {
  /** Read after "Your assistant wants to". */
  does: string;
  /** With none, every call does. */
  when?: (args: Record<string, unknown>) => boolean;
  /**
   * The argument naming the room, when the change reaches somebody only once that room can be opened
   * (`roomIsShut`).
   */
  room?: string;
}

const filled = (value: unknown) => (Array.isArray(value) ? value.length > 0 : typeof value === "string" ? value.trim() !== "" : value !== undefined && value !== null);

/** The settings of a product that say who may sign in or manage it. */
const WHO_SIGNS_IN = /(EMAIL_DOMAINS|SIGNIN_ALLOWED_DOMAINS|ORG_DOMAINS|ALLOWED_TENANTS|ADMIN_EMAILS?|OWNER_EMAIL|MICROSOFT_TENANT)$/;

/** It says who may sign in, or moves every app to another address. */
function opensServer(args: Record<string, unknown>): boolean {
  const fields = (typeof args.fields === "object" && args.fields !== null ? args.fields : {}) as Record<string, unknown>;
  return args.op === "domain-set" || args.op === "suite-set" || ((args.op === "config-set" || args.op === "config-unset") && WHO_SIGNS_IN.test(String(fields.key ?? "").trim()));
}

/** One switched on by its id alone counts: what it does is not in the call. */
const ruleMails = (a: Record<string, unknown>) =>
  Array.isArray(a.actions) ? a.actions.some((x) => ["send_email", "enroll_in_sequence"].includes((x as { type?: string } | null)?.type ?? "")) : a.enabled !== false;

export const OUTSIDE: Readonly<Record<string, Outside>> = {
  admin_report_bug: { does: "send a bug report to Foxden's makers" },
  admin_create_event_subscription: { does: "send what happens in your apps to another server" },
  admin_set_event_subscription_enabled: { does: "send what happens in your apps to another server again", when: (a) => a.enabled !== false },
  admin_invite_person: { does: "let people into your company's apps" },
  admin_set_sign_in_settings: { does: "change who can sign in to your company's apps", when: (a) => filled(a.domain) || a.joinByDomain === true },
  admin_run_server_operation: { does: "change who can sign in to your apps, or the address they are at", when: opensServer },

  arctic_create_meeting_link: { does: "let anyone with a link see a meeting" },
  arctic_create_booking_link: { does: "open a public page where anyone can book time with you" },
  arctic_update_booking_link: { does: "open a public page where anyone can book time with you", when: (a) => a.active === true },
  arctic_update_meeting: { does: "share a meeting by email", when: (a) => filled(a.shared_with) },
  arctic_set_notification_preferences: { does: "email every meeting's recap to the people invited", when: (a) => a.recap_email_invitees === true },
  arctic_cancel_booking: { does: "cancel a guest's booking and tell them" },
  arctic_add_event: { does: "invite people to a meeting from your calendar", when: (a) => filled(a.guests) },
  // Who is on the event is not in the call, and the calendar tells every one of them.
  arctic_change_event: { does: "change an event in your calendar and tell the people invited" },
  arctic_cancel_event: { does: "cancel an event in your calendar and tell the people invited" },

  corsac_send_document: { does: "send a document to its signers" },
  corsac_bulk_send_template: { does: "send a document to many people to sign" },
  corsac_remind_recipient: { does: "remind a signer by email" },
  corsac_void_document: { does: "cancel a document and tell its signers" },
  corsac_update_recipient: { does: "change where a document's signer is emailed", when: (a) => filled(a.email) },
  corsac_create_document_link: { does: "let anyone with a link read a document" },
  corsac_create_template_direct_link: { does: "let anyone with a link sign a template" },
  corsac_share_document: { does: "share a document by email" },
  corsac_create_webhook: { does: "send document events to another server" },
  corsac_set_webhook_enabled: { does: "send document events to another server again", when: (a) => a.enabled !== false },

  culpeo_send_message: { does: "reply to a visitor", when: (a) => a.kind !== "note" },
  culpeo_publish_knowledge: { does: "let the support agent answer visitors from new text" },
  culpeo_set_ai_policy: { does: "change what the support agent says to visitors", when: (a) => a.mode !== "off" },

  fennec_invite_member: { does: "let somebody into Fennec" },
  fennec_save_automation: { does: "switch on a rule that can email people by itself", when: ruleMails },
  fennec_save_template: { does: "change an email Fennec sends", when: (a) => filled(a.subject) || filled(a.bodyHtml) || a.isActive === true },
  fennec_invite_partner_to_portal: { does: "email a partner an invitation to the portal" },
  fennec_send_deal_paper: { does: "send a deal's document to its signers" },
  fennec_send_follow_up: { does: "email a customer what a meeting agreed" },
  fennec_send_quote: { does: "email a quote to a customer" },
  fennec_send_rebook_email: { does: "email a customer about a new time" },

  library_share_page: { does: "email a page to somebody outside", when: (a) => a.kind !== "member" },
  library_publish_room: { does: "open a room to the people it is for" },
  library_restore_room: { does: "open a deleted room again" },
  library_invite_to_room: { does: "invite people to a room by email", when: (a) => a.how !== "copy" },
  library_new_invitee_link: { does: "email somebody a new link to a room", when: (a) => a.send === true },
  library_send_room_invitations: { does: "email people their invitation to a room" },
  library_send_room_document: { does: "send a room's visitors a document to sign" },
  library_send_followup_answer: { does: "email an answer to a room's visitor" },
  library_answer_room_question: { does: "email an answer to a room's visitor", when: (a) => filled(a.reply) },
  library_set_room_access: { does: "change who can open a room" },
  library_add_room_items: { does: "show more pages to the people a room is for", room: "room" },
  library_add_whole_to_room: { does: "show more pages to the people a room is for", room: "room" },
  library_add_room_reference: { does: "show another document to the people a room is for", room: "room" },
  library_set_room_item: { does: "change what the people a room is for can open", room: "room" },
  library_set_whole_opens: { does: "change what the people a room is for can open", room: "room" },
  library_set_room_keeps_up: { does: "show the newest pages to the people a room is for", room: "room", when: (a) => a.on !== false },
  library_set_room_gate_step: { does: "change what people do before a room opens to them", room: "room" },
  library_remove_room_gate_step: { does: "remove a step people do before a room opens to them", room: "room" },
  library_decide_room_approval: { does: "decide whether a visitor may enter a room" },

  pampas_publish_form: { does: "publish a form" },
  pampas_reopen_form: { does: "open a closed form again" },
  pampas_update_share_settings: { does: "open a form to anyone with its link", when: (a) => a.removePassword === true },
  pampas_send_invites: { does: "email people a form" },
  pampas_send_reminders: { does: "email people a reminder about a form" },
  pampas_accept_response: { does: "release what a held answer would send" },
  pampas_create_destination: { does: "send a form's answers somewhere else" },
  pampas_update_destination: { does: "change where a form's answers are sent", when: (a) => a.enabled !== false || filled(a.config) },
  pampas_test_destination: { does: "send a test to where a form's answers go" },
  pampas_replay_delivery: { does: "send a form's answer again" },

  sechura_comment_on_record: { does: "send a comment to a client", when: (a) => a.visibility === "client" },

  pulse_create_comment: { does: "send a comment to a client", when: (a) => a.visibility === "client" },
  pulse_comment_on_work_items: { does: "send a comment to a client", when: (a) => a.visibility === "client" },
  pulse_move_work_item_stage: { does: "ask a client to check a piece of work", when: (a) => a.stage === "client_review" || a.commentVisibility === "client" },
  pulse_triage_work_item: { does: "email the person who raised something", when: (a) => a.action === "request_detail" },
  pulse_generate_weekly_report: { does: "email a client's weekly report" },
  pulse_publish_update: { does: "publish an update to a client" },
  pulse_publish_audit: { does: "publish an audit to a client" },
  pulse_send_password_reset: { does: "email somebody a password reset" },
};

/** Null for a call that reaches nobody outside. */
export function reachesOutside(name: string, args: Record<string, unknown>): Outside | null {
  const row = Object.hasOwn(OUTSIDE, name) ? OUTSIDE[name]! : null;
  return row && (row.when?.(args) ?? true) ? row : null;
}

/** An answer that does not say it is no yes. */
export function roomIsShut(answer: unknown): boolean {
  const result = answer as { isError?: unknown; structuredContent?: unknown; content?: Array<{ text?: unknown }> } | null;
  if (!result || result.isError === true) return false;
  try {
    const read = (result.structuredContent ?? JSON.parse(String(result.content?.[0]?.text))) as { room?: { reachable?: unknown } } | null;
    return read?.room?.reachable === false;
  } catch {
    return false;
  }
}

/** By app, the argument that names a thing and the app's own read of it (`modules/suite-waiting/about.ts`). */
export const READS: Readonly<Record<string, Readonly<Record<string, readonly [tool: string, param: string]>>>> = {
  arctic: { meeting_id: ["get_meeting", "meeting_id"] },
  corsac: { document_id: ["get_document", "document_id"], template_id: ["get_template", "template_id"] },
  culpeo: { id: ["get_conversation", "id"] },
  fennec: { dealId: ["get_deal", "id"], taskId: ["get_task", "taskId"], partnerId: ["get_partner", "id"], quoteId: ["get_quote", "quoteId"], contactId: ["get_contact", "id"] },
  library: { page_id: ["read_page", "page_id"], room: ["read_room", "room"] },
  pampas: { formId: ["list_forms", ""] },
  sechura: { record: ["get_record", "record"] },
  pulse: { workstreamId: ["get_workstream", "id"] },
};
export const WAITING_TOOL_NAME = "foxden_list_waiting";

export interface WaitingView {
  id: string;
  tool: string;
  does: string;
  status: "waiting" | "running" | "done" | "failed" | "declined";
  askedAt: string;
  decidedAt: string | null;
  answer: string | null;
}

export async function listWaitingTool(deps: { waiting?: WaitingStore }): Promise<unknown> {
  if (!deps.waiting) return textResult("Nothing waits for a person on this connection.");
  const calls = await deps.waiting.list();
  const said = { waiting: "waits for the person", running: "approved, and its end is not known: look in the app", done: "approved and sent", failed: "approved, and did not go through", declined: "declined" };
  const lines = calls.map((c) => `- ${c.id} ${c.tool} (${c.does}), asked ${c.askedAt}: ${said[c.status]}${c.answer ? `. Answer: ${c.answer}` : ""}`);
  return textResult([lines.length ? lines.join("\n") : "Nothing waits, and nothing was decided this week.", `The person decides at ${deps.waiting.url}. No tool can.`].join("\n"));
}

export interface WaitingStore {
  /** On unless an Owner turned it off. */
  on(): Promise<boolean>;
  /** The same one asked twice is one row; null when this person already has too many waiting. */
  keep(call: { tool: string; does: string; arguments: Record<string, unknown> }): Promise<{ id: string; again: boolean } | null>;
  list(): Promise<WaitingView[]>;
  url: string;
}
