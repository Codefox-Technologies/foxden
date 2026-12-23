import { createHash } from "node:crypto";
import { HEAD } from "@/lib/brand/head";
import { and, asc, count, desc, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { actorOf, writeAudit, type Stopper } from "@/lib/audit/write";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import type { Db, DbOrTx, Tx } from "@/lib/db/client";
import { archiveEntries, campaigns, emailArchives, forms, topics, users, type ArchiveEntryState, type ArchiveHiddenWhy } from "@/lib/db/schema";
import type { CampaignRow } from "@/lib/campaigns/campaigns";
import { tellManagers, tellPerson } from "@/lib/notifications/tell";
import { mustAsk, type Via } from "@/lib/outward/hold";
import { ARCHIVE_LIMITS, archiveUrl, bareAddress, entrySlugOf, entryUrl, quotableNow, renderArchiveCopy, renderArchiveDocument, shownVersion, signUpUrlOf } from "./archive-render";
import { archiveDecision } from "./archive-choice";

/**
 * The public archive's rules. A topic's archive is turned on and set by a person who can manage Growth. A campaign
 * not sent yet carries its choice, released with it; a sent one is shown by anyone who can use Growth, and through a
 * tool while the hold is on it waits for a person. Taking one out is never held.
 * Never shown: a journey's email, a segment's send that reached fewer than 50 people, a campaign that did not finish,
 * and a quote whose customer may not be quoted now.
 */

export const ARCHIVE_REFUSE = {
  manage: `Only a person who can manage ${HEAD.name} changes a topic's archive.`,
  journey: "A journey's emails go to one person at a time: they are not shown in the archive.",
  small: (n: number) => `It went to ${n === 1 ? "1 person" : `${n} people`} on a segment: a segment's email shows in the archive once it reached at least ${ARCHIVE_LIMITS.segmentFloor}, closer to a newsletter than a letter.`,
  notSent: "Only an email that has been sent shows in the archive. Before it goes, choose whether it shows once it has.",
  started: "It is going out now: whether it shows was released with it. Once it has been sent, show it or take it out.",
  cancelled: "It was cancelled before it finished: only a sent email shows in the archive.",
  off: (topic: string) => `${topic} has no public archive. A person who can manage ${HEAD.name} turns one on in Emails, Public archives.`,
  noTopic: "Choose its topic first: each topic has its own archive.",
  addressFixed: "The address stays as it is while an email shows in the archive: links to it would stop working.",
  addressTaken: "Another topic's archive has that address. Choose another.",
  address: "An address is up to 40 lowercase letters, digits and dashes, starting and ending with a letter or digit.",
  topicArchived: "That topic is archived: bring it back first.",
  topic: "No topic has that id: list_topics names them.",
  form: "That form cannot sign people up to this topic: choose a live hosted form that offers it.",
  alreadyWaiting: "This email already waits for a person to show it.",
  words: (who: string) => `It holds the words of ${who}'s testimonial, which is not agreed (it waits for their agreement, or was withdrawn): it cannot show in the archive. Duplicate it and take those words out.`,
  notFound: "No email has that id: list_campaigns names them.",
  notWaiting: "Nothing waits to be shown for this email.",
  personOnly: "A person shows what a tool asked, or sends it back, on the email's page.",
  changed: "The archive copy changed since you looked at it. Look at it again.",
  sayWhy: "Say why, so the one who asked knows what to change.",
  reason: (max: number) => `Keep the reason under ${max} characters.`,
  note: (max: number) => `Keep the note under ${max} characters.`,
} as const;

export const ARCHIVE_TEXT_MAX = 500;

export const ARCHIVE_LEAVES_OUT = "Visitors see it as someone who matches none of its conditions, with no names, no asks and no tracked links.";

export type ArchiveRow = typeof emailArchives.$inferSelect;

function slugOf(name: string): string {
  const s = name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "");
  return s || "emails";
}
const SLUG = /^[a-z0-9]([a-z0-9-]{0,38}[a-z0-9])?$/;

/** The fingerprint of an archive copy: what a person saw before they showed it. A release goes stale when it changes. */
export const copyFingerprint = (html: string): string => createHash("sha256").update(html).digest("base64url").slice(0, 22);

