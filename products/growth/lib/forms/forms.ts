import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, lt, or, sql, type SQL } from "drizzle-orm";
import { clampLimit } from "@codefox/shared/list/params.ts";
import type { Refused } from "@/lib/access/manage";
import { cleanTag } from "@/lib/audience/contacts";
import { writeAudit } from "@/lib/audit/write";
import { gaveInstant, sameInstant } from "@/lib/time/instant";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import { companyName } from "@/lib/company/name";
import { env } from "@/lib/config/env";
import type { Db, DbOrTx, Tx } from "@/lib/db/client";
import { contacts, formSignups, forms, instanceSettings, topics, type FormField, type FormFieldKind, type FormFieldMeasure, type SignupBlock, type SignupEvidence, type SignupState } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { mustAsk, type Via } from "@/lib/outward/hold";
import { closeFormChange, formIsLive, holdFormChange, PAMPAS_HELD_PARTS, PART_WORDS, PUBLIC_FORM_PARTS, type FormChangeRow, type PampasHeldPart, type PublicFormPart } from "./held-changes";
import { isPracticePampasKey } from "./pampas-link";
import { askedOff, tellFormAsked } from "./switched-off";
import { placeShowsForms, requestPampasSync } from "./ask-pampas";
import { newPublicKey } from "./tokens";
import { defaultWording, FORM_ASK_REFUSE, FORM_LIMITS, FORM_MEASURE_REFUSE, FORM_RECORD_COPY, FORM_REFUSE, POSTS_COPY, POSTS_REFUSE, PUBLIC_FORM_COPY } from "./words";
import { FIELD_MEASURES, PROFILE_LIMITS } from "./profile";
import { readAddressFields } from "./params";
import { addsDestination, postsWidenRefused, readPostDestinations } from "./posts";

/**
 * Anyone who can use Growth makes and edits forms; archiving one is a manager's, and so is turning confirmation off
 * for a form where the workspace confirms by default.
 */

export type FormRow = typeof forms.$inferSelect;

export interface FormInput {
  name?: unknown;
  title?: unknown;
  intro?: unknown;
  buttonLabel?: unknown;
  topicMode?: unknown;
  topicIds?: unknown;
  fields?: unknown;
  consentWording?: unknown;
  confirm?: unknown;
  afterKind?: unknown;
  afterMessage?: unknown;
  afterUrl?: unknown;
  tags?: unknown;
  allowedOrigins?: unknown;
  /** Whether it asks about ads (the paid area's tick, never ticked for anyone). Asking sends nothing: not held. */
  asksAds?: unknown;
  /** A box beside the consent wording that must be ticked; without one (the default), pressing the button is the yes. */
  askTick?: unknown;
  /** `pampas`: a Pampas form's Growth destination delivers to it, and it has no page of its own (`lib/forms/pampas.ts`). */
  kind?: "growth" | "pampas";
  /** How many fields that are not "always" a person is shown at a time, 1 to 5, or null. */
  newAtOnce?: unknown;
  /** The page address's parameters it keeps, `[{ param, field }]`, at most 5. */
  addressFields?: unknown;
  /** The destinations it posts its sign-ups in. */
  signupDestinationIds?: unknown;
  leaveOutPeople?: unknown;
}

/** What a form of kind pampas keeps as its wording: each sign-up keeps the words the person saw beside the box. */
export const PAMPAS_WORDING = "The words beside the Pampas form's agreement box, as each person saw them.";

const FIELD_LABELS: Record<Exclude<FormFieldKind, "attribute">, string> = { first_name: "First name", last_name: "Last name", company: "Company" };
const FIELD_KINDS: readonly FormFieldKind[] = ["first_name", "last_name", "company", "attribute"];

const refused = (v: unknown): v is Refused => typeof v === "object" && v !== null && "error" in v;
const oneLine = (raw: unknown): string => (typeof raw === "string" ? raw.replace(/\s+/g, " ").trim() : "");

function text(raw: unknown, what: string, max: number, opts: { required?: boolean; lines?: boolean } = {}): string | Refused {
  const value = opts.lines ? (typeof raw === "string" ? raw.trim() : "") : oneLine(raw);
  if (opts.required && !value) return { error: `Write the ${what}.` };
  if (value.length > max) return { error: `Keep the ${what} under ${max} characters.` };
  return value;
}

/**
 * An https origin, nothing after it. A developer's own machine only off production: on a real server it would let any
 * page a visitor serves on their own machine frame the form and post to it.
 */
