import { formatBytes, formatDate } from "@codefox/shared/format";
import { firstHeadingOf, saysTitleAgain } from "@/lib/editor/repeats-title";
import { artifactOrigins } from "@/lib/config/env";
import { frameGuardPolicy } from "@/lib/artifacts/csp";
import { INLINE_TYPES } from "@/lib/files/types";
import { roomPath } from "@/lib/outsiders/session";
import { deliveredDoc } from "@/lib/outsiders/render";
import type { ItemView, Reference, RoomItemRow } from "@/lib/rooms/deliver";
import { REFERENCE_UNAVAILABLE } from "@/lib/rooms/references/deliver";
import { fillDoc, type ReaderFields } from "@/lib/rooms/reader";
import type { FrameAnswer } from "@/components/artifacts/actions";
import { DeliveredBody } from "@/components/shares/DeliveredBody";
import { EmptyState } from "@/packages/brand/react/feedback";
import { DownloadIcon, LockIcon } from "@/components/icons";
import { RoomArtifact } from "./RoomArtifact";
import { RoomPdf } from "./RoomPdf";
import styles from "./visitor.module.css";
import { restatesOpening } from "@/lib/rooms/gate/visitor-words";

export type OpenView = Extract<ItemView, { state: "open" }>;

/** Where a visitor downloads an item's file: its download address when it has one. */
export const downloadHref = (token: string, view: { item: RoomItemRow }) =>
  view.item.downloadAlias ? `${roomPath(token)}/${view.item.downloadAlias}` : `${roomPath(token)}/file/${view.item.id}?download=1`;

/**
 * One item as a visitor reads it (design §11.1): the version the room published, and nothing else. A doc
 * drawn read only from that version (its links as text, its own images only, the reader's fields filled
 * in), an artifact in its sandboxed frame on the rooms' origin, a PDF page by page, an image, a video
 * streamed. A download only where the item allows one.
 */
export function RoomItemBody({ token, view, fields, frame, fill = false }: { token: string; view: OpenView; fields: ReaderFields; frame: { mint: () => Promise<FrameAnswer>; report: (t: string) => Promise<void> }; /** In a custom room: a PDF fills the width it is given. */ fill?: boolean }) {
  const base = roomPath(token);
  const { page, version, item } = view;
  if (page.kind === "doc") {
    const doc = deliveredDoc(version.markdown ?? "", (hash) => (version.hashes.has(hash) ? `${base}/i/${item.id}/${hash}` : null));
    const repeated = saysTitleAgain(firstHeadingOf(doc), [item.title, page.title]);
    return (
      // A doc that opens with its own title as a heading does not say it twice under the item's.
      <div className={styles.body} data-title-repeated={repeated || undefined}>
        <DeliveredBody doc={fillDoc(doc, fields)} titleRepeated={repeated} />
      </div>
    );
  }
  if (page.kind === "artifact") {
    return <RoomArtifact item={item.id} title={item.title} guard={frameGuardPolicy(artifactOrigins())} mint={frame.mint} report={frame.report} reader={{ ...fields }} />;
  }
  const blob = version.blob;
  if (!blob) return null;
  const src = `${base}/file/${item.id}`;
  if (blob.contentType === "application/pdf") return <RoomPdf src={src} title={item.title} data={`${base}/pdfjs`} item={item.id} fill={fill} />;
  if (INLINE_TYPES.has(blob.contentType) && blob.contentType.startsWith("image/")) return <img className={styles.media} src={src} alt={item.title} />;
  if (INLINE_TYPES.has(blob.contentType) && blob.contentType.startsWith("video/")) return <video className={styles.media} src={src} controls preload="metadata" playsInline aria-label={item.title} />;
  return <p className={styles.lede}>This file has no preview here.{item.downloads ? " Download it to open it." : ""}</p>;
}

