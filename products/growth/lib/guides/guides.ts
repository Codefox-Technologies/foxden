import { and, desc, eq, inArray, isNotNull, isNull, or, sql, type SQL } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import type { User } from "@/lib/auth/session";
import type { Db, DbOrTx, Tx } from "@/lib/db/client";
import { forms, guideChanges, guideFiles, guides, pageDomains, pages, pageVersions, topics, type FormField, type GuideDelivery } from "@/lib/db/schema";
import { OWN_IMAGE } from "@/lib/design/document";
import { captchaOn } from "@/lib/forms/guards";
import { formIsLive } from "@/lib/forms/held-changes";
import { confirmationCanGo } from "@/lib/forms/signup";
import type { GuideFacts } from "@/lib/pages/document";
import { newPublicKey } from "@/lib/forms/tokens";
import { newId } from "@/lib/ids";
import { mustAsk, type Via } from "@/lib/outward/hold";
import { keepGuideFile, sniffGuideFile, type GuideFileRow } from "./files";
import { closeGuideChange, columnOf, guideIsLive, holdGuideChange, openGuideChange, PUBLIC_GUIDE_PARTS, type GuideChangeRow, type PublicGuidePart } from "./held-changes";
import { askedOff, takesRequests, tellGuideAsked } from "./switched-off";
import { guideViewOf, type GuideView, type TopicBox } from "./views";
import { GUIDE_DEFAULTS, GUIDE_LIMITS, GUIDE_REFUSE } from "./words";

/**
 * Its public parts are held while the hold is on when a tool changes a live guide (`./held-changes.ts`); its name,
 * which only Growth's people see, never is.
 */

export type GuideRow = typeof guides.$inferSelect;

export interface GuideInput {
  name?: unknown;
  title?: unknown;
  description?: unknown;
  cover?: unknown;
  fields?: unknown;
  buttonLabel?: unknown;
  afterMessage?: unknown;
  emailLine?: unknown;
  formId?: unknown;
  delivery?: unknown;
  newsletterAsk?: unknown;
}

type Set = Partial<typeof guides.$inferInsert>;

const FIELD_LABELS = { first_name: "First name", last_name: "Last name", company: "Company" } as const;
type GuideFieldKind = keyof typeof FIELD_LABELS;

const refused = (v: unknown): v is Refused => typeof v === "object" && v !== null && "error" in v;
const oneLine = (raw: unknown): string => (typeof raw === "string" ? raw.replace(/\s+/g, " ").trim() : "");

function text(raw: unknown, what: string, max: number, opts: { required?: string; lines?: boolean } = {}): string | Refused {
  const value = opts.lines ? (typeof raw === "string" ? raw.trim() : "") : oneLine(raw);
  if (opts.required && !value) return { error: opts.required };
  if (value.length > max) return { error: `Keep the ${what} under ${max} characters.` };
  return value;
}

function readFields(raw: unknown): FormField[] | Refused {
  if (!Array.isArray(raw) || raw.length > GUIDE_LIMITS.fields) return { error: GUIDE_REFUSE.fields };
  const out: FormField[] = [];
  for (const item of raw as Array<Record<string, unknown>>) {
    const field = item?.field as GuideFieldKind;
    if (!(field in FIELD_LABELS) || out.some((f) => f.field === field)) return { error: GUIDE_REFUSE.fields };
    const label = oneLine(item.label) || FIELD_LABELS[field];
    if (label.length > GUIDE_LIMITS.label) return { error: `Keep each field's label under ${GUIDE_LIMITS.label} characters.` };
    out.push({ field, label, required: item.required === true });
  }
  return out;
}