export function readOrigin(raw: unknown, production: boolean = env().NODE_ENV === "production"): string | Refused {
  const value = oneLine(raw).replace(/\/+$/, "");
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return { error: `"${value}" is not a site's address. Give it as https://www.example.com.` };
  }
  const local = !production && url.protocol === "http:" && (url.hostname === "localhost" || url.hostname === "127.0.0.1");
  if (url.protocol !== "https:" && !local) return { error: `${value} is not https: a form is embedded only on https sites.` };
  if (url.username || url.password || (url.pathname !== "/" && url.pathname !== "") || url.search || url.hash) return { error: `Give only the site, as ${url.protocol}//${url.host}, with nothing after it.` };
  return url.origin;
}

function readFields(raw: unknown): FormField[] | Refused {
  if (!Array.isArray(raw)) return { error: "fields is a list of { field, key?, label?, required? }." };
  if (raw.length > FORM_LIMITS.fields) return { error: `A form asks at most ${FORM_LIMITS.fields} things beyond the address.` };
  const out: FormField[] = [];
  const seen = new Set<string>();
  for (const item of raw as Array<Record<string, unknown>>) {
    const field = item?.field as FormFieldKind;
    if (!FIELD_KINDS.includes(field)) return { error: 'Each field is "first_name", "last_name", "company" or "attribute" (with its key).' };
    let key: string | undefined;
    if (field === "attribute") {
      key = oneLine(item.key);
      if (!key || key.length > 60) return { error: "Name the attribute a field fills (key), in under 60 characters." };
    }
    const id = field === "attribute" ? `attr:${key!.toLowerCase()}` : field;
    if (seen.has(id)) return { error: `The form asks for ${key ?? FIELD_LABELS[field as Exclude<FormFieldKind, "attribute">]} twice.` };
    seen.add(id);
    const label = oneLine(item.label) || (field === "attribute" ? key! : FIELD_LABELS[field]);
    if (label.length > FORM_LIMITS.label) return { error: `Keep each field's label under ${FORM_LIMITS.label} characters.` };
    const ask = item.ask ?? "always";
    if (ask !== "always" && ask !== "unknown" && ask !== "from_signup") return { error: FORM_ASK_REFUSE.ask };
    let fromSignup: number | undefined;
    if (ask === "from_signup") {
      const n = item.from_signup ?? item.fromSignup;
      if (typeof n !== "number" || !Number.isInteger(n) || n < PROFILE_LIMITS.fromSignup.min || n > PROFILE_LIMITS.fromSignup.max) return { error: FORM_ASK_REFUSE.fromSignup(label) };
      fromSignup = n;
    }
    const measures = item.measures ?? undefined;
    if (measures !== undefined && (field !== "attribute" || !FIELD_MEASURES.includes(measures as FormFieldMeasure))) return { error: FORM_MEASURE_REFUSE };
    out.push({ field, ...(key ? { key } : {}), label, required: item.required === true, ...(ask !== "always" ? { ask } : {}), ...(fromSignup ? { fromSignup } : {}), ...(measures ? { measures: measures as FormFieldMeasure } : {}) });
  }
  if (out.filter((f) => f.field === "attribute").length > FORM_LIMITS.attributes) return { error: `A form asks for at most ${FORM_LIMITS.attributes} attributes.` };
  return out;
}

async function readTopics(dbx: DbOrTx, mode: string, raw: unknown): Promise<string[] | Refused> {
  const ids = Array.isArray(raw) ? [...new Set(raw.map((v) => oneLine(v)).filter(Boolean))] : [];
  if (ids.length === 0) return { error: "Choose the topic people join: list_topics, or the Topics page, names them." };
  if (mode === "one" && ids.length !== 1) return { error: "A form where people join one topic names exactly one; to let them choose, set topic_mode to choose." };
  if (ids.length > FORM_LIMITS.topics) return { error: `A form offers at most ${FORM_LIMITS.topics} topics.` };
  const found = await dbx.select({ id: topics.id, name: topics.name, archivedAt: topics.archivedAt }).from(topics).where(inArray(topics.id, ids));
  for (const id of ids) {
    const t = found.find((f) => f.id === id);
    if (!t) return { error: `No topic has the id "${id}": list_topics, or the Topics page, names them.` };
    if (t.archivedAt) return { error: `${t.name} is archived: nobody can subscribe to it. Choose a live topic.` };
  }
  return ids;
}

