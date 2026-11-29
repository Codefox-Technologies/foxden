import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { getDb, getMeetingById, scrubDeletedContent } from "@/lib/db";
import { isBrandMomentEnabled } from "../config";
import type { BrandMomentSource, BrandMomentStatus, BrandMomentView } from "../types";

/**
 * Persistence for the brand moment: one row per meeting, holding the composed
 * clip and its provenance.
 *
 * Every read and every write carries `org_id` alongside `meeting_id`, even
 * though the meeting id alone is a primary key. That is the point: an opaque id
 * that leaks — from a log, a URL, a screenshot — must not become a way to read
 * another tenant's client artwork. There is no unscoped accessor in this file,
 * and adding one would be the whole tenancy boundary gone.
 *
 * Like the Sidecar store beside it, this keeps a small in-memory fallback for
 * the no-database path (tests, and dev before migrate has run) so the feature's
 * behaviour can be exercised without Postgres. The fallback is tenant-scoped in
 * exactly the same way.
 */

export interface BrandMomentRecord {
  meetingId: string;
  orgId: string;
  status: BrandMomentStatus;
  source?: BrandMomentSource;
  inputHash?: string;
  assetId?: string;
  media?: Buffer;
  mediaBytes?: number;
  durationMs?: number;
  width?: number;
  height?: number;
  codec?: string;
  templateVersion?: string;
  attempts: number;
  presentCount: number;
  presentedAt?: string;
  lastErrorCode?: string;
  updatedAt?: string;
}

const globalForBrandMoment = globalThis as unknown as {
  __arcticBrandMoments?: Map<string, BrandMomentRecord>;
};
const mem = (globalForBrandMoment.__arcticBrandMoments ??= new Map<string, BrandMomentRecord>());

/**
 * The identity of a composition's INPUTS.
 *
 * Two presses with the same logo, label and accent are the same artifact, so
 * the second is answered from the first rather than paid for again. It hashes
 * the source bytes rather than a filename because a filename says nothing about
 * what was uploaded — and it is scoped by meeting so the hash is never a
 * cross-tenant lookup key.
 */
export function brandMomentInputHash(input: {
  meetingId: string;
  logo: Uint8Array;
  accent: string;
  label: string;
  templateVersion: string;
}): string {
  return createHash("sha256")
    .update(input.meetingId)
    .update("\0")
    .update(input.templateVersion)
    .update("\0")
    .update(input.accent)
    .update("\0")
    .update(input.label)
    .update("\0")
    .update(input.logo)
    .digest("hex")
    .slice(0, 32);
}

/**
 * A fresh opaque handle for a composed clip.
 *
 * Random rather than derived: an id derived from the meeting or the input hash
 * would let anyone holding one of those construct the other, and the whole
 * reason this is a separate handle is that it can be shown to a browser without
 * revealing anything. It is still resolved against org + meeting on every read
 * — the randomness is not the security control, it is what stops the handle
 * from being an oracle.
 */
export function newAssetId(): string {
  return randomBytes(16).toString("hex");
}

interface Row {
  meeting_id: string;
  org_id: string;
  status: string;
  source_label: string | null;
  source_domain: string | null;
  source_origin: string | null;
  accent: string | null;
  input_hash: string | null;
  asset_id: string | null;
  media_bytes: number | null;
  duration_ms: number | null;
  width: number | null;
  height: number | null;
  codec: string | null;
  template_version: string | null;
  attempts: number;
  present_count: number;
  presented_at: string | null;
  last_error_code: string | null;
  updated_at: string;
}

function decode(row: Row, media?: Buffer): BrandMomentRecord {
  const status = (["idle", "composing", "ready", "failed"] as const).includes(
    row.status as BrandMomentStatus,
  )
    ? (row.status as BrandMomentStatus)
    : "idle";
  return {
    meetingId: row.meeting_id,
    orgId: row.org_id,
    status,
    ...(row.source_label && row.accent
      ? {
          source: {
            label: row.source_label,
            ...(row.source_domain ? { domain: row.source_domain } : {}),
            origin: row.source_origin === "brand-kit" ? "brand-kit" : "manual",
            accent: row.accent,
          } satisfies BrandMomentSource,
        }
      : {}),
    ...(row.input_hash ? { inputHash: row.input_hash } : {}),
    ...(row.asset_id ? { assetId: row.asset_id } : {}),
    ...(media ? { media } : {}),
    ...(row.media_bytes !== null ? { mediaBytes: row.media_bytes } : {}),
    ...(row.duration_ms !== null ? { durationMs: row.duration_ms } : {}),
    ...(row.width !== null ? { width: row.width } : {}),
    ...(row.height !== null ? { height: row.height } : {}),
    ...(row.codec ? { codec: row.codec } : {}),
    ...(row.template_version ? { templateVersion: row.template_version } : {}),
    attempts: Number(row.attempts) || 0,
    presentCount: Number(row.present_count) || 0,
    ...(row.presented_at ? { presentedAt: row.presented_at } : {}),
    ...(row.last_error_code ? { lastErrorCode: row.last_error_code } : {}),
    updatedAt: row.updated_at,
  };
}

