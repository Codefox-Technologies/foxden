import Link from "next/link";
import { formatBytes, formatRelativeTime } from "@codefox/shared/format";
import { getDb } from "@/lib/db/client";
import { fileVersions, readableFileText, type FileVersionRow } from "@/lib/files/read";
import { fileView } from "@/lib/files/types";
import type { Viewer } from "@/lib/spaces/access";
import { AutoRefresh } from "@/packages/brand/react/AutoRefresh";
import { buttonClass, Chip } from "@/packages/brand/react/controls";
import { DownloadIcon } from "@/components/icons";
import { ExactTitle } from "@/components/LocalTime";
import { EmptyState } from "@/packages/brand/react/feedback";
import { Table, TBody, Td, Th, THead, Tr } from "@/packages/brand/react/Table";
import { madeFrom } from "@/lib/render/provenance";
import { MadeFrom } from "@/components/render/MadeFrom";
import { commentAccess } from "@/lib/comments/access";
import { threadViews } from "@/lib/comments/read";
import { PdfThreads } from "@/components/comments/PdfThreads";
import { FilePreview } from "./FilePreview";
import { UploadFile } from "./UploadFile";
import { StateChip } from "@/components/StateChip";
import { fileScans, flaggedLines, type FileScan } from "@/lib/files/release";
import { formatDate } from "@codefox/shared/format";
import { ReleaseFile } from "./ReleaseFile";

const CHANNEL: Record<string, string> = { editor: "Upload", mcp: "Written by an AI", import: "Copied in", sync: "Folder sync", restore: "A restored version", proposal: "Accepted suggestion", render: "PDF export" };

const NOT_SCANNED: Record<string, string> = {
  "too-large": "Not scanned: over 10 MB",
  "no-text-layer": "Not scanned: no text layer",
  "unsupported-type": "Not scanned: no text to read",
  failed: "Not scanned: could not be read",
};

/** Why a version was not scanned, in the release dialog's words. */
const WHY_NOT: Record<string, string> = {
  "too-large": "it is over the 10 MB Vulpes reads",
  "no-text-layer": "it is a scanned PDF with no text layer",
  "unsupported-type": "it is a kind of file with no text Vulpes reads",
  failed: "its reader ran out of time or memory",
};

/**
 * What the scan of a version found (§5.4, §16.4): not scanned yet, not scannable, holding something shaped
 * like a credential, or clean. The first three keep it from agents and from leaving Vulpes; an admin's
 * release lets the last two go. A picture or a film is not scanned and not held (lib/files/types.ts): that it
 * has no text to search is said as a plain fact.
 */
function ScanChip({ v, scan }: { v: FileVersionRow; scan: FileScan | undefined }) {
  if (v.purgedAt) return <Chip>Removed by a manager</Chip>;
  if (v.scan.status === "pending") return <Chip tone="quiet">Waiting to be scanned</Chip>;
  if (scan?.released) {
    const what = scan.released.held === "credential" ? "It held something shaped like a credential" : "It was not scanned";
    return <StateChip state="quiet" title={`${what}. Released by ${scan.released.by} on ${formatDate(scan.released.at)}: ${scan.released.reason}`}>Released by a manager</StateChip>;
  }
  if (v.scan.status === "not-scanned" && scan && !scan.held) return <Chip tone="quiet" title="Vulpes reads no text from a picture or a video, so search does not find what is in it. It can be shared, put in a room and read by agents like any other file.">No text to search</Chip>;
  if (v.scan.status === "not-scanned") return <StateChip state="attention" title="Not searchable, and kept from agents and from leaving Vulpes until a manager releases it">{NOT_SCANNED[v.scan.reason]}</StateChip>;
  return v.credentialFlagged ? <StateChip state="danger">Holds a credential</StateChip> : <StateChip state="success">Scanned</StateChip>;
}

const fileUrl = (pageId: string, n: number) => `/api/files/${pageId}/${n}`;

/**
 * A file page's body (§5.4): the version on screen previewed (`?v=` picks an older one), its download,
 * a new copy for an editor, and every version with its scan. A trashed page shows none of its files.
 * A PDF on screen carries its threads on its pages (§6.8, components/comments/PdfThreads.tsx).
 */