function readTags(raw: unknown): string[] | Refused {
  if (!Array.isArray(raw)) return { error: "tags is a list of words." };
  const tags = [...new Set(raw.map((t) => cleanTag(String(t))).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  if (tags.length > FORM_LIMITS.tags) return { error: `A form adds at most ${FORM_LIMITS.tags} tags.` };
  if (tags.some((t) => t.length > FORM_LIMITS.tag)) return { error: `Keep each tag under ${FORM_LIMITS.tag} characters.` };
  return tags;
}

/** Checked as a whole: a redirect must go to one of the form's own sites. */
export async function readChange(dbx: DbOrTx, base: FormRow, input: FormInput): Promise<Refused | Partial<typeof forms.$inferInsert>> {
  const set: Partial<typeof forms.$inferInsert> = {};
  const take = <T>(v: T | Refused, apply: (v: T) => void): Refused | null => (refused(v) ? v : (apply(v), null));
  const problems: Array<Refused | null> = [];
  if (input.name !== undefined) problems.push(take(text(input.name, "form's name", FORM_LIMITS.name, { required: true }), (v) => (set.name = v)));
  if (input.title !== undefined) problems.push(take(text(input.title, "heading", FORM_LIMITS.title, { required: true }), (v) => (set.title = v)));
  if (input.intro !== undefined) problems.push(take(text(input.intro, "words under the heading", FORM_LIMITS.intro, { lines: true }), (v) => (set.intro = v)));
  if (input.buttonLabel !== undefined) problems.push(take(text(input.buttonLabel, "button's words", FORM_LIMITS.button, { required: true }), (v) => (set.buttonLabel = v)));
  if (input.consentWording !== undefined) problems.push(take(text(input.consentWording, "consent wording", FORM_LIMITS.wording, { required: true, lines: true }), (v) => (set.consentWording = v)));
  if (input.afterMessage !== undefined) problems.push(take(text(input.afterMessage, "message after signing up", FORM_LIMITS.message, { lines: true }), (v) => (set.afterMessage = v)));
  const first = problems.find(Boolean);
  if (first) return first;
  if (input.topicMode !== undefined) {
    if (input.topicMode !== "one" && input.topicMode !== "choose") return { error: 'topic_mode is "one" (everyone joins the one topic) or "choose" (they tick the ones they want).' };
    set.topicMode = input.topicMode;
  }
  if (input.topicIds !== undefined || input.topicMode !== undefined) {
    const ids = await readTopics(dbx, set.topicMode ?? base.topicMode, input.topicIds ?? base.topicIds);
    if (refused(ids)) return ids;
    set.topicIds = ids;
  }
  if (input.fields !== undefined) {
    const fields = readFields(input.fields);
    if (refused(fields)) return fields;
    set.fields = fields;
  }
  if (input.newAtOnce !== undefined) {
    const n = input.newAtOnce === 0 ? null : input.newAtOnce;
    if (n !== null && (typeof n !== "number" || !Number.isInteger(n) || n < PROFILE_LIMITS.newAtOnce.min || n > PROFILE_LIMITS.newAtOnce.max)) return { error: FORM_ASK_REFUSE.newAtOnce };
    set.newAtOnce = n;
  }
  if (input.addressFields !== undefined || (input.fields !== undefined && base.addressFields.length)) {
    // Read against the fields the form will have: a parameter may not be one of them.
    const kept = readAddressFields(input.addressFields ?? base.addressFields, set.fields ?? base.fields);
    if (refused(kept)) return kept;
    if (input.addressFields !== undefined) set.addressFields = kept;
  }
  if (input.signupDestinationIds !== undefined) {
    const ids = await readPostDestinations(dbx, input.signupDestinationIds);
    if (refused(ids)) return ids;
    set.signupDestinationIds = ids;
  }
  if (input.leaveOutPeople !== undefined) {
    if (typeof input.leaveOutPeople !== "boolean") return { error: `leave_out_people is true (its sign-up posts leave out who signed up) or false (they name ${POSTS_COPY.signupsNamed}).` };
    set.leaveOutPeople = input.leaveOutPeople;
  }
  if (input.confirm !== undefined) {
    if (typeof input.confirm !== "boolean") return { error: "confirm is true (confirm by email) or false." };
    set.confirm = input.confirm;
  }
  if (input.asksAds !== undefined) {
    if (typeof input.asksAds !== "boolean") return { error: "asks_ads is true (the form asks about ads, a tick never ticked for anyone) or false." };
    set.asksAds = input.asksAds;
  }
  if (input.askTick !== undefined) {
    if (typeof input.askTick !== "boolean") return { error: "ask_tick is true (a box beside the consent wording that must be ticked) or false (pressing the button is the yes)." };
    set.askTick = input.askTick;
  }
  if (input.tags !== undefined) {
    const tags = readTags(input.tags);
    if (refused(tags)) return tags;
    set.tags = tags;
  }
  if (input.allowedOrigins !== undefined) {
    if (!Array.isArray(input.allowedOrigins)) return { error: "allowed_origins is a list of sites, such as https://www.example.com." };
    const origins: string[] = [];
    for (const raw of input.allowedOrigins) {
      if (!oneLine(raw)) continue;
      const o = readOrigin(raw);
      if (refused(o)) return o;
      if (!origins.includes(o)) origins.push(o);
    }
    if (origins.length > FORM_LIMITS.origins) return { error: `A form names at most ${FORM_LIMITS.origins} sites.` };
    set.allowedOrigins = origins;
  }
  if (input.afterKind !== undefined) {
    if (input.afterKind !== "message" && input.afterKind !== "redirect") return { error: 'after is "message" (a message on the page) or "redirect" (to a page on one of your sites).' };
    set.afterKind = input.afterKind;
  }
  if (input.afterUrl !== undefined) set.afterUrl = oneLine(input.afterUrl) || null;
  const kind = set.afterKind ?? base.afterKind;
  const url = set.afterUrl !== undefined ? set.afterUrl : base.afterUrl;
  if (kind === "redirect") {
    if (!url) return { error: "Give the address people go to after signing up (after_url)." };
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return { error: `"${url}" is not a web address.` };
    }
    const origins = set.allowedOrigins ?? base.allowedOrigins;
    if (parsed.protocol !== "https:") return { error: "People go only to an https address after signing up." };
    if (!origins.includes(parsed.origin)) return { error: `${parsed.origin} is not one of this form's sites. Add it to the sites that may embed the form first: people go only to a page on one of them.` };
  }
  return set;
}

/** One form, or null. */
export async function getForm(dbx: DbOrTx, id: string): Promise<FormRow | null> {
  const [row] = await dbx.select().from(forms).where(eq(forms.id, id)).limit(1);
  return row ?? null;
}

/** A form by its public key, archived or not (the public page says which), or null. A Pampas form has no page: null. */
export async function formByKey(dbx: DbOrTx, key: string): Promise<FormRow | null> {
  if (!/^[a-z0-9]{6,20}$/.test(key)) return null;
  const [row] = await dbx.select().from(forms).where(and(eq(forms.publicKey, key), eq(forms.kind, "growth"))).limit(1);
  return row ?? null;
}

/**
 * Where the workspace confirms by default, a form made with confirmation off is a manager's. While the hold is on,
 * one a tool makes (`via: "tool"`, or anything an agent asks) is made switched off and waits for a person.
 */
/** A form fed by Pampas always confirms by email: a public Pampas form must never subscribe an address outright. */
export const PAMPAS_CONFIRMS = "A form fed by Pampas always confirms by email: anyone can type an address into a public Pampas form.";

export async function createForm(db: Db, by: User, given: FormInput, opts: { via: Via; note?: unknown }): Promise<Refused | FormRow> {
  // Left out, the tick starts where a followed Compliance preset holds it; confirming follows the workspace's own
  // default for new forms, which a preset sets.
  const input = given;
  if (input.kind === "pampas" && input.confirm === false) return { error: PAMPAS_CONFIRMS };
  const confirmsByDefault = await formsConfirmDefault(db);
  if (input.confirm === false && confirmsByDefault && !canManage(by)) return { error: FORM_REFUSE.confirmOff };
  const name = text(input.name ?? "Newsletter sign-up", "form's name", FORM_LIMITS.name, { required: true });
  if (refused(name)) return name;
  let topicIds = input.topicIds;
  if (topicIds === undefined) {
    const [first] = await db.select({ id: topics.id }).from(topics).where(isNull(topics.archivedAt)).orderBy(topics.createdAt, topics.id).limit(1);
    if (!first) return { error: "Add a topic first: a form signs people up to one." };
    topicIds = [first.id];
  }
  const pampas = input.kind === "pampas";
  // A Pampas form joins a person to every topic it names: the person agreed in Pampas, and chose nothing here.
  const mode = pampas || input.topicMode === "choose" ? "choose" : "one";
  const ids = await readTopics(db, mode, topicIds);
  if (refused(ids)) return ids;
  const names = (await db.select({ id: topics.id, name: topics.name }).from(topics).where(inArray(topics.id, ids))).sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id)).map((t) => t.name);
  const base: FormRow = {
    id: newId("frm"),
    publicKey: newPublicKey(),
    name,
    title: `Sign up for ${names.join(" and ")}`.slice(0, FORM_LIMITS.title),
    intro: "",
    buttonLabel: "Sign up",
    topicMode: mode,
    topicIds: ids,
    fields: [{ field: "first_name", label: "First name", required: false }],
    consentWording: defaultWording(await companyName(db), names),
    // A Pampas form always confirms (PAMPAS_CONFIRMS); a form of Growth's takes the workspace's default.
    confirm: input.kind === "pampas" || confirmsByDefault,
    afterKind: "message",
    afterMessage: PUBLIC_FORM_COPY.defaultMessage,
    afterUrl: null,
    tags: [],
    allowedOrigins: [],
    captchaUntil: null,
    mailHeldUntil: null,
    createdBy: by.id,
    updatedBy: by.id,
    archivedBy: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    archivedAt: null,
    kind: pampas ? "pampas" : "growth",
    pampasForm: null,
    pampasLastAt: null,
    switchedOffAt: null,
    askedBy: null,
    askedAt: null,
    askNote: null,
    asksAds: false,
    askTick: false,
    newAtOnce: null,
    addressFields: [],
    signupDestinationIds: [],
    leaveOutPeople: false,
    pampasOriginsSent: null,
  };
  if (pampas) {
    // Nothing hosted: its title is its name, its answers whatever the destination maps, its wording each person's own.
    Object.assign(base, {
      title: name.slice(0, FORM_LIMITS.title),
      fields: [
        { field: "first_name", label: "First name", required: false },
        { field: "last_name", label: "Last name", required: false },
        { field: "company", label: "Company", required: false },
      ],
      consentWording: PAMPAS_WORDING,
    });
  }
  const change = await readChange(db, base, pampas ? { confirm: input.confirm, afterMessage: input.afterMessage, tags: input.tags } : { ...input, name: undefined, topicIds: undefined, topicMode: undefined });
  if (refused(change)) return change;
  // A form that posts its sign-ups somewhere is a manager's, and a tool's waits for a person while the hold is on.
  const widens = await postsWidenRefused(db, by, opts.via, (change.signupDestinationIds ?? []).length > 0, POSTS_REFUSE.formHeld);
  if (widens) return widens;
  // A form is public the moment it takes sign-ups: one a tool makes while the hold is on waits for a person, switched off.
  const asks = !pampas && (await mustAsk(db, by, opts.via));
  return db.transaction(async (tx) => {
    const [row] = await tx.insert(forms).values({ ...base, ...change, ...(asks ? askedOff(by, opts.note, base.createdAt) : {}) }).returning();
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "form.created", targetType: "form", targetId: row!.id, meta: { confirm: row!.confirm, ...(pampas ? { kind: "pampas" } : {}), ...(asks ? { switched_off: true } : {}) } });
    if (asks) await tellFormAsked(tx, by, row!);
    // Its Pampas form is made by a job, once the form is live (a form waiting for a person is made when they turn it on).
    if (!pampas && !asks) await requestPampasSync(tx, row!.id);
    return row!;
  });
}