const COLUMNS = [
  "meeting_id",
  "org_id",
  "status",
  "source_label",
  "source_domain",
  "source_origin",
  "accent",
  "input_hash",
  "asset_id",
  "media_bytes",
  "duration_ms",
  "width",
  "height",
  "codec",
  "template_version",
  "attempts",
  "present_count",
  "presented_at",
  "last_error_code",
  "updated_at",
];

/** The row WITHOUT its blob — every read that does not need the bytes. */
export async function getBrandMoment(
  meetingId: string,
  orgId: string,
): Promise<BrandMomentRecord | null> {
  if (!isBrandMomentEnabled()) return null;
  const db = getDb();
  if (!db) {
    const row = mem.get(meetingId);
    if (!row || row.orgId !== orgId) return null;
    const meeting = await getMeetingById(meetingId);
    if (!meeting || meeting.orgId !== orgId) return null;
    const { media: _media, ...rest } = row;
    return rest;
  }
  const [row] = await db<Row[]>`
    select ${db(COLUMNS)} from sidecar_brand_moments
     where meeting_id = ${meetingId} and org_id = ${orgId} limit 1`;
  return row ? decode(row) : null;
}

/**
 * The BYTES, for the preview stream. Deliberately a separate call from
 * `getBrandMoment` and deliberately requiring the asset id as well as the
 * tenant: a caller must be asking for a specific artifact it already knows
 * about, which means a stale id cannot silently stream whatever replaced it.
 */
export async function getBrandMomentMedia(
  meetingId: string,
  orgId: string,
  assetId: string,
): Promise<{ bytes: Buffer; durationMs?: number } | null> {
  if (!isBrandMomentEnabled()) return null;
  const db = getDb();
  if (!db) {
    const row = mem.get(meetingId);
    if (!row || row.orgId !== orgId || row.assetId !== assetId || !row.media) return null;
    const meeting = await getMeetingById(meetingId);
    if (!meeting || meeting.orgId !== orgId) return null;
    return { bytes: row.media, ...(row.durationMs ? { durationMs: row.durationMs } : {}) };
  }
  const [row] = await db<{ media: Buffer | null; duration_ms: number | null }[]>`
    select media, duration_ms from sidecar_brand_moments
     where meeting_id = ${meetingId} and org_id = ${orgId} and asset_id = ${assetId}
       and status = 'ready' limit 1`;
  if (!row?.media) return null;
  return {
    bytes: Buffer.from(row.media),
    ...(row.duration_ms !== null ? { durationMs: row.duration_ms } : {}),
  };
}

/**
 * Claim the composing slot for this meeting, or refuse.
 *
 * ONE render per meeting at a time — the plan's rule, and the reason it is a
 * conditional UPDATE rather than a check followed by a write: two operators (or
 * one operator and their double-click) racing must produce one composition, not
 * two. Whoever loses is told the first is already running.
 */
export async function beginBrandMoment(
  meetingId: string,
  orgId: string,
  source: BrandMomentSource,
  inputHash: string,
): Promise<boolean> {
  if (!isBrandMomentEnabled()) return false;
  const meeting = await getMeetingById(meetingId);
  if (!meeting || meeting.orgId !== orgId) return false;
  const now = new Date().toISOString();
  const db = getDb();
  if (!db) {
    const existing = mem.get(meetingId);
    if (existing && existing.orgId !== orgId) return false;
    if (existing?.status === "composing") return false;
    mem.set(meetingId, {
      ...(existing ?? { presentCount: 0, attempts: 0 }),
      meetingId,
      orgId,
      status: "composing",
      source,
      inputHash,
      attempts: (existing?.attempts ?? 0) + 1,
      presentCount: existing?.presentCount ?? 0,
      updatedAt: now,
    });
    return true;
  }
  return db.begin(async (tx): Promise<boolean> => {
    await tx`
      insert into sidecar_brand_moments (meeting_id, org_id, status, created_at, updated_at)
           values (${meetingId}, ${orgId}, 'idle', ${now}, ${now})
      on conflict (meeting_id) do nothing`;
    // A racing claim blocks on this row's lock, then re-reads it as
    // 'composing' and updates nothing: exactly one caller wins.
    const res = await tx`
      update sidecar_brand_moments
         set status = 'composing', source_label = ${source.label},
             source_domain = ${source.domain ?? null}, source_origin = ${source.origin},
             accent = ${source.accent}, input_hash = ${inputHash}, attempts = attempts + 1,
             last_error_code = null, updated_at = ${now}
       where meeting_id = ${meetingId} and org_id = ${orgId} and status != 'composing'`;
    return res.count === 1;
  });
}

