import { formatBytes } from "@codefox/shared/format";
import { artifactOrigins } from "@/lib/config/env";
import { frameGuardPolicy } from "@/lib/artifacts/csp";
import type { DeliveredPage, DeliveredVersion } from "@/lib/outsiders/deliver";
import { deliveredDoc } from "@/lib/outsiders/render";
import { fillDoc, NO_READER, type ReaderFields } from "@/lib/rooms/reader";
import { ArtifactFrame } from "@/components/artifacts/ArtifactFrame";
import type { FrameAnswer } from "@/components/artifacts/actions";
import { FilePreview } from "@/components/files/FilePreview";
import { LocalTime } from "@/components/LocalTime";
import { DownloadIcon } from "@/components/icons";
import { DeliveredBody } from "./DeliveredBody";

export interface SharedItemProps {
  page: DeliveredPage;
  version: DeliveredVersion;
  /** "Ada Lovelace at Codefox shared this with you". */
  from: string;
  /** Where this share serves its own bytes: a doc's images, the file, PDF.js' data. */
  paths: { image: (hash: string) => string; file: string; pdfData?: string };
  /** An artifact's frame, minted for this share (lib/shares/frames.ts). */
  frame: { mint: () => Promise<FrameAnswer>; report: (token: string) => Promise<void> };
  /** The artifact's reader fields: who is reading, as far as Library knows. */
  reader: Record<string, string>;
}

/**
 * One shared version, as its reader sees it (design §8.4): the delivery boundary's version and nothing
 * else. A doc drawn read only with its links as text, an artifact in its sandboxed frame, a file's
 * preview and its download. Used by the share link's page and by a colleague's `/shared/<id>`.
 */
export function SharedItem({ page, version, from, paths, frame, reader }: SharedItemProps) {
  return (
    <article className="lib-shared" aria-labelledby="shared-title">
      <header className="lib-shared-head">
        <p className="lib-shared-from">{from}</p>
        <h1 id="shared-title" className="lib-shared-title">{page.title}</h1>
        <p className="lib-share-meta">
          Saved <LocalTime at={version.createdAt} dateOnly />. Read only.
        </p>
      </header>
      <SharedBody page={page} version={version} paths={paths} frame={frame} reader={reader} fields={NO_READER} />
    </article>
  );
}

/*
 * Its version is said by its date only, in the reader's own time zone (the page's head says the same day): a
 * version's number and name are the organisation's own ("Sent to Northwind, v2" would tell the next client who had it
 * before), so they are never printed outside, as in a room (readiness L05).
 */

/** Which version this is and that it is read only, for a colleague: "Version 2, Sent to Apex, saved 3 Nov 2026. Read only.", its day in their zone. */
export const sharedVersionLine = (version: DeliveredVersion) => (
  <>
    Version {version.number}
    {version.name ? `, ${version.name}` : ""}, saved <LocalTime at={version.createdAt} dateOnly />. Read only.
  </>
);

/**
 * What was shared, without its head: the colleague's `/shared/<id>` draws that as the shell's head band, and the
 * share link's page as the card above.
 */
export function SharedBody({ page, version, paths, frame, reader, fields }: Omit<SharedItemProps, "from"> & { fields?: ReaderFields }) {
  const doc = () => deliveredDoc(version.markdown ?? "", (hash) => (version.hashes.has(hash) ? paths.image(hash) : null));
  return (
    <>
      {page.kind === "doc" ? (
        // A doc read outside fills its reader fields as a room does; by a share link nobody is named, so they are taken out (L20).
        <DeliveredBody doc={fields ? fillDoc(doc(), fields) : doc()} />
      ) : page.kind === "artifact" ? (
        <ArtifactFrame title={page.title} guard={frameGuardPolicy(artifactOrigins())} mint={frame.mint} report={frame.report} reader={reader} drawKey={version.number} />
      ) : version.blob ? (
        <section className="lib-shared-file" aria-label="File">
          <div className="lib-shared-file-bar">
            <span className="lib-shared-file-name">{version.fileName ?? page.title}</span>
            <span className="lib-share-meta">{formatBytes(version.blob.size)}</span>
            <a className="fx-btn fx-btn-sm" href={`${paths.file}?download=1`} download>
              <DownloadIcon />
              <span>Download</span>
            </a>
          </div>
          <FilePreview src={paths.file} contentType={version.blob.contentType} name={version.fileName ?? page.title} size={version.blob.size} pdfData={paths.pdfData} />
        </section>
      ) : null}
    </>
  );
}