export async function FileSection({ pageId, title, viewer, canEdit, trashed, shown }: { pageId: string; title: string; viewer: Viewer; canEdit: boolean; trashed: boolean; shown: number | null }) {
  const versions = (await fileVersions(getDb(), viewer, pageId)) ?? [];
  // §16.4: each version's scan and release, and for an admin, what a held one may be released from.
  const scans = await fileScans(getDb(), viewer.organisationId, pageId, versions.map((v) => v.number));
  const releasable = viewer.role === "admin" && !trashed ? versions.filter((v) => !v.purgedAt && scans.get(v.number)?.held && scans.get(v.number)?.state !== "pending") : [];
  const lines = new Map(
    await Promise.all(
      releasable.filter((v) => scans.get(v.number)!.credential).map(async (v) => [v.number, await flaggedLines(getDb(), { organisationId: viewer.organisationId, pageId, version: v.number })] as const),
    ),
  );
  // The PDFs among them (§10's provenance): where each was made from.
  const made = versions.some((v) => v.channel === "render") ? await madeFrom(getDb(), viewer, pageId) : new Map();
  const latest = versions.find((v) => !v.purgedAt);
  const current = (shown && versions.find((v) => v.number === shown && !v.purgedAt)) || latest;
  const name = current?.fileName ?? title;
  // An older version, opened from its row (`?v=`): said as such, with the way back to the latest.
  const older = !!current && !!latest && current.number !== latest.number;
  // A PDF's pages take comments (§6.8): this version's threads, and whether the person may add one.
  const pdf = !trashed && current?.contentType === "application/pdf";
  const comments = pdf ? await commentAccess(getDb(), { organisationId: viewer.organisationId, actor: { id: viewer.id, kind: "person" }, pageId }) : null;
  const threads = comments ? await threadViews(getDb(), pageId, { kinds: ["pdf-page"], version: current!.number }) : [];
  // A file with no viewer (a Word document): its card says so, and under it the words Vulpes read from it, where it has.
  const card = !!current && fileView(current.contentType ?? "", name) === "card";
  const words = card && !trashed ? await readableFileText(getDb(), viewer, pageId, current!.number) : null;
  // A scan takes about a second (lib/files/worker.ts): while one is still waiting, the page reads itself again, so its
  // chip says what the scan found without a reload.
  const scanning = !trashed && versions.some((v) => !v.purgedAt && v.scan.status === "pending");
  return (
    <>
      <AutoRefresh active={scanning} everyMs={2000} />
      <section className="lib-section" aria-label="File">
        {trashed ? (
          <p className="lib-muted">This file is in the trash. Restore the page to see it.</p>
        ) : !current ? (
          <EmptyState bare headingLevel={3} title="No file here yet" hint={canEdit ? "Upload one to make the first version." : "Nobody has uploaded a file here yet."} />
        ) : (
          <>
            <div className="lib-filebar">
              <span className="lib-filebar-name">
                {name !== title && <strong>{name} </strong>}
                <span className="lib-muted">
                  {older ? `You are reading version ${current.number} of ${latest!.number}` : `Version ${current.number}`} · {formatBytes(current.size ?? 0)}
                  {older && <> · <Link className="fx-link" href={`/p/${pageId}`}>See the latest</Link></>}
                </span>
                {made.has(current.number) && <span className="lib-muted"> · <MadeFrom from={made.get(current.number)!} /></span>}
              </span>
              <span className="lib-filebar-actions">
                {/* On a phone the two show their icons alone (folders.css' wide label), so the bar stays one line. */}
                {/* A file with no viewer has its download on its card, the one thing to do with it. */}
                {!card && (
                  <a className={buttonClass({ size: "sm" })} href={`${fileUrl(pageId, current.number)}?download=1`} download={name} aria-label="Download">
                    <DownloadIcon size={14} />
                    <span className="lib-wide-label">Download</span>
                  </a>
                )}
                {canEdit && latest && !older && <UploadFile label="Upload a new copy" pageId={pageId} base={latest.number} variant="secondary" size="sm" icon compact />}
              </span>
            </div>
            {comments ? (
              <PdfThreads key={current.number} src={fileUrl(pageId, current.number)} title={name} pageId={pageId} version={current.number} threads={threads} canComment={comments.canComment} canModerate={comments.canModerate} />
            ) : (
              <FilePreview key={current.number} src={fileUrl(pageId, current.number)} contentType={current.contentType ?? ""} name={name} size={current.size ?? undefined} />
            )}
            {/* A site uploaded as a file is kept as one; it runs as an interactive page, which nothing here said. */}
            {canEdit && (/\.zip$/i.test(name) || fileView(current.contentType ?? "", name) === "html") && (
              <p className="lib-muted">To run this as a page, make a New interactive page in the space and upload it there. Here it is kept as a file.</p>
            )}
            {words && (
              <div className="lib-file-words" role="group" aria-label="What it says">
                <p className="lib-muted">What it says, as plain words. Download it to see it laid out.</p>
                <div className="lib-file-words-text" tabIndex={0}>{words.text}</div>
                {words.more && <p className="lib-muted">The rest is in the file.</p>}
              </div>
            )}
          </>
        )}
        {!trashed && !current && canEdit && <UploadFile label="Upload a file" pageId={pageId} primary />}
      </section>

      {/* The table names itself "Versions" (its caption): the section around it is not a second landmark of that name. */}
      <section className="lib-section">
        <h2 id="file-versions">Versions</h2>
        <Table caption="Versions" className="lib-file-versions" stack>
          <THead>
            <Tr>
              <Th>Version</Th>
              <Th>File</Th>
              <Th>Size</Th>
              <Th>Who</Th>
              <Th>When</Th>
              <Th>Channel</Th>
              <Th>Scan</Th>
            </Tr>
          </THead>
          <TBody>
            {versions.map((v) => (
              <Tr key={v.number} current={v.number === current?.number}>
                <Td>{v.purgedAt || trashed ? v.number : <a href={`?v=${v.number}`}>{v.name ? `${v.number}: ${v.name}` : v.number}</a>}</Td>
                <Td>{v.purgedAt ? "" : v.fileName ?? title}</Td>
                <Td>{v.size === null ? "" : formatBytes(v.size)}</Td>
                <Td>{v.authors.join(", ")}</Td>
                <Td><ExactTitle at={v.createdAt}>{formatRelativeTime(v.createdAt)}</ExactTitle></Td>
                <Td><span>{CHANNEL[v.channel] ?? v.channel}{made.has(v.number) && <><br /><MadeFrom from={made.get(v.number)!} /></>}</span></Td>
                <Td>
                  <span className="lib-row">
                    <ScanChip v={v} scan={scans.get(v.number)} />
                    {releasable.includes(v) && (
                      <ReleaseFile
                        pageId={pageId}
                        version={v.number}
                        held={scans.get(v.number)!.credential ? "credential" : "not-scanned"}
                        why={v.scan.status === "not-scanned" ? WHY_NOT[v.scan.reason] ?? null : null}
                        lines={lines.get(v.number) ?? []}
                      />
                    )}
                  </span>
                </Td>
              </Tr>
            ))}
          </TBody>
        </Table>
      </section>
    </>
  );
}