/** A composition that produced a validated artifact. */
export async function completeBrandMoment(
  meetingId: string,
  orgId: string,
  artifact: {
    assetId: string;
    media: Buffer;
    durationMs: number;
    width: number;
    height: number;
    codec: string;
    templateVersion: string;
  },
): Promise<boolean> {
  if (!isBrandMomentEnabled()) return false;
  const now = new Date().toISOString();
  const db = getDb();
  if (!db) {
    const existing = mem.get(meetingId);
    if (!existing || existing.orgId !== orgId) return false;
    mem.set(meetingId, {
      ...existing,
      status: "ready",
      assetId: artifact.assetId,
      media: artifact.media,
      mediaBytes: artifact.media.length,
      durationMs: artifact.durationMs,
      width: artifact.width,
      height: artifact.height,
      codec: artifact.codec,
      templateVersion: artifact.templateVersion,
      updatedAt: now,
    });
    delete mem.get(meetingId)!.lastErrorCode;
    return true;
  }
  const res = await db`
    update sidecar_brand_moments
       set status = 'ready', asset_id = ${artifact.assetId}, media = ${artifact.media},
           media_bytes = ${artifact.media.length}, duration_ms = ${artifact.durationMs},
           width = ${artifact.width}, height = ${artifact.height}, codec = ${artifact.codec},
           template_version = ${artifact.templateVersion},
           last_error_code = null, updated_at = ${now}
     where meeting_id = ${meetingId} and org_id = ${orgId}`;
  return res.count === 1;
}

/**
 * A composition that failed. Keeps whatever artifact was already there: the
 * plan's rule is that a failed regeneration does not cost the operator the last
 * good preview, so only the status and the error code move.
 */
export async function failBrandMoment(
  meetingId: string,
  orgId: string,
  code: string,
): Promise<void> {
  if (!isBrandMomentEnabled()) return;
  const now = new Date().toISOString();
  const db = getDb();
  if (!db) {
    const existing = mem.get(meetingId);
    if (!existing || existing.orgId !== orgId) return;
    // A previous good clip survives — the operator keeps their preview.
    mem.set(meetingId, {
      ...existing,
      status: existing.assetId ? "ready" : "failed",
      lastErrorCode: code,
      updatedAt: now,
    });
    return;
  }
  await db`
    update sidecar_brand_moments
       set status = case when asset_id is null then 'failed' else 'ready' end,
           last_error_code = ${code}, updated_at = ${now}
     where meeting_id = ${meetingId} and org_id = ${orgId}`;
}

/** Record that this clip went in front of a call. An audit fact, not a log line. */
export async function recordBrandMomentPresented(
  meetingId: string,
  orgId: string,
): Promise<void> {
  if (!isBrandMomentEnabled()) return;
  const now = new Date().toISOString();
  const db = getDb();
  if (!db) {
    const existing = mem.get(meetingId);
    if (!existing || existing.orgId !== orgId) return;
    mem.set(meetingId, {
      ...existing,
      presentCount: existing.presentCount + 1,
      presentedAt: now,
      updatedAt: now,
    });
    return;
  }
  await db`
    update sidecar_brand_moments
       set present_count = present_count + 1, presented_at = ${now}, updated_at = ${now}
     where meeting_id = ${meetingId} and org_id = ${orgId}`;
}

/**
 * Delete this meeting's artifact and everything describing it.
 *
 * The operator-facing half of retention. The other half is `on delete cascade`
 * on the meeting row, so a deleted meeting takes its client's frames with it
 * without anything having to remember to.
 */
export async function discardBrandMoment(meetingId: string, orgId: string): Promise<void> {
  if (!isBrandMomentEnabled()) return;
  const db = getDb();
  if (!db) {
    const existing = mem.get(meetingId);
    if (existing?.orgId === orgId) mem.delete(meetingId);
    return;
  }
  await db`delete from sidecar_brand_moments where meeting_id = ${meetingId} and org_id = ${orgId}`;
  // The clip is client artwork: reclaim its bytes like any other delete.
  scrubDeletedContent();
}

/** The record as the private panel is allowed to see it. Never the bytes. */
export function toBrandMomentView(
  record: BrandMomentRecord | null,
  opts: { held: boolean; canOperate: boolean },
): BrandMomentView {
  if (!record) {
    return { status: "idle", held: opts.held, canOperate: opts.canOperate, presentCount: 0 };
  }
  return {
    status: record.status,
    canOperate: opts.canOperate,
    ...(record.source ? { source: record.source } : {}),
    // Offered only for an artifact that exists and passed validation.
    ...(record.status === "ready" && record.assetId ? { assetId: record.assetId } : {}),
    ...(record.durationMs ? { durationMs: record.durationMs } : {}),
    ...(record.mediaBytes ? { sizeBytes: record.mediaBytes } : {}),
    ...(record.templateVersion ? { templateVersion: record.templateVersion } : {}),
    ...(record.lastErrorCode ? { errorCode: record.lastErrorCode } : {}),
    held: opts.held,
    presentCount: record.presentCount,
    ...(record.presentedAt ? { presentedAt: record.presentedAt } : {}),
    ...(record.updatedAt ? { updatedAt: record.updatedAt } : {}),
  };
}
