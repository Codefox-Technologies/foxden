import path from "node:path";
import { newId } from "@/common/ids";
import type { Db, DbOrTx } from "@/db/client";
import { readStoredFile, saveStoredFile, storedNameFor } from "@/modules/client-record/store";
import { getPartnerDetail } from "@/modules/partners/repository";
import { updatePartner } from "@/modules/partners/service";
import { getProposal } from "@/modules/proposals/repository";
import { createProposal } from "@/modules/proposals/service";

// Reject anything larger: an uncapped upload can fill the disk or OOM the box.
const MAX_UPLOAD_BYTES = 20 * 1024 * 1024; // 20 MB

interface Upload {
  name: string;
  bytes: Buffer;
  type?: string | null;
}

interface UploadRefusal {
  ok: false;
  status: number;
  error: string;
}

/**
 * For display and the extension only, never for a filesystem path: the on-disk name is the generated
 * `stored_name`.
 */
function sanitizeFilename(name: string): string {
  const base = path.basename(name).replace(/[^\w.\- ]/g, "_").trim();
  return base.slice(0, 200) || "file";
}

async function store(prefix: "prop" | "pagr", file: Upload) {
  const original = sanitizeFilename(file.name || "file");
  // The generated on-disk name, never the user's filename. Only the sanitized extension is carried over.
  const storedName = storedNameFor(newId(prefix), original);
  await saveStoredFile(storedName, file.bytes);
  return { fileName: original, storedName, contentType: file.type || "application/octet-stream", sizeBytes: file.bytes.length };
}

function tooLarge(file: Upload | undefined): UploadRefusal | null {
  return file && file.bytes.length > MAX_UPLOAD_BYTES ? { ok: false, status: 413, error: "File exceeds the 20 MB limit" } : null;
}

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
    // updatePartner throws "Partner not found" for a bad id. The file just written is then orphaned, but a
    // stored file with no row is never served.
    return { ok: false, status: 400, error: (err as Error).message };
  }
  return { ok: true };
}

interface StoredDownload {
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