/** A held change's `fileId` must be one of the guide's own files. */
export async function readGuideChange(dbx: DbOrTx, base: Pick<GuideRow, "id">, input: GuideInput & { fileId?: unknown }): Promise<Refused | Set> {
  const set: Set = {};
  const take = <T>(v: T | Refused, apply: (v: T) => void): Refused | null => (refused(v) ? v : (apply(v), null));
  const problems: Array<Refused | null> = [];
  if (input.name !== undefined) problems.push(take(text(input.name, "guide's name", GUIDE_LIMITS.name, { required: GUIDE_REFUSE.name }), (v) => (set.name = v)));
  if (input.title !== undefined) problems.push(take(text(input.title, "title", GUIDE_LIMITS.title, { required: GUIDE_REFUSE.title }), (v) => (set.title = v)));
  if (input.description !== undefined) problems.push(take(text(input.description, "words under the title", GUIDE_LIMITS.description, { lines: true }), (v) => (set.description = v)));
  if (input.buttonLabel !== undefined) problems.push(take(text(input.buttonLabel, "button's words", GUIDE_LIMITS.button, { required: "Write the button's words." }), (v) => (set.buttonLabel = v)));
  if (input.afterMessage !== undefined) problems.push(take(text(input.afterMessage, "words after asking", GUIDE_LIMITS.after, { lines: true }), (v) => (set.afterMessage = v)));
  if (input.emailLine !== undefined) problems.push(take(text(input.emailLine, "email's line", GUIDE_LIMITS.emailLine, { lines: true }), (v) => (set.emailLine = v)));
  const first = problems.find(Boolean);
  if (first) return first;
  if (input.cover !== undefined) {
    const cover = oneLine(input.cover);
    if (cover && !OWN_IMAGE.test(cover)) return { error: GUIDE_REFUSE.cover };
    set.cover = cover;
  }
  if (input.fields !== undefined) {
    const fields = readFields(input.fields);
    if (refused(fields)) return fields;
    set.fields = fields;
  }
  if (input.delivery !== undefined) {
    if (input.delivery !== "email" && input.delivery !== "both") return { error: GUIDE_REFUSE.delivery };
    set.delivery = input.delivery as GuideDelivery;
  }
  if (input.newsletterAsk !== undefined) {
    if (input.newsletterAsk !== "with" && input.newsletterAsk !== "box") return { error: GUIDE_REFUSE.newsletterAsk };
    set.newsletterAsk = input.newsletterAsk;
  }
  if (input.formId !== undefined) {
    const id = oneLine(input.formId);
    if (!id) set.formId = null;
    else {
      const [form] = await dbx.select().from(forms).where(eq(forms.id, id)).limit(1);
      if (!form) return { error: GUIDE_REFUSE.formId };
      if (!formIsLive(form)) return { error: GUIDE_REFUSE.form(form.name) };
      set.formId = form.id;
    }
  }
  if (input.fileId !== undefined) {
    const [file] = await dbx.select({ id: guideFiles.id }).from(guideFiles).where(and(eq(guideFiles.guideId, base.id), eq(guideFiles.id, String(input.fileId)))).limit(1);
    if (!file) return { error: "That file is no longer this guide's." };
    set.fileId = file.id;
  }
  return set;
}

/** One guide, or null. */
export async function getGuide(dbx: DbOrTx, id: string): Promise<GuideRow | null> {
  const [row] = await dbx.select().from(guides).where(eq(guides.id, id)).limit(1);
  return row ?? null;
}