/**
 * Turning confirmation off is a manager's where the workspace confirms new forms by default. While the hold is on, a
 * tool's change to a live form's public parts waits for a person; what only Growth's people see changes at once.
 * Every caller says `via`: nothing is held, or let through, by default.
 */
export async function updateForm(
  db: Db,
  by: User,
  id: string,
  input: FormInput,
  opts: { via: Via; note?: unknown; ifUpdatedAt?: unknown },
): Promise<Refused | { form: FormRow; changed: string[]; waiting: { id: string; fields: string[] } | null }> {
  return db.transaction((tx) => updateFormIn(tx, by, id, input, opts));
}

/** In the caller's transaction, so Compliance's presets apply all or nothing. */
export async function updateFormIn(
  tx: Tx,
  by: User,
  id: string,
  input: FormInput,
  opts: { via: Via; note?: unknown; ifUpdatedAt?: unknown },
): Promise<Refused | { form: FormRow; changed: string[]; waiting: { id: string; fields: string[] } | null }> {
  if (gaveInstant(opts.ifUpdatedAt)) await tx.select({ id: forms.id }).from(forms).where(eq(forms.id, id)).for("update");
  const current = await getForm(tx, id);
  if (!current) return { error: FORM_REFUSE.notFound };
  if (current.archivedAt) return { error: FORM_REFUSE.archived };
  if (gaveInstant(opts.ifUpdatedAt) && !sameInstant(opts.ifUpdatedAt, current.updatedAt)) return { error: FORM_REFUSE.stale };
  if (input.confirm === false && current.kind === "pampas") return { error: PAMPAS_CONFIRMS };
  if (input.confirm === false && current.confirm && !canManage(by) && (await formsConfirmDefault(tx))) return { error: FORM_REFUSE.confirmOff };
  const change = await readChange(tx, current, input);
  if (refused(change)) return change;
  // Adding a destination its sign-ups post in is a manager's, and a tool's waits for a person while the hold is on;
  // taking one off is anyone's. Turning Leave out people off while it posts somewhere carries people again, held the
  // same way.
  const posting = change.signupDestinationIds ?? current.signupDestinationIds;
  const carriesAgain = change.leaveOutPeople === false && current.leaveOutPeople && posting.length > 0;
  const widens = await postsWidenRefused(tx, by, opts.via, carriesAgain || (change.signupDestinationIds !== undefined && addsDestination(current.signupDestinationIds, change.signupDestinationIds)), POSTS_REFUSE.formHeld);
  if (widens) return widens;
  const all = (Object.keys(change) as Array<keyof typeof change>).filter((k) => JSON.stringify(change[k]) !== JSON.stringify(current[k as keyof FormRow])).sort();
  if (all.length === 0) return { form: current, changed: [], waiting: null };
  // Once the form is made on Pampas, Pampas holds what a visitor reads: a change to that is refused here, never taken
  // and left unshown.
  if (current.kind === "growth" && current.pampasForm) {
    if (all.includes("confirm") && change.confirm === false) return { error: FORM_RECORD_COPY.alwaysConfirms };
    const theirs = all.filter((k): k is PampasHeldPart => (PAMPAS_HELD_PARTS as readonly string[]).includes(k) && (k !== "topicIds" || current.topicMode === "choose"));
    if (theirs.length > 0) return { error: FORM_RECORD_COPY.pampasHolds(theirs.map((k) => PART_WORDS[k]), isPracticePampasKey(current.pampasForm.key) ? null : (current.pampasForm.editAddress ?? null)) };
  }
  // Turning off asking about ads is stopping, and stopping is never held: it goes at once, whoever asks.
  const isPublic = (k: string): k is PublicFormPart => (PUBLIC_FORM_PARTS as readonly string[]).includes(k) && !(k === "asksAds" && change.asksAds === false);
  const held = formIsLive(current) && all.some(isPublic) && (await mustAsk(tx, by, opts.via)) ? all.filter(isPublic) : [];
  const changed = all.filter((k) => !held.includes(k as PublicFormPart));
  let waiting: FormChangeRow | null = null;
  if (held.length > 0) {
    // What a visitor reads waits for a person; the rest goes now.
    const asked = await holdFormChange(tx, by, current, Object.fromEntries(held.map((k) => [k, input[k as keyof FormInput]])), opts.note);
    if ("error" in asked) return asked;
    waiting = asked;
  }
  if (changed.length === 0) return { form: current, changed: [], waiting: waiting ? { id: waiting.id, fields: waiting.fields.map(columnName) } : null };
  const [row] = await tx
    .update(forms)
    .set({ ...Object.fromEntries(changed.map((k) => [k, change[k]])), updatedBy: by.id, updatedAt: new Date() })
    .where(and(eq(forms.id, id), isNull(forms.archivedAt)))
    .returning();
  if (!row) return { error: FORM_REFUSE.archived };
  if (changed.includes("allowedOrigins")) await placeShowsForms(tx, id);
  const columns = changed.map(columnName);
  await writeAudit(tx, {
    actor: { type: "user", id: by.id },
    action: "form.updated",
    targetType: "form",
    targetId: id,
    meta: { fields: columns.join(","), ...(changed.includes("confirm") ? { confirm: row.confirm } : {}) },
  });
  return { form: row, changed: columns, waiting: waiting ? { id: waiting.id, fields: waiting.fields.map(columnName) } : null };
}