export async function archiveOf(dbx: DbOrTx, topicId: string): Promise<ArchiveRow | null> {
  const [row] = await dbx.select().from(emailArchives).where(eq(emailArchives.topicId, topicId)).limit(1);
  return row ?? null;
}

export async function listArchives(dbx: DbOrTx) {
  const rows = await dbx
    .select({ topic: { id: topics.id, name: topics.name, description: topics.description }, archive: emailArchives })
    .from(topics)
    .leftJoin(emailArchives, eq(emailArchives.topicId, topics.id))
    .where(isNull(topics.archivedAt))
    .orderBy(asc(topics.name));
  const shown = await dbx.select({ topicId: archiveEntries.topicId, n: count() }).from(archiveEntries).where(eq(archiveEntries.state, "shown")).groupBy(archiveEntries.topicId);
  const n = new Map(shown.map((s) => [s.topicId, Number(s.n)]));
  return rows.map((r) => ({
    topic: r.topic,
    on: r.archive?.isOn ?? false,
    slug: r.archive?.slug ?? slugOf(r.topic.name),
    address: archiveUrl(r.archive?.slug ?? slugOf(r.topic.name)),
    searchEngines: r.archive?.searchEngines ?? false,
    showNew: r.archive?.showNew ?? true,
    formId: r.archive?.formId ?? null,
    shown: n.get(r.topic.id) ?? 0,
  }));
}
export type ArchiveSummary = Awaited<ReturnType<typeof listArchives>>[number];

export async function signUpForms(dbx: DbOrTx, topicId: string): Promise<Array<{ id: string; name: string }>> {
  return dbx
    .select({ id: forms.id, name: forms.name })
    .from(forms)
    .where(and(isNull(forms.archivedAt), isNull(forms.switchedOffAt), sql`${topicId} = ANY(${forms.topicIds})`))
    .orderBy(asc(forms.name));
}

export interface ArchiveChange {
  on?: unknown;
  address?: unknown;
  searchEngines?: unknown;
  showNew?: unknown;
  formId?: unknown;
}

const flag = (v: unknown): boolean | null => (typeof v === "boolean" ? v : v === "on" || v === "true" ? true : v === "off" || v === "false" ? false : null);

/**
 * Turn a topic's archive on or off and set its address (only while nothing shows in it), search engines, the default
 * for new campaigns and the sign-up form. A manager's, by screen or tool: none of it publishes new words, so it is
 * never held.
 */