export async function createGuide(db: Db, by: User, given: GuideInput, opts: { via: Via; note?: unknown }): Promise<Refused | GuideRow> {
  // Left out, how the newsletter is offered starts where a followed Compliance preset holds it.
  const input = given;
  const name = text(input.name, "guide's name", GUIDE_LIMITS.name, { required: GUIDE_REFUSE.name });
  if (refused(name)) return name;
  const title = text(input.title, "title", GUIDE_LIMITS.title, { required: GUIDE_REFUSE.title });
  if (refused(title)) return title;
  const now = new Date();
  const base: GuideRow = {
    id: newId("gde"),
    publicKey: newPublicKey(),
    name,
    title,
    description: "",
    cover: "",
    fields: [{ field: "first_name", label: FIELD_LABELS.first_name, required: false }],
    buttonLabel: GUIDE_DEFAULTS.button,
    afterMessage: GUIDE_DEFAULTS.after,
    emailLine: GUIDE_DEFAULTS.emailLine,
    formId: null,
    delivery: "email",
    newsletterAsk: "with",
    fileId: null,
    captchaUntil: null,
    mailHeldUntil: null,
    switchedOffAt: null,
    askedBy: null,
    askedAt: null,
    askNote: null,
    createdBy: by.id,
    updatedBy: by.id,
    createdAt: now,
    updatedAt: now,
    archivedAt: null,
    archivedBy: null,
  };
  const change = await readGuideChange(db, base, { ...input, name: undefined, title: undefined });
  if (refused(change)) return change;
  // A guide is public the moment it takes requests, so one a tool makes while the hold is on waits, switched off.
  const asks = await mustAsk(db, by, opts.via);
  return db.transaction(async (tx) => {
    const [row] = await tx.insert(guides).values({ ...base, ...change, ...(asks ? askedOff(by, opts.note, now) : {}) }).returning();
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "guide.created", targetType: "guide", targetId: row!.id, meta: asks ? { switched_off: true } : {} });
    if (asks) await tellGuideAsked(tx, by, row!, true);
    return row!;
  });
}

/** Only what is given changes. A person's own change on the screen is never held. */
export async function updateGuide(
  db: Db,
  by: User,
  id: string,
  input: GuideInput,
  opts: { via: Via; note?: unknown },
): Promise<Refused | { guide: GuideRow; changed: string[]; waiting: { id: string; fields: string[] } | null }> {
  return db.transaction((tx) => updateGuideIn(tx, by, id, input, opts));
}

export async function updateGuideIn(
  tx: Tx,
  by: User,
  id: string,
  input: GuideInput,
  opts: { via: Via; note?: unknown },
): Promise<Refused | { guide: GuideRow; changed: string[]; waiting: { id: string; fields: string[] } | null }> {
  const current = await getGuide(tx, id);
  if (!current) return { error: GUIDE_REFUSE.notFound };
  if (current.archivedAt) return { error: GUIDE_REFUSE.archived };
  const change = await readGuideChange(tx, current, input);
  if (refused(change)) return change;
  const all = (Object.keys(change) as Array<keyof Set>).filter((k) => JSON.stringify(change[k]) !== JSON.stringify(current[k as keyof GuideRow])).sort();
  if (all.length === 0) return { guide: current, changed: [], waiting: null };
  const isPublic = (k: string): k is PublicGuidePart => (PUBLIC_GUIDE_PARTS as readonly string[]).includes(k);
  const asks = all.some(isPublic) && (await mustAsk(tx, by, opts.via));
  // Decided on the guide as it stands under its lock: a person may have turned it on since it was read.
  const [locked] = await tx.select().from(guides).where(eq(guides.id, id)).for("update").limit(1);
  if (!locked || locked.archivedAt) return { error: GUIDE_REFUSE.archived };
  const held = asks && guideIsLive(locked) ? all.filter(isPublic) : [];
  const changed = all.filter((k) => !held.includes(k as PublicGuidePart));
  let waiting: GuideChangeRow | null = null;
  if (held.length > 0) {
    // The change keeps the values as read and checked.
    const asked = await holdGuideChange(tx, by, locked, Object.fromEntries(held.map((k) => [k, change[k]])), opts.note);
    if ("error" in asked) return asked;
    waiting = asked;
  }
  const waits = waiting ? { id: waiting.id, fields: waiting.fields.map(columnOf) } : null;
  if (changed.length === 0) return { guide: locked, changed: [], waiting: waits };
  const [row] = await tx
    .update(guides)
    .set({ ...Object.fromEntries(changed.map((k) => [k, change[k]])), updatedBy: by.id, updatedAt: new Date() })
    .where(and(eq(guides.id, id), isNull(guides.archivedAt)))
    .returning();
  if (!row) return { error: GUIDE_REFUSE.archived };
  const columns = changed.map(columnOf);
  await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "guide.updated", targetType: "guide", targetId: id, meta: { fields: columns.join(",") } });
  return { guide: row, changed: columns, waiting: waits };
}

