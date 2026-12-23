import { createHash } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { segments, topics } from "@/lib/db/schema";
import { asksSeen } from "@/lib/feedback/asks";
import type { CampaignRow } from "./campaigns";
import { getVersions } from "./versions";
import { archiveDecision } from "@/lib/emails/archive-choice";
import { readyTranslationsOf, type ReadyTranslations } from "./ready-translations";

/**
 * What a person looked at before they let a campaign go. Each release takes it again under the campaign's lock and
 * refuses when they differ, so what goes is what was looked at.
 */
export const CHANGED_SINCE_OPENED = "This email changed since you opened it. Look at it again.";

type Seen = Pick<CampaignRow, "subject" | "subjectTest" | "document" | "senderId" | "topicId" | "audience" | "segmentId" | "askedFor" | "scheduledAt" | "frozen"> & {
  id?: string;
  archiveChoice?: "show" | "hide" | null;
  journeyId?: string | null;
  pastCap?: boolean;
  sendTiming?: "at_once" | "person_hour";
  sendWindowHours?: number;
  releasedTranslations?: CampaignRow["releasedTranslations"];
};

export function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined);
    return `{${entries
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, v]) => `${JSON.stringify(k)}:${stable(v)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

/**
 * Inside a transaction, `lock` holds the segment and the topic it reads until the caller commits, so neither can
 * change between the comparison and the release.
 */
export async function campaignFingerprint(dbx: DbOrTx, c: Seen, opts: { lock?: boolean } = {}): Promise<string> {
  const segmentQuery = c.segmentId ? dbx.select({ rules: segments.rules, kind: segments.kind }).from(segments).where(eq(segments.id, c.segmentId)).limit(1) : null;
  const topicQuery = c.topicId ? dbx.select({ rule: topics.audienceRule }).from(topics).where(eq(topics.id, c.topicId)).limit(1) : null;
  const [segment] = segmentQuery ? await (opts.lock ? segmentQuery.for("share") : segmentQuery) : [];
  const [topic] = topicQuery ? await (opts.lock ? topicQuery.for("share") : topicQuery) : [];
  const seen = {
    subject: c.frozen?.subject ?? c.subject,
    second: (c.frozen ? c.frozen.subjectTest : c.subjectTest)?.subject ?? null,
    document: c.frozen?.document ?? c.document,
    sender: c.senderId,
    topic: c.topicId,
    rule: topic?.rule ?? null,
    audience: c.audience,
    segment: c.segmentId,
    segmentRules: segment ? { kind: segment.kind, rules: segment.rules } : null,
    time: (c.askedFor ?? c.scheduledAt)?.toISOString() ?? null,
    // Absent for an email with no asks, so its fingerprint is as it always was.
    asks: c.frozen ? (c.frozen.asks ?? undefined) : await asksSeen(dbx, { blocks: [...c.document.blocks, ...Object.values((await translationsSeen(dbx, c, {})) ?? {}).flatMap((t) => t.document.blocks)] }, opts),
    // The winner goes as part of what the person releases, so the whole test is in it. An older test of two subjects
    // keeps the fingerprint it always had.
    test: await testSeen(dbx, c),
    // Who sees what is decided by these segments.
    conditionSegments: await conditionSegmentsSeen(dbx, await documentsSeen(dbx, c), opts),
    // Absent for a campaign that does not show in the archive, so its fingerprint is as it always was.
    archive: c.frozen ? c.frozen.archive : await archiveDecision(dbx, c),
    // Let past the frequency cap: a release covers who it reaches. Absent when not, so its fingerprint is as it was.
    pastCap: (c.frozen ? c.frozen.pastCap : c.pastCap) ? true : undefined,
    // Absent for all at once, so that fingerprint is as it always was.
    sendHours: c.frozen ? c.frozen.sendHours : c.sendTiming === "person_hour" ? { windowHours: c.sendWindowHours ?? 24 } : undefined,
    // Absent with no translation that would ride, so its fingerprint is as it was.
    translations: await translationsSeen(dbx, c, opts),
  };
  return createHash("sha256").update(stable(seen)).digest("base64url").slice(0, 22);
}

async function translationsSeen(dbx: DbOrTx, c: Seen, opts: { lock?: boolean }): Promise<ReadyTranslations | undefined> {
  const seen = c.frozen ? c.frozen.translations : (c.releasedTranslations ?? (c.id ? await readyTranslationsOf(dbx, c.id, opts) : undefined));
  return seen && Object.keys(seen).length ? seen : undefined;
}

async function testSeen(dbx: DbOrTx, c: Seen): Promise<unknown> {
  const test = c.frozen ? c.frozen.subjectTest : c.subjectTest;
  if (!test?.what) return undefined;
  if (c.frozen) return { ...test, versions: c.frozen.versions ?? null };
  const docs = test.what === "body" && c.id ? await getVersions(dbx, c.id) : {};
  return { ...test, documents: docs };
}

async function documentsSeen(dbx: DbOrTx, c: Seen): Promise<Array<CampaignRow["document"]>> {
  const translated = Object.values((await translationsSeen(dbx, c, {})) ?? {}).map((t) => t.document);
  const a = c.frozen?.document ?? c.document;
  const test = c.frozen ? c.frozen.subjectTest : c.subjectTest;
  if (test?.what !== "body") return [a, ...translated];
  if (c.frozen) return [a, ...(c.frozen.versions ?? []).map((v) => v.document), ...translated];
  return c.id ? [a, ...Object.values(await getVersions(dbx, c.id)), ...translated] : [a, ...translated];
}

async function conditionSegmentsSeen(dbx: DbOrTx, docs: ReadonlyArray<CampaignRow["document"]>, opts: { lock?: boolean }): Promise<unknown> {
  const ids = [...new Set(docs.flatMap((doc) => (doc.settings.conditions ?? []).flatMap((k) => (k.when.kind === "segment" && !k.when.frozen ? [k.when.segment_id] : []))))];
  if (!ids.length) return undefined;
  const query = dbx.select({ id: segments.id, kind: segments.kind, rules: segments.rules }).from(segments).where(inArray(segments.id, ids));
  const rows = await (opts.lock ? query.for("share") : query);
  return rows.sort((a, b) => (a.id < b.id ? -1 : 1));
}

/** The refusal when a fingerprint was given and the campaign no longer has it; null when it may go. */
export async function changedSince(dbx: DbOrTx, c: Seen, given: unknown): Promise<string | null> {
  if (given === undefined || given === null || given === "") return null;
  return (await campaignFingerprint(dbx, c, { lock: true })) === given ? null : CHANGED_SINCE_OPENED;
}