export async function updateArchive(db: Db, by: User, topicId: string, input: ArchiveChange): Promise<Refused | ArchiveSummary> {
  if (by.kind === "agent" || !canManage(by)) return { error: ARCHIVE_REFUSE.manage };
  const [topic] = await db.select().from(topics).where(eq(topics.id, topicId)).limit(1);
  if (!topic) return { error: ARCHIVE_REFUSE.topic };
  if (topic.archivedAt) return { error: ARCHIVE_REFUSE.topicArchived };
  const done = await db.transaction(async (tx): Promise<Refused | null> => {
    const [current] = await tx.select().from(emailArchives).where(eq(emailArchives.topicId, topicId)).for("update").limit(1);
    const set: Partial<typeof emailArchives.$inferInsert> = {};
    for (const [key, col] of [
      ["on", "isOn"],
      ["searchEngines", "searchEngines"],
      ["showNew", "showNew"],
    ] as const) {
      if (input[key] === undefined) continue;
      const v = flag(input[key]);
      if (v === null) return { error: `Say on or off for ${key === "on" ? "the archive" : key === "searchEngines" ? "search engines" : "Show new emails"}.` };
      if (v !== (current ? current[col] : col === "showNew")) set[col] = v;
    }
    const slug = current?.slug ?? slugOf(topic.name);
    if (input.address !== undefined) {
      const wanted = typeof input.address === "string" ? input.address.trim().toLowerCase() : "";
      if (!SLUG.test(wanted)) return { error: ARCHIVE_REFUSE.address };
      if (wanted !== slug) {
        const [shown] = await tx.select({ id: archiveEntries.campaignId }).from(archiveEntries).where(and(eq(archiveEntries.topicId, topicId), eq(archiveEntries.state, "shown"))).limit(1);
        if (shown) return { error: ARCHIVE_REFUSE.addressFixed };
        set.slug = wanted;
      }
    }
    if (input.formId !== undefined) {
      const id = input.formId === "" || input.formId === null ? null : typeof input.formId === "string" ? input.formId : undefined;
      if (id === undefined) return { error: ARCHIVE_REFUSE.form };
      if (id && !(await signUpForms(tx, topicId)).some((f) => f.id === id)) return { error: ARCHIVE_REFUSE.form };
      if (id !== (current?.formId ?? null)) set.formId = id;
    }
    const target = set.slug ?? slug;
    if (!current || set.slug) {
      const [taken] = await tx.select({ id: emailArchives.topicId }).from(emailArchives).where(and(eq(emailArchives.slug, target), ne(emailArchives.topicId, topicId))).limit(1);
      if (taken) return { error: ARCHIVE_REFUSE.addressTaken };
    }
    const fields = Object.keys(set);
    if (!fields.length) return null;
    const now = new Date();
    const turnedOn = set.isOn === true;
    if (current) {
      await tx
        .update(emailArchives)
        .set({ ...set, ...(turnedOn && !current.turnedOnAt ? { turnedOnAt: now } : {}), updatedBy: by.id, updatedAt: now })
        .where(eq(emailArchives.topicId, topicId));
    } else {
      await tx.insert(emailArchives).values({ topicId, slug: target, ...set, ...(turnedOn ? { turnedOnAt: now } : {}), updatedBy: by.id });
    }
    const actor = { type: "user" as const, id: by.id };
    if (set.isOn !== undefined) await writeAudit(tx, { actor, action: set.isOn ? "archive.turned_on" : "archive.turned_off", targetType: "topic", targetId: topicId });
    const others = fields.filter((f) => f !== "isOn");
    if (others.length) await writeAudit(tx, { actor, action: "archive.changed", targetType: "topic", targetId: topicId, meta: { fields: others.sort().join(",") } });
    return null;
  });
  if (done) return done;
  return (await listArchives(db)).find((a) => a.topic.id === topicId)!;
}

/** Turn a topic's archive off, for whoever was already found allowed to: its address stops answering. Answers whether it was on. */
export async function turnOffArchive(db: Db, by: Stopper, topicId: string): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [off] = await tx.update(emailArchives).set({ isOn: false, updatedBy: by?.id ?? null, updatedAt: new Date() }).where(and(eq(emailArchives.topicId, topicId), eq(emailArchives.isOn, true))).returning({ id: emailArchives.topicId });
    if (off) await writeAudit(tx, { actor: actorOf(by), action: "archive.turned_off", targetType: "topic", targetId: topicId });
    return !!off;
  });
}

/** Why a campaign cannot show in its topic's archive now, in a sentence; null when it can. */
export async function whyNotShown(dbx: DbOrTx, c: Pick<CampaignRow, "state" | "topicId" | "journeyId" | "frozen" | "counts" | "testWinner">): Promise<string | null> {
  if (c.journeyId) return ARCHIVE_REFUSE.journey;
  if (c.state === "cancelled") return ARCHIVE_REFUSE.cancelled;
  if (c.state !== "sent") return ARCHIVE_REFUSE.notSent;
  const topicId = c.frozen?.topic.id ?? c.topicId;
  if (!topicId) return ARCHIVE_REFUSE.noTopic;
  const [row] = await dbx.select({ name: topics.name, archived: topics.archivedAt, on: emailArchives.isOn }).from(topics).leftJoin(emailArchives, eq(emailArchives.topicId, topics.id)).where(eq(topics.id, topicId)).limit(1);
  if (!row) return ARCHIVE_REFUSE.noTopic;
  if (row.archived) return ARCHIVE_REFUSE.topicArchived;
  if (!row.on) return ARCHIVE_REFUSE.off(row.name);
  const reached = c.counts?.handed ?? 0;
  if (c.frozen?.audience.kind === "segment" && reached < ARCHIVE_LIMITS.segmentFloor) return ARCHIVE_REFUSE.small(reached);
  return archiveWordsRefusal(dbx, c);
}

