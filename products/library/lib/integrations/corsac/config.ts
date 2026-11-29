/**
 * A "sign a document in Corsac" step's settings (design §11.4), all of them the room
 * owner's: the template (any one the organisation shares in Corsac), which of its roles the signatory
 * fills and who that is, a person for each other role, what fills each text field, whether the signatory
 * may pass it on in Corsac, and whether another invitee may name a different signatory. Nothing here is
 * Codefox's: no template, role or wording is built in.
 */
import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod/v3";
import type { DbOrTx } from "@/lib/db/client";
import { invitees, type OpensFor } from "@/lib/db/schema";
import { normaliseAddress } from "@/lib/outsiders/verify";
import type { ConfigureContext, FormValues } from "@/lib/rooms/gate/steps/step";
import { wordingFrom, wordingShape } from "@/lib/rooms/gate/steps/wording";
import { RoomRefusal } from "@/lib/rooms/rooms";
import { connection, CorsacError } from "./client";
import { templateDetail } from "./templates";
import { FIELD_SOURCES } from "./words";

const name = z.string().min(1).max(200);
const email = z.string().min(3).max(320);

export const documentSettings = z.object({
  templateId: z.string().min(1).max(200),
  /** The template's title as Corsac gave it when the step was saved (the owner's screens and the document's own title). */
  templateTitle: z.string().min(1).max(300),
  testMode: z.boolean(),
  /** The template's role the signatory fills: a signer. */
  signatoryRole: name,
  /** The invitee who signs for everyone; null when each person signs their own. */
  signatoryId: z.string().min(1).nullable(),
  /** Every other role of the template, bound to a person the step names (a countersigner, a copy). */
  others: z.array(z.object({ roleName: name, name, email })).max(20),
  /** What fills each of the template's text fields that is filled at all. */
  fields: z.array(z.object({ fieldId: z.string().min(1).max(200), label: z.string().max(200).nullable(), from: z.enum(FIELD_SOURCES), text: z.string().max(500).optional() })).max(100),
  /** Corsac's own delegation: the signatory may pass their part to someone else there (founder: on). */
  delegate: z.boolean(),
  /** Another invitee may name a different signatory (founder: an owner option, off by default). */
  nominate: z.boolean(),
});
export type DocumentSettings = z.infer<typeof documentSettings>;

/** The step's settings. Without `document` (saved while Corsac was not connected) it is not ready. */
export const corsacSignSchema = z.object({ ...wordingShape, document: documentSettings.optional() });
export type CorsacSignConfig = z.infer<typeof corsacSignSchema>;

/** What decides what a document is and whom it waits on: a change to any of it sends a new one to whoever has not signed. */
export function definingOf(config: unknown, opensFor: OpensFor): string | null {
  const parsed = corsacSignSchema.safeParse(config);
  const d = parsed.success ? parsed.data.document : undefined;
  if (!d) return null;
  return JSON.stringify({ opensFor, templateId: d.templateId, signatoryRole: d.signatoryRole, signatoryId: opensFor === "everyone" ? d.signatoryId : null, others: d.others, fields: d.fields, delegate: d.delegate });
}

/** What the owner's form sends (one JSON field, as the questions step does). */
const formShape = z.object({
  templateId: z.string(),
  signatoryRole: z.string(),
  signatoryId: z.string().nullable().optional(),
  others: z.array(z.object({ roleName: z.string(), name: z.string(), email: z.string() })).default([]),
  fields: z.array(z.object({ fieldId: z.string(), from: z.string(), text: z.string().optional() })).default([]),
  delegate: z.boolean().default(true),
  nominate: z.boolean().default(false),
});

const refuse = (message: string): never => {
  throw new RoomRefusal(message);
};

async function liveInvitee(db: DbOrTx, roomId: string, organisationId: string, id: string) {
  const [row] = await db
    .select({ id: invitees.id })
    .from(invitees)
    .where(and(eq(invitees.organisationId, organisationId), eq(invitees.roomId, roomId), eq(invitees.id, id), isNull(invitees.revokedAt)));
  return row ?? null;
}

/**
 * The settings from the owner's form, checked against Corsac (the template is one Library's key sees, the
 * roles are its own) and the room (the signatory is one of its invitees). While Corsac is not connected
 * only the wording is saved, and whatever document the step had stays as it was.
 */
export async function configureCorsacSign(raw: FormValues, { db, room, before }: ConfigureContext): Promise<CorsacSignConfig> {
  const wording = wordingFrom(raw);
  const kept = corsacSignSchema.safeParse(before);
  const conn = connection();
  if (!conn || !(raw.document ?? "").trim()) {
    if (conn) refuse("Choose the template the document is made from.");
    return { ...wording, ...(kept.success && kept.data.document ? { document: kept.data.document } : {}) };
  }

  let form: z.infer<typeof formShape>;
  try {
    form = formShape.parse(JSON.parse(raw.document!));
  } catch {
    return refuse("The document's settings did not arrive whole. Reload the page and try again.");
  }
  if (!form.templateId) refuse("Choose the template the document is made from.");

  let template;
  try {
    template = await templateDetail(conn, form.templateId);
  } catch (err) {
    if (err instanceof CorsacError && err.status === 404)
      refuse("Corsac does not show that template to Vulpes. Share it with the whole organisation in Corsac. If it is shared, connect the two again: in Foxden Admin, open Server, Products and choose Connect the products.");
    return refuse("Corsac did not answer, so the template could not be checked. Try again in a moment.");
  }

  const signer = template.roles.find((r) => r.roleName === form.signatoryRole);
  if (!signer || signer.role !== "signer") refuse("Choose the template's role the signatory signs as: one of its signers.");

  const others = template.roles
    .filter((r) => r.roleName !== form.signatoryRole)
    .map((r) => {
      const given = form.others.find((o) => o.roleName === r.roleName);
      const who = (given?.name ?? "").replace(/\s+/g, " ").trim();
      const address = normaliseAddress(given?.email ?? "");
      if (!who || who.length > 200) refuse(`Name the person who is "${r.roleName}" on this template.`);
      if (!address) refuse(`Give an email address for "${r.roleName}".`);
      return { roleName: r.roleName, name: who, email: address! };
    });

  const fields = form.fields
    .filter((f) => f.from)
    .map((f) => {
      const known = template.fields.find((t) => t.id === f.fieldId);
      if (!known) refuse("A field in the map is not on this template any more. Choose the template again.");
      const from = FIELD_SOURCES.find((s) => s === f.from) ?? refuse("Choose what fills each field.");
      const text = (f.text ?? "").trim();
      if (from === "text" && !text) refuse(`Type the text for "${known!.label ?? "the field"}", or choose something else to fill it.`);
      if (text.length > 500) refuse("A field's text is at most 500 characters.");
      return { fieldId: known!.id, label: known!.label, from, ...(from === "text" ? { text } : {}) };
    });

  const opensFor: OpensFor = raw.opensFor === "each_person" ? "each_person" : "everyone";
  let signatoryId: string | null = null;
  if (opensFor === "everyone") {
    const chosen = (form.signatoryId ?? "").trim();
    if (!chosen) refuse("Choose who signs for everyone: invite them to the room first if they are not listed.");
    if (!(await liveInvitee(db, room.id, room.organisationId, chosen))) refuse("The signatory must be someone invited to this room.");
    signatoryId = chosen;
  }

  return {
    ...wording,
    document: { templateId: template.id, templateTitle: template.title, testMode: template.testMode, signatoryRole: form.signatoryRole, signatoryId, others, fields, delegate: form.delegate, nominate: opensFor === "everyone" && form.nominate },
  };
}
