import { and, count, desc, eq, gt, isNotNull, isNull, lt, lte, ne, or, sql, sum } from "drizzle-orm";
import { isForeignKeyViolation, isUniqueViolation } from "@codefox/shared/http/action.ts";
import { ObjectExistsError } from "@codefox/shared/storage/index.ts";
import { decodeCursor, encodeCursor } from "@codefox/shared/list/cursor.ts";
import { newId } from "@/common/ids";
import type { Db, DbOrTx } from "@/db/client";
import { identities, orgs, suiteFiles, suiteFileTokens, type SuiteFileRow } from "@/db/schema";
import { writeAudit } from "@/modules/audit/service";
import { sha256Hex } from "@codefox/shared/auth/tokens.ts";
import { sniffMime } from "@/suite-mcp/file-content";
import {
  FILE_TTL_MS,
  MAX_FILE_BYTES,
  ORG_QUOTA_BYTES,
  TRANSFER_TOKEN_TTL_MS,
  type CreateRefusal,
  type PendingRefusal,
  type FileReadPurpose,
  type FileSource,
  type FileStore,
  type SuiteFileMeta,
} from "@/suite-mcp/files";
import { objectKeyFor, suiteFileObjects } from "./store";
import { mintTransferToken, parseTransferToken, verifyTransferToken, type TransferKind } from "./token";

/**
 * Every read is scoped to the owner: somebody else's file id is answered exactly as one that does not exist.
 * The audit row is in the act's transaction and never holds the bytes. The organisation's quota is summed
 * under an advisory lock, so two racing writes cannot both take the last megabyte.
 * The store is not in the database's transaction, so one rule keeps them agreeing: **no object exists that no
 * row names.**
 * - A write commits its row first (`pending`, with key and size), then the object, then marks it `ready`. A
 * process that dies in between leaves a pending row the purge deletes, object and all.
 * - A delete marks the row `deleted` in the audited transaction, and only then deletes the object and the row.
 * An object that could not be deleted is retried by the next purge.
 * - Library keeps a deleted object in its own backups for its retention period: "gone" means no key and no row
 * reach it.
 */

const ENTITY = "suite_file";

interface FileOwner {
  identityId: string;
  orgId: string;
}

function toMeta(row: Omit<SuiteFileRow, "bytes" | "objectKey">): SuiteFileMeta {
  return {
    id: row.id,
    fileName: row.fileName,
    mimeType: row.mimeType,
    size: row.sizeBytes,
    sha256: row.sha256,
    source: row.source,
    sourceProduct: row.sourceProduct,
    sourceTool: row.sourceTool,
    createdAt: row.createdAt.toISOString(),
    expiresAt: row.expiresAt.toISOString(),
  };
}

/** Every column but the bytes. */
const META = {
  id: suiteFiles.id,
  orgId: suiteFiles.orgId,
  ownerIdentityId: suiteFiles.ownerIdentityId,
  fileName: suiteFiles.fileName,
  mimeType: suiteFiles.mimeType,
  sizeBytes: suiteFiles.sizeBytes,
  sha256: suiteFiles.sha256,
  status: suiteFiles.status,
  source: suiteFiles.source,
  sourceProduct: suiteFiles.sourceProduct,
  sourceTool: suiteFiles.sourceTool,
  createdAt: suiteFiles.createdAt,
  expiresAt: suiteFiles.expiresAt,
  objectKey: suiteFiles.objectKey,
};

/**
 * Far past the store's own timeout (`LIBRARY_OBJECT_TIMEOUT_MS`), so only a write whose process died is still
 * pending after it.
 */
const WRITE_RESERVATION_MS = TRANSFER_TOKEN_TTL_MS;

const isMissing = (error: unknown) => (error as NodeJS.ErrnoException | null)?.code === "ENOENT";

/** Writes in flight count (their row carries their size). A pending upload URL is 0 until its bytes arrive. */
export async function orgUsage(db: DbOrTx, orgId: string, now = new Date()): Promise<number> {
  const [row] = await db
    .select({ used: sum(suiteFiles.sizeBytes) })
    .from(suiteFiles)
    .where(and(eq(suiteFiles.orgId, orgId), ne(suiteFiles.status, "deleted"), gt(suiteFiles.expiresAt, now)));
  return Number(row?.used ?? 0);
}