/**
 * A customer's own no: a copy that holds the words of a testimonial not agreed, six or more in a row, never shows.
 * Every way an entry shows reads this through `whyNotShown`.
 */
export async function archiveWordsRefusal(dbx: DbOrTx, c: Pick<CampaignRow, "frozen" | "testWinner">): Promise<string | null> {
  if (!c.frozen) return null;
  const { emailTexts, holdsWordsOf } = await import("@/lib/feedback/check");
  const { notAgreed, wordsOf } = await import("@/lib/feedback/testimonials");
  const loose = await notAgreed(dbx);
  if (!loose.length) return null;
  const v = shownVersion({ frozen: c.frozen, testWinner: c.testWinner });
  // What the archive copy would draw: a quote whose customer may not be quoted now is left out as the page is drawn.
  const hay = emailTexts(await quotableNow(dbx, v.document), v.subject).flatMap((x) => [...wordsOf(x), "\u0000"]);
  const hit = loose.find((t) => holdsWordsOf(hay, t.wordsKey));
  return hit ? ARCHIVE_REFUSE.words(hit.shownAs || hit.authorName || "a customer") : null;
}

/** An entry's address, unique within its topic: the day and the subject's words, then -2, -3 ... when taken. */
async function freeSlug(tx: Tx, topicId: string, base: string): Promise<string> {
  const rows = await tx.select({ slug: archiveEntries.slug }).from(archiveEntries).where(and(eq(archiveEntries.topicId, topicId), sql`${archiveEntries.slug} LIKE ${`${base}%`}`));
  const taken = new Set(rows.map((r) => r.slug));
  if (!taken.has(base)) return base;
  // The words part holds at most 60 characters with its suffix (the table's check): cut the base to leave room.
  for (let i = 2; ; i++) {
    const suffix = `-${i}`;
    const s = `${base.slice(0, 71 - suffix.length).replace(/-+$/, "")}${suffix}`;
    if (!taken.has(s)) return s;
  }
}

async function copyFor(dbx: DbOrTx, c: CampaignRow) {
  if (!c.frozen || !c.finishedAt) return null;
  const topicId = c.frozen.topic.id;
  const archive = await archiveOf(dbx, topicId);
  const [topic] = await dbx.select({ name: topics.name }).from(topics).where(eq(topics.id, topicId)).limit(1);
  const slug = archive?.slug ?? slugOf(topic?.name ?? c.frozen.topic.name);
  const copy = await renderArchiveCopy(
    dbx,
    { id: c.id, frozen: c.frozen, testWinner: c.testWinner, finishedAt: c.finishedAt },
    { topic: topic?.name ?? c.frozen.topic.name, archiveSlug: slug, signUpUrl: archive ? await signUpUrlOf(dbx, archive) : null },
  );
  return { ...copy, archiveSlug: slug, fingerprint: copyFingerprint(copy.html) };
}

export interface ArchiveStanding {
  /** hidden: taken out or sent back; cannot: with why. */
  state: ArchiveEntryState | "none" | "cannot";
  why: string | null;
  address: string | null;
  hiddenWhy: ArchiveHiddenWhy | null;
  /** Never read as one never shown. */
  takenOutAt: Date | null;
  askedBy: { id: string; name: string; agent: boolean } | null;
  askedAt: Date | null;
  note: string | null;
  sentBackReason: string | null;
  choice: "show" | "hide" | null;
  willShow: boolean;
}

