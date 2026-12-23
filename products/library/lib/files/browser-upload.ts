import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { writeReceipts } from "@/lib/db/schema";
import type { Viewer } from "@/lib/spaces/access";
import type { Actor } from "@/lib/write/access";
import { notFound, refused } from "./http";
import { readableFileVersion } from "./read";
import { bodyOf } from "./serve";
import { uploadFilePage, uploadFileVersion, type Deps, type InTransaction } from "./upload";

class AlreadySaved extends Error {}
class Incomplete extends Error {}

/**
 * One random id per file selection. A check sends the same id without the bytes. A missing receipt is only
 * a snapshot: the original request might still commit during a retry, but both claim the same receipt
 * inside the version transaction, so only one can commit.
 */
export async function browserUpload(request: Request, actor: Viewer & Actor, pageId?: string, deps: Deps = {}): Promise<Response> {
  const q = new URL(request.url).searchParams;
  const base = q.get("base");
  const baseVersion = base !== null && /^\d+$/.test(base) ? Number(base) : undefined;
  const spaceId = q.get("spaceId") ?? "";
  const parentId = q.get("parentId") || null;
  const fileName = q.get("name");
  const save = async (inTransaction?: InTransaction) => {
    const input = { actor, fileName, body: bodyOf(request), inTransaction };
    const result = pageId === undefined
      ? await uploadFilePage({ ...input, spaceId, parentId }, deps)
      : await uploadFileVersion({ ...input, organisationId: actor.organisationId, pageId, baseVersion }, deps);
    if (!result.ok) return refused(result);
    return Response.json({ pageId: result.pageId, version: result.version }, { status: 201 });
  };

  const id = request.headers.get("X-Upload-Id");
  const check = request.headers.has("X-Upload-Check");
  // Existing callers without a retry id keep the original streaming endpoint.
  if (id === null && !check) return save();
  const size = request.headers.get("X-Upload-Size");
  if (!id || !/^[a-f0-9-]{36}$/.test(id) || !size || !/^\d{1,15}$/.test(size)) {
    return Response.json({ message: "Invalid upload details." }, { status: 400 });
  }

  const db = deps.db ?? getDb();
  const key = { organisationId: actor.organisationId, actorId: actor.id, idempotencyKey: `browser-upload:${id}` };
  const target = pageId === undefined ? ["new", spaceId, parentId] : ["version", pageId, baseVersion];
  const requestHash = createHash("sha256").update(JSON.stringify(["browser-upload", ...target, fileName, size])).digest("hex");
  const receipt = async () => {
    const [row] = await db.select().from(writeReceipts).where(and(
      eq(writeReceipts.organisationId, key.organisationId),
      eq(writeReceipts.actorId, key.actorId),
      eq(writeReceipts.idempotencyKey, key.idempotencyKey),
    ));
    if (!row) return null;
    const version = row.result.version;
    if (row.requestHash !== requestHash || typeof version !== "number") {
      return Response.json({ message: "This upload id was already used for a different file." }, { status: 409 });
    }
    if (!(await readableFileVersion(db, actor, row.pageId, version))) return notFound();
    return Response.json({ pageId: row.pageId, version });
  };
  const existing = await receipt();
  if (existing) return existing;
  if (check) return Response.json({ received: false });

  try {
    const response = await save(async (tx, done) => {
      if (done.size !== Number(size)) throw new Incomplete();
      const [stored] = await tx.insert(writeReceipts)
        .values({ ...key, requestHash, pageId: done.pageId, result: { version: done.version } })
        .onConflictDoNothing().returning({ id: writeReceipts.pageId });
      if (!stored) throw new AlreadySaved();
    });
    // The first upload may have advanced the base version or filled the quota while this one streamed.
    return response.ok ? response : (await receipt()) ?? response;
  } catch (error) {
    if (error instanceof AlreadySaved) return (await receipt()) ?? notFound();
    if (error instanceof Incomplete) return Response.json({ message: "The upload was incomplete. Try again." }, { status: 400 });
    throw error;
  }
}
