/**
 * The Corsac signing step's words and lists that screens draw as well as the server checks.
 * Pure, so a client component may import it.
 */

/**
 * What can fill a template's text field (the step's field map): something the room, its client or the
 * signatory knows, the organisation's name, the day it is sent, or a fixed text the owner types.
 */
export const FIELD_SOURCES = [
  "client.name",
  "room.name",
  "room.preparedFor",
  "room.contact",
  "signatory.name",
  "signatory.email",
  "signatory.company",
  "signatory.role",
  "organisation.name",
  "date.today",
  "text",
] as const;
export type FieldSource = (typeof FIELD_SOURCES)[number];

export const FIELD_SOURCE_WORDS: Record<FieldSource, string> = {
  "client.name": "Who the work is for (the space's name where its type is for one party, else who the room is for)",
  "room.name": "The room's name",
  "room.preparedFor": "Who the room is prepared for",
  "room.contact": "The room's contact address",
  "signatory.name": "The signatory's name",
  "signatory.email": "The signatory's email",
  "signatory.company": "The signatory's company",
  "signatory.role": "The signatory's role",
  "organisation.name": "Your organisation's name",
  "date.today": "The day it is sent",
  text: "Text you type",
};

/** The events to register for Library's webhook in Corsac (Settings, Webhooks there). Anything else it is sent is answered and ignored. */
export const WEBHOOK_EVENTS = ["document.completed", "document.voided", "document.declined", "document.expired"] as const;

/** What Corsac's word for a document (the step's state, `gate_states.why`) means, for whoever reads it. */
export const STATUS_WORDS: Record<string, string> = {
  preparing: "being made in Corsac",
  pending: "sent, waiting for the signature",
  completed: "signed",
  voided: "voided in Corsac",
  declined: "declined in Corsac",
  expired: "expired in Corsac",
  gone: "no longer in Corsac for Vulpes' key",
  failed: "not made in Corsac",
  draft: "a draft in Corsac, not sent",
};

/** Words that mean a document will not be signed: the owner sends a new one. */
export const CLOSED = new Set(["voided", "declined", "expired", "gone", "failed", "draft"]);

/** The most times one invitee may name someone else to sign a step's document. */
export const MAX_NOMINATIONS = 3;