/** The workspace's default for a new form: whether it confirms each address by email. Off unless a manager turned it on. */
export async function formsConfirmDefault(dbx: DbOrTx): Promise<boolean> {
  const [row] = await dbx.select({ on: instanceSettings.formsConfirmDefault }).from(instanceSettings).where(eq(instanceSettings.id, "default")).limit(1);
  return row?.on ?? false;
}

/** Settings, Sending > New sign-up forms, as its switch and `set_forms_default` change it: a manager's. */
export async function setFormsConfirmDefault(db: Db, by: User, on: unknown): Promise<Refused | { on: boolean; changed: boolean }> {
  return db.transaction((tx) => setFormsConfirmDefaultIn(tx, by, on));
}

/** In the caller's transaction, so Compliance's presets apply all or nothing. */
export async function setFormsConfirmDefaultIn(tx: Tx, by: User, on: unknown): Promise<Refused | { on: boolean; changed: boolean }> {
  if (!canManage(by)) return { error: FORM_REFUSE.defaultManage };
  if (typeof on !== "boolean") return { error: "confirm is true (new forms confirm each address by email) or false." };
  if ((await formsConfirmDefault(tx)) === on) return { on, changed: false };
  await tx.update(instanceSettings).set({ formsConfirmDefault: on, updatedAt: new Date() }).where(eq(instanceSettings.id, "default"));
  await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "forms.confirm_default_set", targetType: "settings", meta: { on } });
  return { on, changed: true };
}