export async function archiveStanding(dbx: DbOrTx, c: CampaignRow): Promise<ArchiveStanding> {
  const base = { why: null, address: null, hiddenWhy: null, takenOutAt: null, askedBy: null, askedAt: null, note: null, sentBackReason: null, choice: c.archiveChoice, willShow: false };
  if (c.state !== "sent") {
    const willShow = c.frozen ? c.frozen.archive === "show" : (await archiveDecision(dbx, c)) === "show";
    const why = c.journeyId ? ARCHIVE_REFUSE.journey : c.state === "cancelled" ? ARCHIVE_REFUSE.cancelled : null;
    return { ...base, state: why ? "cannot" : "none", why, willShow: !why && willShow };
  }
  const [row] = await dbx
    .select({ entry: archiveEntries, archiveSlug: emailArchives.slug, askerName: users.name, askerEmail: users.email, askerKind: users.kind })
    .from(archiveEntries)
    .leftJoin(emailArchives, eq(emailArchives.topicId, archiveEntries.topicId))
    .leftJoin(users, eq(users.id, archiveEntries.askedBy))
    .where(eq(archiveEntries.campaignId, c.id))
    .limit(1);
  if (!row) {
    const why = await whyNotShown(dbx, c);
    return { ...base, state: why ? "cannot" : "none", why };
  }
  const e = row.entry;
  return {
    ...base,
    state: e.state,
    why: e.state === "shown" || e.state === "waiting" ? null : await whyNotShown(dbx, c),
    address: row.archiveSlug ? entryUrl(row.archiveSlug, e.slug) : null,
    hiddenWhy: e.hiddenWhy,
    takenOutAt: e.state === "hidden" && e.shownAt && e.hiddenWhy !== "sent_back" ? (e.hiddenAt ?? e.updatedAt) : null,
    askedBy: e.askedBy ? { id: e.askedBy, name: row.askerName || row.askerEmail || "An agent", agent: row.askerKind === "agent" } : null,
    askedAt: e.askedAt,
    note: e.askNote,
    sentBackReason: e.sentBackReason,
  };
}

export async function archivePreview(dbx: DbOrTx, c: CampaignRow): Promise<{ html: string; text: string; fingerprint: string; address: string } | null> {
  const copy = await copyFor(dbx, c);
  if (!copy || !c.finishedAt) return null;
  const [entry] = await dbx.select({ slug: archiveEntries.slug }).from(archiveEntries).where(eq(archiveEntries.campaignId, c.id)).limit(1);
  return { html: copy.html, text: copy.text, fingerprint: copy.fingerprint, address: bareAddress(entryUrl(copy.archiveSlug, entry?.slug ?? entrySlugOf(copy.subject, c.finishedAt))) };
}

export async function archiveDraftCopy(dbx: DbOrTx, input: { document: CampaignRow["document"]; subject: string; topicId: string | null }): Promise<{ html: string; text: string }> {
  const { designContext } = await import("@/lib/design/context");
  const ctx = await designContext(dbx);
  const archive = input.topicId ? await archiveOf(dbx, input.topicId) : null;
  const [topic] = input.topicId ? await dbx.select({ name: topics.name }).from(topics).where(eq(topics.id, input.topicId)).limit(1) : [];
  const name = topic?.name ?? "this topic";
  const copy = await renderArchiveDocument(
    dbx,
    input.document,
    input.subject,
    { name: ctx.company.name, address: ctx.company.address, logoUrl: ctx.company.logoUrl ?? null, accent: ctx.companyAccent },
    { topic: name, archiveSlug: archive?.slug ?? slugOf(name), signUpUrl: archive ? await signUpUrlOf(dbx, archive) : null },
    new Date(),
  );
  return { html: copy.html, text: copy.text };
}

export type ArchiveOutcome = { outcome: "chosen" | "shown" | "asked" | "hidden" | "unchanged"; standing: ArchiveStanding };

async function showNow(tx: Tx, by: User | null, c: CampaignRow, now: Date): Promise<void> {
  const topicId = c.frozen!.topic.id;
  const values = { state: "shown" as const, hiddenWhy: null, shownBy: by?.id ?? c.releasedBy, shownAt: now, updatedAt: now };
  const [existing] = await tx.select({ slug: archiveEntries.slug }).from(archiveEntries).where(eq(archiveEntries.campaignId, c.id)).limit(1);
  if (existing) await tx.update(archiveEntries).set(values).where(eq(archiveEntries.campaignId, c.id));
  else {
    await tx.insert(archiveEntries).values({ campaignId: c.id, topicId, slug: await freeSlug(tx, topicId, entrySlugOf(shownVersion({ frozen: c.frozen!, testWinner: c.testWinner }).subject, c.finishedAt ?? now)), ...values });
  }
}

/**
 * Whether a campaign shows in its topic's archive. Not sent yet: its choice is part of the campaign, so a change to a
 * waiting one sends it back to draft. Sent: show it (through a tool while the hold is on, an ask) or take it out (at
 * once, never held).
 */