/** A failure is left for the next purge and never thrown: the file is already gone to every reader. */
async function reapTombstone(db: Db, id: string, key: string): Promise<boolean> {
  try {
    await suiteFileObjects.deleteObject(key);
  } catch (error) {
    console.warn(`[suite-files] object delete failed file=${id}, retried by the purge: ${String(error).slice(0, 200)}`);
    return false;
  }
  await db.delete(suiteFiles).where(and(eq(suiteFiles.id, id), eq(suiteFiles.status, "deleted")));
  return true;
}

async function dropReservation(db: Db, id: string, key: string): Promise<void> {
  try {
    await suiteFileObjects.deleteObject(key);
  } catch {
    // The pending row stays; the purge deletes it, and the object, once its reservation lapses.
    return;
  }
  await db.delete(suiteFiles).where(and(eq(suiteFiles.id, id), eq(suiteFiles.status, "pending"), eq(suiteFiles.objectKey, key)));
}

const lockOrg = (tx: DbOrTx, orgId: string) => tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`suite_files:${orgId}`}))`);

type CreateFileResult = { ok: true; file: SuiteFileMeta; reused?: boolean } | CreateRefusal;

/**
 * The type is sniffed here, whoever called, so no path stores a type a client claimed. A `captured` file whose
 * bytes, name and owner match a live one is that one again. The row is reserved under the organisation's lock
 * and the object written outside it, so a slow store never holds up other writes. A store failure throws, with
 * the reservation undone.
 */
export async function createFile(
  db: Db,
  owner: FileOwner,
  input: { fileName: string; bytes: Uint8Array; source: FileSource; mimeHint?: string; product?: string; tool?: string },
  now = new Date(),
): Promise<CreateFileResult> {
  const size = input.bytes.byteLength;
  if (size > MAX_FILE_BYTES) return { ok: false, code: "too_large" };
  const mimeType = await sniffMime(input.bytes, input.fileName, input.mimeHint);
  const sha256 = sha256Hex(input.bytes);
  const reserved = await db.transaction(async (tx) => {
    await lockOrg(tx, owner.orgId);
    if (input.source === "captured") {
      const [same] = await tx
        .select(META)
        .from(suiteFiles)
        .where(
          and(
            eq(suiteFiles.ownerIdentityId, owner.identityId),
            eq(suiteFiles.sha256, sha256),
            eq(suiteFiles.fileName, input.fileName),
            eq(suiteFiles.status, "ready"),
            gt(suiteFiles.expiresAt, now),
          ),
        )
        .limit(1);
      if (same) return { ok: true as const, file: toMeta(same), reused: true };
    }
    const used = await orgUsage(tx, owner.orgId, now);
    if (used + size > ORG_QUOTA_BYTES) return { ok: false as const, code: "quota_exceeded" as const, usedBytes: used };
    const id = newId("fil");
    await tx.insert(suiteFiles).values({
      id,
      orgId: owner.orgId,
      ownerIdentityId: owner.identityId,
      fileName: input.fileName,
      mimeType,
      sizeBytes: size,
      sha256,
      objectKey: objectKeyFor(id),
      status: "pending",
      source: input.source,
      sourceProduct: input.source === "captured" ? (input.product ?? null) : null,
      sourceTool: input.source === "captured" ? (input.tool ?? null) : null,
      createdAt: now,
      expiresAt: new Date(now.getTime() + WRITE_RESERVATION_MS),
    });
    return { ok: "reserved" as const, id };
  });
  if (reserved.ok !== "reserved") return reserved;
  const key = objectKeyFor(reserved.id);
  try {
    await suiteFileObjects.putObject(key, Buffer.from(input.bytes));
  } catch (error) {
    await dropReservation(db, reserved.id, key);
    throw error;
  }
  const stored = await db.transaction(async (tx) => {
    const [row] = await tx
      .update(suiteFiles)
      .set({ status: "ready", expiresAt: new Date(now.getTime() + FILE_TTL_MS) })
      .where(and(eq(suiteFiles.id, reserved.id), eq(suiteFiles.status, "pending"), eq(suiteFiles.objectKey, key)))
      .returning(META);
    if (!row) return null;
    await writeAudit(tx, {
      actorIdentityId: owner.identityId,
      action: "suite_file.created",
      entityType: ENTITY,
      entityId: row.id,
      after: { fileName: input.fileName, mimeType, size, sha256, source: input.source, ...(input.product ? { product: input.product, tool: input.tool } : {}) },
    });
    return row;
  });
  if (!stored) {
    // Deleted or purged while its bytes were written: the object goes too.
    await dropReservation(db, reserved.id, key);
    throw new Error(`suite file ${reserved.id} was removed before its bytes were stored`);
  }
  return { ok: true, file: toMeta(stored) };
}

/**
 * A pending row counts 0 bytes against the quota, so without this an agent in a loop could mint rows and
 * upload URLs without end. Each slot frees itself within 15 minutes.
 */
export const MAX_PENDING_UPLOADS = 20;

export async function createPendingFile(
  db: Db,
  owner: FileOwner,
  input: { fileName: string; mimeHint?: string },
  now = new Date(),
): Promise<{ ok: true; file: SuiteFileMeta; token: string; expiresAt: Date } | PendingRefusal> {
  return db.transaction(async (tx) => {
    // The organisation lock also serialises one identity's creates, so two racing cannot both take the last slot.
    await lockOrg(tx, owner.orgId);
    const used = await orgUsage(tx, owner.orgId, now);
    if (used >= ORG_QUOTA_BYTES) return { ok: false as const, code: "quota_exceeded" as const, usedBytes: used };
    const [waiting] = await tx
      .select({ n: count() })
      .from(suiteFiles)
      .where(and(eq(suiteFiles.ownerIdentityId, owner.identityId), eq(suiteFiles.status, "pending"), gt(suiteFiles.expiresAt, now)));
    const pending = Number(waiting?.n ?? 0);
    if (pending >= MAX_PENDING_UPLOADS) return { ok: false as const, code: "too_many_pending" as const, pending };
    const id = newId("fil");
    const minted = mintTransferToken("upload", id, owner.identityId, now.getTime());
    const [row] = await tx
      .insert(suiteFiles)
      .values({
        id,
        orgId: owner.orgId,
        ownerIdentityId: owner.identityId,
        fileName: input.fileName,
        // The real type is sniffed when the bytes arrive; the hint is believed then only for a text subtype.
        mimeType: input.mimeHint && /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(input.mimeHint) ? input.mimeHint : "application/octet-stream",
        status: "pending",
        source: "upload",
        createdAt: now,
        expiresAt: minted.expiresAt,
      })
      .returning(META);
    await writeAudit(tx, {
      actorIdentityId: owner.identityId,
      action: "suite_file.upload_started",
      entityType: ENTITY,
      entityId: id,
      after: { fileName: input.fileName, expiresAt: minted.expiresAt.toISOString() },
    });
    return { ok: true as const, file: toMeta(row!), token: minted.token, expiresAt: minted.expiresAt };
  });
}

/** Null for anyone else's. Not audited: it reads no content. */
export async function fileMeta(db: DbOrTx, owner: FileOwner, id: string, now = new Date()): Promise<SuiteFileMeta | null> {
  const [row] = await db
    .select(META)
    .from(suiteFiles)
    .where(and(eq(suiteFiles.id, id), eq(suiteFiles.ownerIdentityId, owner.identityId), eq(suiteFiles.status, "ready"), gt(suiteFiles.expiresAt, now)))
    .limit(1);
  return row ? toMeta(row) : null;
}

/** The read is audited. Null for anyone else's, pending, expired or unknown. */
export async function readFile(
  db: Db,
  owner: FileOwner,
  id: string,
  purpose: FileReadPurpose | "download_url",
  context: { product?: string; tool?: string } = {},
  now = new Date(),
): Promise<{ file: SuiteFileMeta; bytes: Buffer } | null> {
  const [row] = await db
    .select({ ...META, bytes: suiteFiles.bytes })
    .from(suiteFiles)
    .where(and(eq(suiteFiles.id, id), eq(suiteFiles.ownerIdentityId, owner.identityId), eq(suiteFiles.status, "ready"), gt(suiteFiles.expiresAt, now)))
    .limit(1);
  if (!row) return null;
  let bytes: Buffer;
  if (row.objectKey) {
    try {
      bytes = await suiteFileObjects.getObject(row.objectKey);
    } catch (error) {
      // Deleted between the row and the object: as gone as if the row had been read a moment later.
      if (isMissing(error)) return null;
      throw error;
    }
  } else if (row.bytes) {
    bytes = row.bytes;
  } else {
    return null;
  }
  await writeAudit(db, {
    actorIdentityId: owner.identityId,
    action: "suite_file.read",
    entityType: ENTITY,
    entityId: id,
    after: { purpose, size: row.sizeBytes, ...(context.product ? { product: context.product, tool: context.tool } : {}) },
  });
  return { file: toMeta(row), bytes };
}

/**
 * A read served from text kept earlier, audited all the same. `file` must be what `fileMeta` answered for this
 * owner in the same call: that query is the ownership check.
 */
async function noteFileRead(db: Db, owner: FileOwner, file: SuiteFileMeta, purpose: FileReadPurpose): Promise<void> {
  await writeAudit(db, {
    actorIdentityId: owner.identityId,
    action: "suite_file.read",
    entityType: ENTITY,
    entityId: file.id,
    after: { purpose, size: file.size, kept: true },
  });
}

export async function listFiles(
  db: DbOrTx,
  owner: FileOwner,
  input: { limit: number; cursor?: string | null },
  now = new Date(),
): Promise<{ files: SuiteFileMeta[]; nextCursor: string | null } | { invalidCursor: true }> {
  const cursor = decodeCursor(input.cursor ?? null);
  if (cursor === "invalid" || (cursor && cursor.k === null)) return { invalidCursor: true };
  const after = cursor
    ? or(lt(suiteFiles.createdAt, new Date(cursor.k!)), and(eq(suiteFiles.createdAt, new Date(cursor.k!)), lt(suiteFiles.id, cursor.id)))
    : undefined;
  const rows = await db
    .select(META)
    .from(suiteFiles)
    .where(and(eq(suiteFiles.ownerIdentityId, owner.identityId), eq(suiteFiles.status, "ready"), gt(suiteFiles.expiresAt, now), after))
    .orderBy(desc(suiteFiles.createdAt), desc(suiteFiles.id))
    .limit(input.limit + 1);
  const page = rows.slice(0, input.limit);
  const last = page[page.length - 1];
  return { files: page.map(toMeta), nextCursor: rows.length > input.limit && last ? encodeCursor({ k: last.createdAt, id: last.id }) : null };
}

/**
 * False for anyone else's or unknown. A file with an object is tombstoned in the audited transaction and
 * deleted after it.
 */
export async function deleteFile(db: Db, owner: FileOwner, id: string): Promise<boolean> {
  const gone = await db.transaction(async (tx) => {
    const mine = and(eq(suiteFiles.id, id), eq(suiteFiles.ownerIdentityId, owner.identityId), ne(suiteFiles.status, "deleted"));
    const returning = { fileName: suiteFiles.fileName, sizeBytes: suiteFiles.sizeBytes, source: suiteFiles.source, objectKey: suiteFiles.objectKey };
    const [row] =
      (await tx.delete(suiteFiles).where(and(mine, isNull(suiteFiles.objectKey))).returning(returning)).concat(
        await tx.update(suiteFiles).set({ status: "deleted" }).where(and(mine, isNotNull(suiteFiles.objectKey))).returning(returning),
      );
    if (!row) return null;
    await writeAudit(tx, {
      actorIdentityId: owner.identityId,
      action: "suite_file.deleted",
      entityType: ENTITY,
      entityId: id,
      before: { fileName: row.fileName, size: row.sizeBytes, source: row.source },
    });
    return row;
  });
  if (!gone) return false;
  if (gone.objectKey) await reapTombstone(db, id, gone.objectKey);
  return true;
}

/**
 * So an upload accepted before its URL lapsed can still finish (`completeUpload` judges expiry when the PUT
 * was accepted). One still streaming after that finds its row purged and is refused.
 */
export const UPLOAD_COMPLETION_GRACE_MS = 60 * 60_000;

const REAP_BATCH = 500;

/**
 * Expired files, pending files past the completion grace, and redemption records of dead tokens. One audit row
 * per purge, with how many and the first hundred ids. Objects are deleted after the transaction; a failure
 * there is retried next hour, never thrown.
 */
export async function purgeExpiredSuiteFiles(db: Db, now = new Date()): Promise<number> {
  const purged = await db.transaction(async (tx) => {
    const expired = and(
      ne(suiteFiles.status, "deleted"),
      or(
        and(ne(suiteFiles.status, "pending"), lte(suiteFiles.expiresAt, now)),
        lte(suiteFiles.expiresAt, new Date(now.getTime() - UPLOAD_COMPLETION_GRACE_MS)),
      ),
    );
    const gone = (await tx.delete(suiteFiles).where(and(expired, isNull(suiteFiles.objectKey))).returning({ id: suiteFiles.id })).concat(
      await tx.update(suiteFiles).set({ status: "deleted" }).where(and(expired, isNotNull(suiteFiles.objectKey))).returning({ id: suiteFiles.id }),
    );
    await tx.delete(suiteFileTokens).where(lte(suiteFileTokens.expiresAt, now));
    if (gone.length) {
      await writeAudit(tx, {
        actorIdentityId: null,
        action: "suite_file.purged",
        entityType: ENTITY,
        entityId: "expired",
        after: { count: gone.length, ids: gone.slice(0, 100).map((g) => g.id) },
      });
    }
    return gone.length;
  });
  const tombstones = await db
    .select({ id: suiteFiles.id, objectKey: suiteFiles.objectKey })
    .from(suiteFiles)
    .where(eq(suiteFiles.status, "deleted"))
    .limit(REAP_BATCH);
  for (const t of tombstones) await reapTombstone(db, t.id, t.objectKey!);
  return purged;
}

const MOVE_BATCH = 20;

export interface MoveResult {
  moved: number;
  /** The store failed, or held other bytes under the key. */
  failed: number;
  left: number;
}

/**
 * Each file is written, read back and compared with its digest, and only then is its row repointed and its
 * copy dropped, in one UPDATE: a file is never in neither place. A key already holding the same bytes is taken
 * as written; one holding other bytes is left alone and counted as failed.
 */
export async function moveLegacySuiteFiles(db: Db, now = new Date()): Promise<MoveResult> {
  const live = and(eq(suiteFiles.status, "ready"), isNotNull(suiteFiles.bytes), gt(suiteFiles.expiresAt, now));
  const rows = await db
    .select({ id: suiteFiles.id, bytes: suiteFiles.bytes, sha256: suiteFiles.sha256 })
    .from(suiteFiles)
    .where(live)
    .orderBy(suiteFiles.id)
    .limit(MOVE_BATCH);
  const moved: string[] = [];
  let failed = 0;
  for (const row of rows) {
    const key = objectKeyFor(row.id);
    try {
      try {
        await suiteFileObjects.putObject(key, row.bytes!);
      } catch (error) {
        if (!(error instanceof ObjectExistsError)) throw error;
      }
      if (sha256Hex(await suiteFileObjects.getObject(key)) !== row.sha256) {
        console.warn(`[suite-files] move skipped file=${row.id}: the store holds other bytes under its key`);
        failed += 1;
        continue;
      }
      const [repointed] = await db
        .update(suiteFiles)
        .set({ bytes: null, objectKey: key })
        .where(and(eq(suiteFiles.id, row.id), eq(suiteFiles.status, "ready"), isNotNull(suiteFiles.bytes)))
        .returning({ id: suiteFiles.id });
      if (repointed) moved.push(row.id);
      // Deleted or purged meanwhile: the copy just written is nobody's.
      else await suiteFileObjects.deleteObject(key);
    } catch (error) {
      console.warn(`[suite-files] move failed file=${row.id}: ${String(error).slice(0, 200)}`);
      failed += 1;
    }
  }
  if (moved.length) {
    await writeAudit(db, {
      actorIdentityId: null,
      action: "suite_file.moved_to_store",
      entityType: ENTITY,
      entityId: "legacy",
      after: { count: moved.length, ids: moved.slice(0, 100) },
    });
  }
  const [count] = await db.select({ n: sql<number>`count(*)::int` }).from(suiteFiles).where(live);
  return { moved: moved.length, failed, left: count?.n ?? 0 };
}

const UPLOAD_PATH = "/api/suite/files/upload/";
const DOWNLOAD_PATH = "/api/suite/files/download/";

/** Null for anyone else's file. */
export async function mintDownloadToken(db: DbOrTx, owner: FileOwner, id: string, now = new Date()): Promise<{ token: string; expiresAt: Date } | null> {
  const meta = await fileMeta(db, owner, id, now);
  return meta ? mintTransferToken("download", id, owner.identityId, now.getTime()) : null;
}

export type TransferRefusal = "invalid_token" | "expired" | "used" | "not_found";

/** Shown genuine and live for its file, not yet redeemed. */
interface CheckedTransfer {
  file: Omit<SuiteFileRow, "bytes">;
  owner: FileOwner;
  jti: string;
  tokenExpiresAt: Date;
  /** An upload accepted then may finish after the token lapses. */
  acceptedAt: Date;
}

/**
 * Does not redeem. The file's owner, read from the row and still active, must be who the token was signed for.
 * A forged or unknown token and a suspended owner are the same refusal. An upload token whose file is no
 * longer pending is `used`, refused unread.
 */
export async function checkTransferToken(
  db: DbOrTx,
  token: string,
  kind: TransferKind,
  now = new Date(),
): Promise<({ ok: true } & CheckedTransfer) | { ok: false; code: TransferRefusal }> {
  const parsed = parseTransferToken(token);
  if (!parsed) return { ok: false, code: "invalid_token" };
  const [row] = await db
    .select({ ...META, identityStatus: identities.status, orgStatus: orgs.status })
    .from(suiteFiles)
    .innerJoin(identities, eq(suiteFiles.ownerIdentityId, identities.id))
    .innerJoin(orgs, eq(suiteFiles.orgId, orgs.id))
    .where(eq(suiteFiles.id, parsed.fileId))
    .limit(1);
  if (!row || row.identityStatus !== "active" || row.orgStatus !== "active") return { ok: false, code: "invalid_token" };
  // The signature is checked with no clock first, so an expired token says so only once it is shown genuine.
  if (!verifyTransferToken(token, kind, row.ownerIdentityId, 0)) return { ok: false, code: "invalid_token" };
  if (parsed.expiresMs <= now.getTime()) return { ok: false, code: "expired" };
  const wantStatus = kind === "upload" ? "pending" : "ready";
  // A pending row with a key is an upload whose bytes are already being stored: this URL is spent.
  const inFlight = kind === "upload" && row.objectKey !== null;
  if (row.status !== wantStatus || inFlight || row.expiresAt.getTime() <= now.getTime()) return { ok: false, code: kind === "upload" ? "used" : "not_found" };
  const { identityStatus: _i, orgStatus: _o, ...file } = row;
  return {
    ok: true,
    file,
    owner: { identityId: row.ownerIdentityId, orgId: row.orgId },
    jti: parsed.jti,
    tokenExpiresAt: new Date(parsed.expiresMs),
    acceptedAt: now,
  };
}

/**
 * For a download only: recording the jti gives two racing requests one success between them. An upload's jti
 * is recorded by `completeUpload`, so a refused or dropped upload leaves its URL usable.
 */
export async function redeemTransferToken(
  db: Db,
  token: string,
  kind: TransferKind,
  now = new Date(),
): Promise<({ ok: true } & CheckedTransfer) | { ok: false; code: TransferRefusal }> {
  const checked = await checkTransferToken(db, token, kind, now);
  if (!checked.ok) return checked;
  try {
    await db.insert(suiteFileTokens).values({ jti: checked.jti, fileId: checked.file.id, kind, redeemedAt: now, expiresAt: checked.tokenExpiresAt });
  } catch (error) {
    if (isUniqueViolation(error)) return { ok: false, code: "used" };
    // The file was deleted between the check and the redemption: its token's only foreign key fails.
    if (isForeignKeyViolation(error)) return { ok: false, code: "not_found" };
    throw error;
  }
  return checked;
}

/**
 * The jti is recorded in the transaction that stores the bytes, so the URL is spent only by an upload that was
 * stored. Expiry is judged at `accepted.acceptedAt`. Two completions racing with one token are serialised by
 * the organisation lock. `gone`: no longer waiting for its bytes. A store failure throws with the reservation
 * undone, so the URL can be used again.
 */
export async function completeUpload(
  db: Db,
  accepted: CheckedTransfer,
  bytes: Uint8Array,
  now = new Date(),
): Promise<{ ok: true; file: SuiteFileMeta } | CreateRefusal | { ok: false; code: "gone" }> {
  const { file } = accepted;
  const size = bytes.byteLength;
  if (size > MAX_FILE_BYTES) return { ok: false, code: "too_large" };
  const mimeType = await sniffMime(bytes, file.fileName, file.mimeType);
  const sha256 = sha256Hex(bytes);
  const key = objectKeyFor(file.id);
  const reserved = await db.transaction(async (tx) => {
    await lockOrg(tx, file.orgId);
    const used = await orgUsage(tx, file.orgId, now);
    if (used + size > ORG_QUOTA_BYTES) return { ok: false as const, code: "quota_exceeded" as const, usedBytes: used };
    const [row] = await tx
      .update(suiteFiles)
      .set({ objectKey: key, sizeBytes: size, sha256, mimeType })
      .where(and(eq(suiteFiles.id, file.id), eq(suiteFiles.status, "pending"), isNull(suiteFiles.objectKey), gt(suiteFiles.expiresAt, accepted.acceptedAt)))
      .returning({ id: suiteFiles.id });
    if (!row) return { ok: false as const, code: "gone" as const };
    return { ok: "reserved" as const };
  });
  if (reserved.ok !== "reserved") return reserved;
  try {
    await suiteFileObjects.putObject(key, Buffer.from(bytes));
  } catch (error) {
    await releaseUpload(db, file.id, key);
    throw error;
  }
  const stored = await db.transaction(async (tx) => {
    const [row] = await tx
      .update(suiteFiles)
      .set({ status: "ready", expiresAt: new Date(now.getTime() + FILE_TTL_MS) })
      .where(and(eq(suiteFiles.id, file.id), eq(suiteFiles.status, "pending"), eq(suiteFiles.objectKey, key)))
      .returning(META);
    if (!row) return null;
    // Only a stored upload spends its token. A conflict here would throw and leave the row pending for the purge.
    await tx.insert(suiteFileTokens).values({ jti: accepted.jti, fileId: file.id, kind: "upload", redeemedAt: now, expiresAt: accepted.tokenExpiresAt });
    await writeAudit(tx, {
      actorIdentityId: file.ownerIdentityId,
      action: "suite_file.created",
      entityType: ENTITY,
      entityId: file.id,
      after: { fileName: file.fileName, mimeType, size, sha256, source: "upload", via: "upload_url" },
    });
    return row;
  });
  if (!stored) {
    // Deleted or purged while its bytes were written: the object goes too.
    await dropReservation(db, file.id, key);
    return { ok: false, code: "gone" };
  }
  return { ok: true, file: toMeta(stored) };
}

/** After a failed write, so the URL can be used again. */
async function releaseUpload(db: Db, id: string, key: string): Promise<void> {
  try {
    await suiteFileObjects.deleteObject(key);
  } catch {
    // The reservation stays; the purge deletes the row and the object once the URL and its grace lapse.
    return;
  }
  await db
    .update(suiteFiles)
    .set({ objectKey: null, sizeBytes: 0, sha256: null })
    .where(and(eq(suiteFiles.id, id), eq(suiteFiles.status, "pending"), eq(suiteFiles.objectKey, key)));
}

/** Audited like any other read. */
export async function readRedeemedDownload(db: Db, owner: FileOwner, id: string, now = new Date()) {
  return readFile(db, owner, id, "download_url", {}, now);
}

export function suiteFileStore(db: Db, owner: FileOwner, urlFor: (path: string) => string): FileStore {
  return {
    create: (input) => createFile(db, owner, input),
    async createPending(input) {
      const pending = await createPendingFile(db, owner, input);
      if (!pending.ok) return pending;
      return { ok: true, file: pending.file, uploadUrl: urlFor(`${UPLOAD_PATH}${pending.token}`), expiresAt: pending.expiresAt.toISOString() };
    },
    read: (id, purpose, context) => readFile(db, owner, id, purpose, context),
    meta: (id) => fileMeta(db, owner, id),
    noteRead: (file, purpose) => noteFileRead(db, owner, file, purpose),
    list: (input) => listFiles(db, owner, input),
    remove: (id) => deleteFile(db, owner, id),
    async downloadUrl(id) {
      const minted = await mintDownloadToken(db, owner, id);
      return minted ? { url: urlFor(`${DOWNLOAD_PATH}${minted.token}`), expiresAt: minted.expiresAt.toISOString() } : null;
    },
  };
}
