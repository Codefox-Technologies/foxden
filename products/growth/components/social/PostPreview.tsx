import { Card } from "@/packages/brand/react/controls";
import { LinkPreview } from "@/packages/brand/react/LinkPreview";
import { Face } from "@/packages/brand/react/Marks";
import { NetworkMark } from "@/components/moments/NetworkMarks";
import { NETWORKS } from "@/lib/social/networks";
import { X_REPLY_WORDS } from "@/lib/social/networks/x";
import type { Rendition } from "@/lib/social/networks/types";
import { WAY_LABELS } from "@/lib/social/video-limits";
import { VideoPreview } from "./composer/VideoBlock";

export const cardSrc = (key: string | null | undefined): string | null => (key ? `/api/social/cards/${key.replace(/^cards\//, "")}` : null);

/**
 * The name most of its accounts give (a handle only where none gives a name), so the company looks the
 * same on every network.
 */
export function companyFaceName(accounts: ReadonlyArray<{ displayName: string; handle: string; whose?: "company" | "mine" | "someone" }>): string | null {
  const names = accounts.filter((a) => !a.whose || a.whose === "company").map((a) => a.displayName || a.handle);
  if (!names.length) return null;
  const said = names.filter((n) => !n.startsWith("@"));
  const pool = said.length ? said : names;
  const count = (n: string) => pool.filter((x) => x === n).length;
  return [...pool].sort((a, b) => count(b) - count(a) || b.length - a.length || (a < b ? -1 : 1))[0]!;
}

/**
 * The text exactly as it goes. Never a copy of the network's own look: no network's colours, buttons or
 * counts.
 */
export function PostPreview({ rendition, account, pictureSrc, logo, companyFace = null, signature = null, comment = null, commentCount = null, proposed = false, cardImage = cardSrc, videoSrc }: {
  rendition: Rendition;
  account: { network: Rendition["network"]; handle: string; displayName: string; practice?: boolean; whose?: "company" | "mine" | "someone"; networkLabel?: string };
  pictureSrc: (imageId: string) => string | null;
  /** The company's logo for its account, or the person's photo for their own. */
  logo?: string | null;
  /** Without a logo, the same name on every network (`companyFaceName`). */
  companyFace?: string | null;
  /** The signature the text ends with, marked as such. */
  signature?: string | null;
  /** Drawn under the post, with its count the way the network counts. */
  comment?: { text: string } | null;
  commentCount?: { used: number; max: number } | null;
  /** Words the studio proposed, not yet the person's. */
  proposed?: boolean;
  /**
   * Where the card's picture and the video are read on a page with no sign-in (a review link); signed-in
   * by default.
   */
  cardImage?: (key: string | null | undefined) => string | null;
  videoSrc?: (videoId: string) => string;
}) {
  const signed = !!signature && rendition.text.endsWith(signature);
  const body = signed ? rendition.text.slice(0, rendition.text.length - signature!.length).replace(/\s+$/, "") : rendition.text;
  const host = rendition.card ? safeHost(rendition.card.url) : "";
  const name = account.displayName || account.handle;
  // A handle as the name ("@larkmoorsupply") gives its initials without the @.
  const blank = !rendition.text && !rendition.title && !rendition.images.length && !rendition.video && !rendition.card;
  const company = !account.whose || account.whose === "company";
  const faceName = (company && companyFace ? companyFace : name).replace(/^@/, "");
  return (
    <Card className="growth-post-preview" data-network={account.network} data-proposed={proposed || undefined}>
      {proposed ? <span className="growth-post-preview-proposed">From the studio</span> : null}
      {rendition.parts ? <span className="growth-post-preview-handle">A thread of {rendition.parts.length + 1} parts</span> : null}
      <div className="growth-post-preview-head">
        <Face name={faceName} kind={company ? "company" : "person"} logo={logo ?? null} />
        <span className="growth-post-preview-who">
          <span className="growth-post-preview-name">{name}</span>
          <span className="growth-post-preview-handle">
            {account.handle}
            {account.practice ? ", practice account" : ""}
          </span>
        </span>
        <NetworkMark channel={account.network} size="md" named={account.networkLabel} />
      </div>
      {rendition.title ? <strong className="growth-post-preview-name">{rendition.title}</strong> : null}
      {rendition.video?.way === "story" ? (
        <p className="growth-muted">A story goes without its words.</p>
      ) : rendition.text ? (
        <p className="growth-post-preview-text">
          {body}
          {signed ? (
            <>
              {"\n\n"}
              <span className="growth-post-preview-signature" title="Signature">
                {signature}
              </span>
            </>
          ) : null}
        </p>
      ) : (
        <p className="growth-muted">{blank ? `What you write shows here, as ${NETWORKS[account.network].label} shows it.` : "No words yet."}</p>
      )}
      {signed ? <span className="growth-post-preview-signature-label">Signature</span> : null}
      {rendition.images.length ? (
        <ul className="growth-post-preview-pictures" data-count={Math.min(rendition.images.length, 4)} aria-label="Pictures">
          {rendition.images.map((img) => {
            const src = pictureSrc(img.imageId);
            return <li key={img.imageId}>{src ? <img src={src} alt={img.alt} loading="lazy" /> : null}</li>;
          })}
        </ul>
      ) : null}
      {rendition.video ? (
        <VideoPreview
          video={rendition.video}
          src={videoSrc?.(rendition.video.videoId)}
          cover={rendition.video.coverImageId ? pictureSrc(rendition.video.coverImageId) : null}
          wayLabel={account.network === "instagram" || account.network === "facebook" ? WAY_LABELS[rendition.video.way] : rendition.video.short ? "Short" : null}
        />
      ) : null}
      {rendition.card ? <LinkPreview title={rendition.card.title || rendition.card.url} description={rendition.card.description || undefined} image={cardImage(rendition.card.image)} host={host} /> : null}
      {/* Each a reply under the one before, as the network gets them. */}
      {rendition.parts?.map((part, i, all) => (
        <div key={i} className="growth-post-preview-comment" aria-label={`Part ${i + 2} of ${all.length + 1}`}>
          <Face name={faceName} kind={company ? "company" : "person"} logo={logo ?? null} size="row" />
          <span className="growth-post-preview-comment-body">
            <span className="growth-post-preview-handle">Part {i + 2} of {all.length + 1}</span>
            {part.text ? <span className="growth-post-preview-text">{part.text}</span> : null}
            {part.images.length ? (
              <ul className="growth-post-preview-pictures" data-count={Math.min(part.images.length, 4)} aria-label="Pictures">
                {part.images.map((img) => {
                  const src = pictureSrc(img.imageId);
                  return <li key={img.imageId}>{src ? <img src={src} alt={img.alt} loading="lazy" /> : null}</li>;
                })}
              </ul>
            ) : null}
          </span>
        </div>
      ))}
      {rendition.replies ? <p className="growth-muted">Who can reply: {X_REPLY_WORDS[rendition.replies]}</p> : null}
      {comment ? (
        <div className="growth-post-preview-comment">
          <Face name={faceName} kind={company ? "company" : "person"} logo={logo ?? null} size="row" />
          <span className="growth-post-preview-comment-body">
            <span className="growth-post-preview-handle">Your first comment{commentCount ? `, ${commentCount.used.toLocaleString("en-GB")} / ${commentCount.max.toLocaleString("en-GB")}` : ""}</span>
            <span className="growth-post-preview-text" data-over={commentCount && commentCount.used > commentCount.max ? "" : undefined}>
              {comment.text}
            </span>
          </span>
        </div>
      ) : null}
    </Card>
  );
}

function safeHost(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}