export async function setArchiveChoice(db: Db, by: User, campaignId: string, show: unknown, via: Via, note?: unknown): Promise<Refused | ArchiveOutcome> {
  const wanted = flag(show);
  if (wanted === null) return { error: "Say whether it shows: true or false." };
  const words = typeof note === "string" ? note.replace(/\s+/g, " ").trim() : "";
  if (words.length > ARCHIVE_TEXT_MAX) return { error: ARCHIVE_REFUSE.note(ARCHIVE_TEXT_MAX) };
  const { getCampaign, updateCampaign } = await import("@/lib/campaigns/campaigns");
  const c = await getCampaign(db, campaignId);
  if (!c) return { error: ARCHIVE_REFUSE.notFound };
  if (c.journeyId) return { error: ARCHIVE_REFUSE.journey };
  if (c.state === "draft" || c.state === "waiting") {
    const choice = wanted ? "show" : "hide";
    if (choice === c.archiveChoice) return { outcome: "unchanged", standing: await archiveStanding(db, c) };
    const row = await updateCampaign(db, by, campaignId, { archiveChoice: choice });
    if ("error" in row) return row;
    await writeAudit(db, { actor: { type: "user", id: by.id }, action: "campaign.archive_choice", targetType: "campaign", targetId: campaignId, meta: { show: wanted } });
    return { outcome: "chosen", standing: await archiveStanding(db, row) };
  }
  if (c.state === "cancelled") return { error: ARCHIVE_REFUSE.cancelled };
  if (c.state !== "sent") return { error: ARCHIVE_REFUSE.started };
  if (!wanted) return hideEntry(db, by, c);
  const why = await whyNotShown(db, c);
  if (why) return { error: why };
  const ask = await mustAsk(db, by, via);
  const outcome = await db.transaction(async (tx): Promise<Refused | ArchiveOutcome["outcome"]> => {
    const [entry] = await tx.select().from(archiveEntries).where(eq(archiveEntries.campaignId, c.id)).for("update").limit(1);
    if (entry?.state === "shown") return "unchanged";
    const now = new Date();
    if (!ask) {
      // Read again under the row's lock: a withdrawal since the check above keeps it out.
      const words = await archiveWordsRefusal(tx, c);
      if (words) return { error: words };
      await showNow(tx, by, c, now);
      await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "archive_entry.shown", targetType: "campaign", targetId: c.id });
      return "shown";
    }
    if (entry?.state === "waiting") return { error: ARCHIVE_REFUSE.alreadyWaiting };
    const askValues = { state: "waiting" as const, hiddenWhy: null, askedBy: by.id, askedAt: now, askNote: words || null, sentBackBy: null, sentBackAt: null, sentBackReason: null, updatedAt: now };
    if (entry) await tx.update(archiveEntries).set(askValues).where(eq(archiveEntries.campaignId, c.id));
    else await tx.insert(archiveEntries).values({ campaignId: c.id, topicId: c.frozen!.topic.id, slug: await freeSlug(tx, c.frozen!.topic.id, entrySlugOf(shownVersion({ frozen: c.frozen!, testWinner: c.testWinner }).subject, c.finishedAt ?? now)), ...askValues });
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "archive_entry.asked", targetType: "campaign", targetId: c.id });
    await tellManagers(tx, { topic: "asks", tone: "warning", title: `${by.name || "An assistant"} asks to show ${c.name} in the public archive`, body: "It waits for you: show it, or send it back with a reason.", href: `/campaigns/${c.id}#archive`, groupKey: `archive:${c.id}` });
    return "asked";
  });
  if (typeof outcome === "object") return outcome;
  return { outcome, standing: await archiveStanding(db, c) };
}

/** Take a sent campaign out of the archive (or keep a tool's ask from showing it). Anyone, a tool included: never held. */
export async function hideEntry(db: Db, by: User, c: CampaignRow): Promise<Refused | ArchiveOutcome> {
  const changed = await db.transaction(async (tx) => {
    const now = new Date();
    const [row] = await tx
      .update(archiveEntries)
      .set({ state: "hidden", hiddenWhy: "person", hiddenBy: by.id, hiddenAt: now, updatedAt: now })
      .where(and(eq(archiveEntries.campaignId, c.id), inArray(archiveEntries.state, ["shown", "waiting"])))
      .returning();
    if (row) await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "archive_entry.hidden", targetType: "campaign", targetId: c.id });
    return Boolean(row);
  });
  return { outcome: changed ? "hidden" : "unchanged", standing: await archiveStanding(db, c) };
}