/** The item's facts and its download, above its body: the date it was published, never a version number (the rooms redesign §2), and the download a secondary action. */
export function RoomItemHead({ token, view, updated }: { token: string; view: OpenView; updated: boolean }) {
  const { version, item, page, cut } = view;
  const canDownload = item.downloads && page.kind === "file" && !!version.blob;
  return (
    <header className={styles.articleHead}>
      <h1 className={styles.title}>{item.title}</h1>
      {item.summary && <p className={styles.lede}>{item.summary}</p>}
      <div className={styles.tags}>
        <span className={styles.tag}>{cut === "locked" ? "A shorter version, until this opens" : formatDate(version.createdAt)}</span>
        {updated && <span className={styles.tagUpdated}>Updated since you last looked</span>}
        {version.blob && page.kind === "file" && <span className={styles.tag}>{formatBytes(version.blob.size)}</span>}
      </div>
      {canDownload && (
        <div className={styles.actions}>
          <a className={styles.secondary} href={downloadHref(token, view)} download>
            <DownloadIcon />
            <span>Download</span>
          </a>
        </div>
      )}
    </header>
  );
}

/**
 * A gated item while its gate is shut, with no shorter version to show: its title and summary alone. With no
 * step to take, it says it opens later; with one, the prompt under it says when (ShutPrompt), so `later` is off.
 */
export function LockedItem({ title, summary, contact, later = true }: { title: string; summary: string | null; contact: string | null; later?: boolean }) {
  return (
    <section className={styles.locked} aria-labelledby="locked-title">
      <h1 id="locked-title" className={styles.lockedHead}>
        <LockIcon />
        <span>{title}</span>
      </h1>
      {/* Its status says when it opens, so a summary saying only that is left out (said once, not twice). */}
      {summary && !restatesOpening(summary) && <p className={styles.lede}>{summary}</p>}
      {later && <p className={styles.body}>This part of the room is not open yet. It opens here, at this same link, once it is.{contact ? ` Questions about it: ${contact}.` : ""}</p>}
    </section>
  );
}

/**
 * A document another product keeps (design §11.1), once its source allowed it this time: its
 * title, its download where the item allows one, and its PDF drawn page by page from the rooms origin, where the
 * bytes arrive checked against the pinned hash. Anything but a PDF has no preview here. If the source says no
 * between this page and the file, the viewer shows the same neutral line as a refusal does.
 */
export function ReferenceItem({ token, item, reference, kind }: { token: string; item: RoomItemRow; reference: Reference; kind: "pdf" | "other" | null }) {
  const base = roomPath(token);
  return (
    <>
      <header className={styles.articleHead}>
        <h1 className={styles.title}>{item.title}</h1>
        {item.summary && <p className={styles.lede}>{item.summary}</p>}
        {reference.app === "corsac" && (
          <div className={styles.tags}>
            <span className={styles.tag}>Signed</span>
          </div>
        )}
        {item.downloads && (
          <div className={styles.actions}>
            <a className={styles.secondary} href={downloadHref(token, { item })} download>
              <DownloadIcon />
              <span>Download</span>
            </a>
          </div>
        )}
      </header>
      {kind === "other" ? (
        <p className={styles.lede}>This file has no preview here.{item.downloads ? " Download it to open it." : ""}</p>
      ) : (
        <div className={styles.breakout}>
          <RoomPdf src={`${base}/file/${item.id}`} title={item.title} data={`${base}/pdfjs`} item={item.id} unavailable={`${REFERENCE_UNAVAILABLE}.`} />
        </div>
      )}
    </>
  );
}

/** A reference its source did not give this visitor this time: one neutral line, whatever the reason. The owner sees why. */
export function ReferenceUnavailable({ title, contact, preview = null }: { title: string; contact: string | null; preview?: string | null }) {
  return (
    <>
      <header className={styles.articleHead}>
        <h1 className={styles.title}>{title}</h1>
      </header>
      {preview ? <p className={styles.lede}>{preview}</p> : <EmptyState moment="waiting" title={REFERENCE_UNAVAILABLE} hint={contact ? `Write to ${contact} if you need it.` : "Try again later."} />}
    </>
  );
}