/** It undoes a file's transaction (and takes the stored bytes away) with a sentence. */
class FileRefused extends Error {
  constructor(readonly sentence: string) {
    super(sentence);
  }
}

/**
 * On a live guide, a tool's file while the hold is on is stored and numbered, but not current until a person releases
 * it.
 */
export async function setGuideFile(
  db: Db,
  by: User,
  id: string,
  file: { bytes: Uint8Array; name: unknown },
  opts: { via: Via; note?: unknown },
): Promise<Refused | { guide: GuideRow; file: GuideFileRow; waiting: { id: string } | null }> {
  const current = await getGuide(db, id);
  if (!current) return { error: GUIDE_REFUSE.notFound };
  if (current.archivedAt) return { error: GUIDE_REFUSE.archived };
  const name = typeof file.name === "string" ? file.name : "";
  const sniffed = sniffGuideFile(file.bytes, name);
  if ("error" in sniffed) return sniffed;
  const asks = await mustAsk(db, by, opts.via);
  if (asks && guideIsLive(current) && (await openGuideChange(db, id))) return { error: GUIDE_REFUSE.waitsAlready };
  try {
    return await keepGuideFile(
      (work) => db.transaction(work),
      { guideId: id, bytes: file.bytes, name, type: sniffed.type, by: by.id },
      async (tx, kept) => {
        // Decided on the guide as it stands under its lock.
        const [locked] = await tx.select().from(guides).where(eq(guides.id, id)).for("update").limit(1);
        if (!locked || locked.archivedAt) throw new FileRefused(GUIDE_REFUSE.archived);
        if (asks && guideIsLive(locked)) {
          const asked = await holdGuideChange(tx, by, locked, { fileId: kept.id }, opts.note, { number: kept.number });
          if ("error" in asked) throw new FileRefused(asked.error);
          return { guide: locked, file: kept, waiting: { id: asked.id } };
        }
        const [row] = await tx.update(guides).set({ fileId: kept.id, updatedBy: by.id, updatedAt: new Date() }).where(and(eq(guides.id, id), isNull(guides.archivedAt))).returning();
        if (!row) throw new FileRefused(GUIDE_REFUSE.archived);
        await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "guide.file_set", targetType: "guide", targetId: id, meta: { number: kept.number } });
        return { guide: row, file: kept, waiting: null };
      },
    );
  } catch (err) {
    if (err instanceof FileRefused) return { error: err.sentence };
    throw err;
  }
}

/** Never held. */
export async function archiveGuide(db: Db, by: User, id: string): Promise<Refused | { guide: GuideRow; changed: boolean }> {
  const current = await getGuide(db, id);
  if (!current) return { error: GUIDE_REFUSE.notFound };
  if (current.archivedAt) return { guide: current, changed: false };
  return db.transaction(async (tx) => {
    const [row] = await tx.update(guides).set({ archivedAt: new Date(), archivedBy: by.id, updatedAt: new Date() }).where(and(eq(guides.id, id), isNull(guides.archivedAt))).returning();
    if (!row) return { guide: current, changed: false };
    await closeGuideChange(tx, by, id);
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "guide.archived", targetType: "guide", targetId: id });
    return { guide: row, changed: true };
  });
}

/** Switched off: a person archived it, so it takes no requests again until a person turns it on. */
export async function restoreGuide(db: Db, by: User, id: string): Promise<Refused | { guide: GuideRow; changed: boolean }> {
  const current = await getGuide(db, id);
  if (!current) return { error: GUIDE_REFUSE.notFound };
  if (!current.archivedAt) return { guide: current, changed: false };
  return db.transaction(async (tx) => {
    const now = new Date();
    const [row] = await tx
      .update(guides)
      .set({ archivedAt: null, archivedBy: null, switchedOffAt: current.switchedOffAt ?? now, askedBy: null, askedAt: null, askNote: null, updatedBy: by.id, updatedAt: now })
      .where(and(eq(guides.id, id), isNotNull(guides.archivedAt)))
      .returning();
    if (!row) return { guide: current, changed: false };
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "guide.restored", targetType: "guide", targetId: id });
    return { guide: row, changed: true };
  });
}