/** A person shows what a tool asked, exactly as they saw it: refused when the archive copy has changed since. */
export async function releaseEntry(db: Db, by: User, campaignId: string, fingerprint: unknown): Promise<Refused | ArchiveOutcome> {
  if (by.kind !== "person") return { error: ARCHIVE_REFUSE.personOnly };
  const { getCampaign } = await import("@/lib/campaigns/campaigns");
  const c = await getCampaign(db, campaignId);
  if (!c) return { error: ARCHIVE_REFUSE.notFound };
  const why = await whyNotShown(db, c);
  if (why) return { error: why };
  const done = await db.transaction(async (tx): Promise<Refused | null> => {
    const [entry] = await tx.select().from(archiveEntries).where(eq(archiveEntries.campaignId, c.id)).for("update").limit(1);
    if (entry?.state !== "waiting") return { error: ARCHIVE_REFUSE.notWaiting };
    const copy = await copyFor(tx, c);
    if (!copy || copy.fingerprint !== fingerprint) return { error: ARCHIVE_REFUSE.changed };
    // Read again under the row's lock: a withdrawal since the check above keeps it out.
    const words = await archiveWordsRefusal(tx, c);
    if (words) return { error: words };
    await showNow(tx, by, c, new Date());
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "archive_entry.released", targetType: "campaign", targetId: c.id });
    await tellPerson(tx, entry.askedBy, { topic: "answers", tone: "success", title: `${by.name || "A person"} showed ${c.name} in the public archive`, body: "As you asked, it is on the archive's page now.", href: `/campaigns/${c.id}#archive` }, by.id);
    return null;
  });
  if (done) return done;
  return { outcome: "shown", standing: await archiveStanding(db, c) };
}

/** Nothing shows. */
export async function sendBackEntry(db: Db, by: User, campaignId: string, reason: unknown): Promise<Refused | ArchiveOutcome> {
  if (by.kind !== "person") return { error: ARCHIVE_REFUSE.personOnly };
  const why = typeof reason === "string" ? reason.replace(/\s+/g, " ").trim() : "";
  if (!why) return { error: ARCHIVE_REFUSE.sayWhy };
  if (why.length > ARCHIVE_TEXT_MAX) return { error: ARCHIVE_REFUSE.reason(ARCHIVE_TEXT_MAX) };
  const { getCampaign } = await import("@/lib/campaigns/campaigns");
  const c = await getCampaign(db, campaignId);
  if (!c) return { error: ARCHIVE_REFUSE.notFound };
  const done = await db.transaction(async (tx): Promise<Refused | null> => {
    const now = new Date();
    const [entry] = await tx
      .update(archiveEntries)
      .set({ state: "hidden", hiddenWhy: "sent_back", sentBackBy: by.id, sentBackAt: now, sentBackReason: why, updatedAt: now })
      .where(and(eq(archiveEntries.campaignId, c.id), eq(archiveEntries.state, "waiting")))
      .returning();
    if (!entry) return { error: ARCHIVE_REFUSE.notWaiting };
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "archive_entry.sent_back", targetType: "campaign", targetId: c.id });
    await tellPerson(tx, entry.askedBy, { topic: "answers", tone: "warning", title: `${by.name || "A person"} sent back showing ${c.name} in the public archive`, body: why, href: `/campaigns/${c.id}#archive` }, by.id);
    return null;
  });
  if (done) return done;
  return { outcome: "hidden", standing: await archiveStanding(db, c) };
}

/**
 * The send's last step, in its transaction: a campaign whose frozen choice is show becomes an entry when nothing
 * refuses it.
 */