const columnName = (k: string): string => k.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);

/** Archive a form, for a person who can manage Growth: its page says it is closed, and it takes no more sign-ups. */
export async function archiveForm(db: Db, by: User, id: string): Promise<Refused | { form: FormRow; changed: boolean }> {
  if (!canManage(by)) return { error: FORM_REFUSE.archive };
  const current = await getForm(db, id);
  if (!current) return { error: FORM_REFUSE.notFound };
  if (current.archivedAt) return { form: current, changed: false };
  return db.transaction(async (tx) => {
    const [row] = await tx.update(forms).set({ archivedAt: new Date(), archivedBy: by.id, updatedAt: new Date() }).where(and(eq(forms.id, id), isNull(forms.archivedAt))).returning();
    if (!row) return { form: current, changed: false };
    await closeFormChange(tx, by, id);
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "form.archived", targetType: "form", targetId: id });
    return { form: row, changed: true };
  });
}

export interface FormStats {
  signups: number;
  confirmed: number;
  pending: number;
  expired: number;
  /** Confirmed of all sign-ups, 0 to 1; null before the first. */
  confirmedShare: number | null;
  lastSignupAt: Date | null;
}

const EMPTY: FormStats = { signups: 0, confirmed: 0, pending: 0, expired: 0, confirmedShare: null, lastSignupAt: null };