export type GuideState = "live" | "no_file" | "waiting" | "switched_off" | "archived";
export const GUIDE_STATES: readonly GuideState[] = ["live", "no_file", "waiting", "switched_off", "archived"];

export function guideState(g: Pick<GuideRow, "archivedAt" | "switchedOffAt" | "askedAt" | "fileId">): GuideState {
  if (g.archivedAt) return "archived";
  if (g.switchedOffAt) return g.askedAt ? "waiting" : "switched_off";
  return takesRequests(g) ? "live" : "no_file";
}

export interface GuideListRow extends GuideRow {
  state: GuideState;
  file: Pick<GuideFileRow, "id" | "name" | "type" | "bytes" | "number"> | null;
  changeWaits: boolean;
}

export async function listGuides(dbx: DbOrTx, opts: { state?: GuideState } = {}): Promise<GuideListRow[]> {
  const where: SQL = opts.state === "archived" ? isNotNull(guides.archivedAt) : isNull(guides.archivedAt);
  const rows = await dbx.select().from(guides).where(where).orderBy(desc(guides.updatedAt), desc(guides.id)).limit(200);
  const fileIds = rows.map((r) => r.fileId).filter((x): x is string => x !== null);
  const files = fileIds.length ? await dbx.select({ id: guideFiles.id, name: guideFiles.name, type: guideFiles.type, bytes: guideFiles.bytes, number: guideFiles.number }).from(guideFiles).where(inArray(guideFiles.id, fileIds)) : [];
  const open = rows.length ? await dbx.select({ guideId: guideChanges.guideId }).from(guideChanges).where(and(inArray(guideChanges.guideId, rows.map((r) => r.id)), isNull(guideChanges.answeredAt))) : [];
  return rows
    .map((r) => ({ ...r, state: guideState(r), file: files.find((f) => f.id === r.fileId) ?? null, changeWaits: open.some((o) => o.guideId === r.id) }))
    .filter((r) => !opts.state || r.state === opts.state);
}

/** The guide's current file, or null. */
export async function currentFile(dbx: DbOrTx, guide: Pick<GuideRow, "fileId">): Promise<GuideFileRow | null> {
  if (!guide.fileId) return null;
  const [row] = await dbx.select().from(guideFiles).where(eq(guideFiles.id, guide.fileId)).limit(1);
  return row ?? null;
}

/** The newsletter box a form makes: its topics' names and its consent wording; null for none, or a form that is not live. */
export async function topicBoxOf(dbx: DbOrTx, formId: string | null): Promise<TopicBox | null> {
  if (!formId) return null;
  const [form] = await dbx.select().from(forms).where(eq(forms.id, formId)).limit(1);
  if (!form || !formIsLive(form)) return null;
  const names = form.topicIds.length ? await dbx.select({ id: topics.id, name: topics.name }).from(topics).where(inArray(topics.id, form.topicIds)) : [];
  return { formId: form.id, topics: form.topicIds.map((id) => names.find((t) => t.id === id)?.name).filter((n): n is string => Boolean(n)), wording: form.consentWording };
}

/**
 * By id; one that is not there is left out. A guide sent by email only is closed while no email can go (as
 * `requestGuide` answers it).
 */
export async function guideViews(db: Db, ids: readonly string[], now: Date = new Date()): Promise<Record<string, GuideView>> {
  const unique = [...new Set(ids)].filter(Boolean);
  if (unique.length === 0) return {};
  const rows = await db.select().from(guides).where(inArray(guides.id, unique));
  const canGo = rows.some((g) => g.delivery === "email") ? await confirmationCanGo(db) : true;
  const out: Record<string, GuideView> = {};
  for (const g of rows) {
    const view = guideViewOf(g, await topicBoxOf(db, g.formId));
    out[g.id] = { ...view, state: view.state === "open" && g.delivery === "email" && !canGo ? "closed" : view.state, captcha: captchaOn(g, now) };
  }
  return out;
}