export async function archiveOnFinish(tx: Tx, row: CampaignRow, counts: { handed: number }): Promise<void> {
  if (row.frozen?.archive !== "show") return;
  const c = { ...row, counts: { ...row.counts, handed: counts.handed } };
  // A send always finishes: the entry is made in a savepoint of its own, and when it cannot be, the campaign is still
  // sent and the managers hear it.
  try {
    await tx.transaction(async (sp) => {
      if (await whyNotShown(sp, c)) return;
      await showNow(sp, null, c, new Date());
      await writeAudit(sp, { actor: { type: "system" }, action: "archive_entry.shown", targetType: "campaign", targetId: c.id, meta: { released: true } });
    });
  } catch (err) {
    console.error(`[archive] ${c.id}: the entry could not be made at the finish`, err);
    await tellManagers(tx, { topic: "trouble", tone: "warning", title: `${c.name} was sent, but it is not in the public archive`, body: "Its entry could not be made when it finished. Show it from its page.", href: `/campaigns/${c.id}#archive`, groupKey: `archive.finish:${c.id}` });
  }
}

export async function waitingEntries(dbx: DbOrTx) {
  return dbx
    .select({ entry: archiveEntries, campaign: { id: campaigns.id, name: campaigns.name, frozen: campaigns.frozen }, archiveSlug: emailArchives.slug, askerName: users.name, askerKind: users.kind })
    .from(archiveEntries)
    .innerJoin(campaigns, eq(campaigns.id, archiveEntries.campaignId))
    .leftJoin(emailArchives, eq(emailArchives.topicId, archiveEntries.topicId))
    .leftJoin(users, eq(users.id, archiveEntries.askedBy))
    .where(eq(archiveEntries.state, "waiting"))
    .orderBy(asc(archiveEntries.askedAt));
}

export async function topicCampaigns(dbx: DbOrTx, topicId: string, page: number, size = 20) {
  const rows = await dbx
    .select({ campaign: campaigns, entry: archiveEntries })
    .from(campaigns)
    .leftJoin(archiveEntries, eq(archiveEntries.campaignId, campaigns.id))
    .where(and(eq(campaigns.topicId, topicId), eq(campaigns.state, "sent"), isNull(campaigns.journeyId)))
    .orderBy(desc(campaigns.finishedAt), desc(campaigns.id))
    .limit(size + 1)
    .offset((Math.max(1, page) - 1) * size);
  const out = [];
  for (const r of rows.slice(0, size)) out.push({ campaign: r.campaign, standing: await archiveStanding(dbx, r.campaign) });
  return { rows: out, more: rows.length > size };
}

/**
 * A withdrawal's reach into the archive: entries that quote the testimonial draw without it from now on; entries that
 * hold its words loosely are taken out at once (`words`) and named, for the managers' bell.
 */
export async function archiveReach(tx: Tx, testimonialId: string, holds: (texts: string[]) => boolean): Promise<{ hidden: string[]; archive: string[] }> {
  const { emailTexts } = await import("@/lib/feedback/check");
  const shown = await tx
    .select({ id: campaigns.id, name: campaigns.name, frozen: campaigns.frozen, testWinner: campaigns.testWinner })
    .from(archiveEntries)
    .innerJoin(campaigns, eq(campaigns.id, archiveEntries.campaignId))
    .where(inArray(archiveEntries.state, ["shown", "waiting"]));
  const out = { hidden: [] as string[], archive: [] as string[] };
  const now = new Date();
  for (const r of shown) {
    if (!r.frozen) continue;
    const v = shownVersion({ frozen: r.frozen, testWinner: r.testWinner });
    if (v.document.blocks.some((b) => b.type === "quote" && b.testimonialId === testimonialId)) {
      out.hidden.push(r.name);
      continue;
    }
    if (!holds(emailTexts(v.document, v.subject))) continue;
    await tx.update(archiveEntries).set({ state: "hidden", hiddenWhy: "words", hiddenAt: now, updatedAt: now }).where(eq(archiveEntries.campaignId, r.id));
    await writeAudit(tx, { actor: { type: "system" }, action: "archive_entry.taken_down", targetType: "campaign", targetId: r.id, meta: { why: "words" } });
    out.archive.push(r.name);
  }
  return out;
}

export const archiveAddressOf = (slug: string): string => bareAddress(archiveUrl(slug));