export async function formStats(dbx: DbOrTx, formIds: readonly string[]): Promise<Map<string, FormStats>> {
  const out = new Map<string, FormStats>(formIds.map((id) => [id, { ...EMPTY }]));
  if (formIds.length === 0) return out;
  const rows = (await dbx.execute(sql`
    SELECT form_id, count(*)::int AS signups,
      count(*) FILTER (WHERE state = 'confirmed')::int AS confirmed,
      count(*) FILTER (WHERE state = 'pending')::int AS pending,
      count(*) FILTER (WHERE state = 'expired')::int AS expired,
      max(created_at) AS last
    FROM form_signups WHERE form_id IN ${[...formIds]} GROUP BY form_id`)) as unknown as Array<{ form_id: string; signups: number; confirmed: number; pending: number; expired: number; last: string | Date | null }>;
  for (const r of rows) {
    out.set(r.form_id, {
      signups: r.signups,
      confirmed: r.confirmed,
      pending: r.pending,
      expired: r.expired,
      confirmedShare: r.signups ? r.confirmed / r.signups : null,
      lastSignupAt: r.last ? new Date(r.last) : null,
    });
  }
  return out;
}

export interface FormListRow extends FormRow {
  stats: FormStats;
  topicNames: string[];
}

export async function listForms(dbx: DbOrTx, opts: { archived?: boolean } = {}): Promise<FormListRow[]> {
  const rows = await dbx
    .select()
    .from(forms)
    .where(opts.archived ? isNotNull(forms.archivedAt) : isNull(forms.archivedAt))
    .orderBy(desc(forms.updatedAt), desc(forms.id))
    .limit(200);
  const stats = await formStats(dbx, rows.map((r) => r.id));
  const names = await topicNamesOf(dbx, rows.flatMap((r) => r.topicIds));
  return rows.map((r) => ({ ...r, stats: stats.get(r.id) ?? { ...EMPTY }, topicNames: r.topicIds.map((t) => names.get(t) ?? "a topic that is no longer here") }));
}

export async function topicNamesOf(dbx: DbOrTx, ids: readonly string[]): Promise<Map<string, string>> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Map();
  const rows = await dbx.select({ id: topics.id, name: topics.name }).from(topics).where(inArray(topics.id, unique));
  return new Map(rows.map((r) => [r.id, r.name]));
}