export async function guideFacts(dbx: DbOrTx, ids: readonly string[]): Promise<GuideFacts[]> {
  const unique = [...new Set(ids)].filter(Boolean);
  if (unique.length === 0) return [];
  const rows = await dbx
    .select({ id: guides.id, name: guides.name, archivedAt: guides.archivedAt, switchedOffAt: guides.switchedOffAt, fileId: guides.fileId, delivery: guides.delivery })
    .from(guides)
    .where(inArray(guides.id, unique));
  return rows.map((g) => ({ id: g.id, name: g.name, archived: g.archivedAt !== null, switchedOff: g.switchedOffAt !== null, hasFile: g.fileId !== null, delivery: g.delivery }));
}

export async function liveGuides(dbx: DbOrTx): Promise<GuideRow[]> {
  return dbx.select().from(guides).where(isNull(guides.archivedAt)).orderBy(desc(guides.updatedAt), desc(guides.id)).limit(200);
}

export interface GuideShownOn {
  pageId: string;
  name: string;
  slug: string;
  isHome: boolean;
  host: string | null;
  live: boolean;
  draft: boolean;
}

/** jsonb containment reads one top-level block. */
const holds = (doc: SQL, guideId: string) => sql`coalesce((${doc})->'blocks', '[]'::jsonb) @> ${JSON.stringify([{ type: "guide", guideId }])}::jsonb`;

export async function whereGuideShown(dbx: DbOrTx, guideId: string): Promise<GuideShownOn[]> {
  const rows = await dbx
    .select({
      pageId: pages.id,
      name: pages.name,
      slug: pages.slug,
      isHome: pages.isHome,
      host: pageDomains.host,
      live: sql<boolean>`${pageVersions.id} IS NOT NULL AND ${holds(sql`${pageVersions.document}`, guideId)}`,
      draft: sql<boolean>`${holds(sql`${pages.draft}`, guideId)}`,
    })
    .from(pages)
    .leftJoin(pageVersions, eq(pageVersions.id, pages.liveVersionId))
    .leftJoin(pageDomains, and(eq(pageDomains.id, pages.domainId), isNull(pageDomains.removedAt)))
    .where(and(isNull(pages.archivedAt), or(holds(sql`${pages.draft}`, guideId), and(isNotNull(pages.liveVersionId), holds(sql`${pageVersions.document}`, guideId)))))
    .orderBy(desc(pages.updatedAt), desc(pages.id))
    .limit(200);
  return rows.map((r) => ({ ...r, live: Boolean(r.live), draft: Boolean(r.draft) }));
}

export async function shownCounts(dbx: DbOrTx, ids: readonly string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>(ids.map((id) => [id, 0]));
  if (ids.length === 0) return out;
  const rows = (await dbx.execute(sql`
    SELECT g.guide_id, count(DISTINCT p.id)::int AS pages
    FROM pages p
    LEFT JOIN page_versions v ON v.id = p.live_version_id
    CROSS JOIN LATERAL (
      SELECT b->>'guideId' AS guide_id FROM jsonb_array_elements(coalesce(p.draft->'blocks', '[]'::jsonb)) b WHERE b->>'type' = 'guide'
      UNION
      SELECT b->>'guideId' FROM jsonb_array_elements(coalesce(v.document->'blocks', '[]'::jsonb)) b WHERE b->>'type' = 'guide'
    ) g
    WHERE p.archived_at IS NULL AND g.guide_id IN ${[...ids]}
    GROUP BY g.guide_id`)) as unknown as Array<{ guide_id: string; pages: number }>;
  for (const r of rows) out.set(r.guide_id, r.pages);
  return out;
}
