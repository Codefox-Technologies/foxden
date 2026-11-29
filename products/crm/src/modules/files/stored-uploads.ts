import path from "node:path";
import { newId } from "@/common/ids";
import type { Db, DbOrTx } from "@/db/client";
import { readStoredFile, saveStoredFile, storedNameFor } from "@/modules/client-record/store";
import { getPartnerDetail } from "@/modules/partners/repository";
import { updatePartner } from "@/modules/partners/service";
import { getProposal } from "@/modules/proposals/repository";
import { createProposal } from "@/modules/proposals/service";

/**
 * The two older file uploads (a proposal document on an opportunity, a partner's signed agreement) and their
 * downloads, once: the `/api/proposals` and `/api/partners/<id>/agreement` routes read a form and call these, and so
 * do the MCP tools that take and return the same files.
 */

// Reject anything larger: an uncapped upload can fill the disk or OOM the box.
export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024; // 20 MB

/** One file as it arrived: its name as the person had it, its bytes, its type. */
export interface Upload {
  name: string;
  bytes: Buffer;
  type?: string | null;
}

/** A refusal, with the status the route answers it with. */
export interface UploadRefusal {
  ok: false;
  status: number;
  error: string;
}

/**
 * Sanitize a user-supplied filename for DISPLAY and extension only. `basename`
 * drops any directory component; the rest keeps this out of headers/UI cleanly.
 * This value is NEVER used to build a filesystem path: the on-disk name is the
 * generated `stored_name`.
 */
function sanitizeFilename(name: string): string {
  const base = path.basename(name).replace(/[^\w.\- ]/g, "_").trim();
  return base.slice(0, 200) || "file";
}

async function store(prefix: "prop" | "pagr", file: Upload) {
  const original = sanitizeFilename(file.name || "file");
  // Generated on-disk name, NEVER the user's filename. Only the extension of the
  // sanitized original is carried over, for download convenience.
  const storedName = storedNameFor(newId(prefix), original);
  await saveStoredFile(storedName, file.bytes);
  return { fileName: original, storedName, contentType: file.type || "application/octet-stream", sizeBytes: file.bytes.length };
}

function tooLarge(file: Upload | undefined): UploadRefusal | null {
  return file && file.bytes.length > MAX_UPLOAD_BYTES ? { ok: false, status: 413, error: "File exceeds the 20 MB limit" } : null;
}

/** A proposal on an opportunity: a record with or without a file ("upload OR create"). */
export async function uploadProposal(
  db: Db,
  input: { dealId: string; name: string; proposalDate?: string; status?: string; value?: string; notes?: string; file?: Upload },
  actorUserId: string,
): Promise<{ ok: true; proposalId: string } | UploadRefusal> {
  const dealId = input.dealId.trim();
  const name = input.name.trim();
  if (!dealId || !name) return { ok: false, status: 400, error: "dealId and name are required" };
  const file = input.file && input.file.bytes.length > 0 ? input.file : undefined;
  const refused = tooLarge(file);
  if (refused) return refused;
  const fileMeta = file ? await store("prop", file) : undefined;
  try {
    const proposalId = await db.transaction((tx) =>
      createProposal(
        tx,
        {
          dealId,
          name,
          proposalDate: input.proposalDate ?? "",
          status: input.status?.trim() || undefined,
          value: input.value?.trim() || undefined,
          notes: input.notes?.trim() || undefined,
          ...fileMeta,
        },
        actorUserId,
      ),
    );
    return { ok: true, proposalId };
  } catch (err) {
    return { ok: false, status: 400, error: (err as Error).message };
  }
}

/** A partner's signed agreement, replacing the one on file. */
export async function uploadPartnerAgreement(
  db: Db,
  partnerId: string,
  file: Upload,
  actorUserId: string,
): Promise<{ ok: true } | UploadRefusal> {
  if (file.bytes.length === 0) return { ok: false, status: 400, error: "Choose a file to upload" };
  const refused = tooLarge(file);
  if (refused) return refused;
  const meta = await store("pagr", file);
  try {
    await db.transaction((tx) =>
      updatePartner(
        tx,
        partnerId,
        {
          agreementFileName: meta.fileName,
          agreementStoredName: meta.storedName,
          agreementContentType: meta.contentType,
          agreementSizeBytes: meta.sizeBytes,
        },
        actorUserId,
      ),
    );
  } catch (err) {
    // updatePartner throws "Partner not found" for a bad id: the file just written
    // is orphaned on disk (a stored file with no row is never served, because the
    // path comes from the row).
    return { ok: false, status: 400, error: (err as Error).message };
  }
  return { ok: true };
}

/** A stored file as it downloads: bytes, the name it was uploaded under, its type. */
export interface StoredDownload {
  bytes: Buffer;
  fileName: string;
  contentType: string;
}

export async function proposalFile(db: DbOrTx, proposalId: string): Promise<StoredDownload | { missing: "not found" | "file missing" }> {
  const proposal = await getProposal(db, proposalId);
  if (!proposal || !proposal.storedName) return { missing: "not found" };
  const bytes = await readStoredFile(proposal.storedName);
  if (!bytes) return { missing: "file missing" };
  return { bytes, fileName: proposal.fileName || "proposal", contentType: proposal.contentType || "application/octet-stream" };
}

export async function partnerAgreementFile(db: DbOrTx, partnerId: string): Promise<StoredDownload | { missing: "not found" | "file missing" }> {
  const partner = (await getPartnerDetail(db, partnerId))?.partner;
  if (!partner || !partner.agreementStoredName) return { missing: "not found" };
  const bytes = await readStoredFile(partner.agreementStoredName);
  if (!bytes) return { missing: "file missing" };
  return { bytes, fileName: partner.agreementFileName || "agreement", contentType: partner.agreementContentType || "application/octet-stream" };
}