export function shareOf(form: Pick<FormRow, "publicKey" | "title" | "allowedOrigins">, baseUrl: string = env().BASE_URL) {
  const link = `${baseUrl}/s/${form.publicKey}`;
  const embed = `${link}?embed=1`;
  const title = form.title.replace(/[&"<>]/g, (c) => ({ "&": "&amp;", '"': "&quot;", "<": "&lt;", ">": "&gt;" })[c]!);
  return {
    link,
    embed,
    iframe: `<iframe src="${embed}" title="${title}" style="width:100%;max-width:520px;height:620px;border:0" loading="lazy"></iframe>`,
    allowedOrigins: form.allowedOrigins,
  };
}

/** A sign-up as a list and a tool show it: never its evidence (the request's address, browser string or wording). */
export interface SignupRow {
  id: string;
  formId: string;
  contactId: string;
  email: string;
  name: string | null;
  state: SignupState;
  topicIds: string[];
  confirmation: "email" | "off" | "email_link";
  notMailable: SignupBlock | null;
  mailsSent: number;
  mailProblem: string | null;
  createdAt: Date;
  confirmedAt: Date | null;
  expiresAt: Date | null;
}

export async function listSignups(
  dbx: DbOrTx,
  formId: string,
  opts: { state?: SignupState; cursor?: string | null; before?: string | null; limit?: number } = {},
): Promise<{ rows: SignupRow[]; next: string | null; prev: string | null; total: number }> {
  const limit = clampLimit(opts.limit, { fallback: 50, max: 200 });
  const where: SQL[] = [eq(formSignups.formId, formId)];
  if (opts.state) where.push(eq(formSignups.state, opts.state));
  const [total] = await dbx.select({ n: sql<number>`count(*)::int` }).from(formSignups).where(and(...where));
  const back = opts.before ? decodeCursor(opts.before) : null;
  const at = !back && opts.cursor ? decodeCursor(opts.cursor) : null;
  if (at) where.push(or(lt(formSignups.createdAt, at.at), and(eq(formSignups.createdAt, at.at), lt(formSignups.id, at.id)))!);
  if (back) where.push(or(gt(formSignups.createdAt, back.at), and(eq(formSignups.createdAt, back.at), gt(formSignups.id, back.id)))!);
  const rows = await dbx
    .select({
      s: {
        id: formSignups.id,
        formId: formSignups.formId,
        contactId: formSignups.contactId,
        state: formSignups.state,
        topicIds: formSignups.topicIds,
        confirmation: sql<"email" | "off" | "email_link">`coalesce(${formSignups.evidence} ->> 'confirmation', 'email')`,
        notMailable: formSignups.notMailable,
        mailsSent: formSignups.mailsSent,
        mailProblem: formSignups.mailProblem,
        createdAt: formSignups.createdAt,
        confirmedAt: formSignups.confirmedAt,
        expiresAt: formSignups.expiresAt,
      },
      email: contacts.email,
      name: sql<string | null>`nullif(btrim(concat_ws(' ', ${contacts.firstName}, ${contacts.lastName})), '')`,
    })
    .from(formSignups)
    .innerJoin(contacts, eq(contacts.id, formSignups.contactId))
    .where(and(...where))
    .orderBy(...(back ? [asc(formSignups.createdAt), asc(formSignups.id)] : [desc(formSignups.createdAt), desc(formSignups.id)]))
    .limit(limit + 1);
  const more = rows.length > limit;
  const read = rows.slice(0, limit);
  const page = (back ? read.reverse() : read).map((r) => ({ ...r.s, email: r.email, name: r.name }));
  const cursorOf = (r: SignupRow | undefined) => (r ? Buffer.from(`${r.createdAt.toISOString()}|${r.id}`).toString("base64url") : null);
  return {
    rows: page,
    total: total?.n ?? 0,
    next: back ? cursorOf(page.at(-1)) : more ? cursorOf(page.at(-1)) : null,
    prev: back ? (more ? cursorOf(page[0]) : null) : at ? cursorOf(page[0]) : null,
  };
}

function decodeCursor(cursor: string): { at: Date; id: string } | null {
  const [iso, id] = Buffer.from(cursor, "base64url").toString("utf8").split("|");
  const at = iso ? new Date(iso) : null;
  return at && !Number.isNaN(at.getTime()) && id ? { at, id } : null;
}

/**
 * For the contact's own page only. No tool, list or export reads this: the request's address and browser string never
 * leave the page.
 */
export async function signupEvidenceOf(dbx: DbOrTx, contactId: string): Promise<Array<{ id: string; formId: string; formName: string; state: SignupState; createdAt: Date; confirmedAt: Date | null; notMailable: SignupBlock | null; evidence: SignupEvidence; topicIds: string[] }>> {
  const rows = await dbx
    .select({ s: formSignups, formName: forms.name })
    .from(formSignups)
    .innerJoin(forms, eq(forms.id, formSignups.formId))
    .where(eq(formSignups.contactId, contactId))
    .orderBy(desc(formSignups.createdAt));
  return rows.map((r) => ({ id: r.s.id, formId: r.s.formId, formName: r.formName, state: r.s.state, createdAt: r.s.createdAt, confirmedAt: r.s.confirmedAt, notMailable: r.s.notMailable, evidence: r.s.evidence, topicIds: r.s.topicIds }));
}
