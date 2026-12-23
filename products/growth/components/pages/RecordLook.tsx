import NextLink from "next/link";
import { hrefWith } from "@codefox/shared/list/params.ts";
import { Icon } from "@/packages/brand/react/icons";
import { Link } from "@/packages/brand/react/Link";
import { BrowserWindow, PreviewFrame } from "@/packages/brand/react/PreviewFrame";
import { SegmentedLinks } from "@/packages/brand/react/SegmentedLinks";
import "./pages.css";

/** What is live (or the draft of one never live), the draft, or one version by its number. */
export type Look = "now" | "draft" | number;

/** Null for a word that names nothing. */
export function lookOf(asked: string | undefined): Look | null {
  if (!asked) return "now";
  if (asked === "draft") return "draft";
  const n = Number(asked);
  return Number.isInteger(n) && n > 0 ? n : null;
}

/** A look: nothing posts from it. */
export function RecordLook({ base, look, live, draftDiffers, device, html, address, name, reader, note, poster, posterWords }: {
  base: string;
  look: Look;
  /** The live version's number, or null while nothing is live. */
  live: number | null;
  /** Whether the draft has changes that are not live. */
  draftDiffers: boolean;
  device: "desktop" | "phone";
  html: string;
  address: string;
  name: string;
  reader: "visitor" | "reader";
  note?: string;
  poster?: string | null;
  posterWords?: string | null;
}) {
  const version = typeof look === "number" ? look : null;
  const draft = look === "draft" || (look === "now" && live === null);
  const title = version ? `Version ${version}` : draft ? "The draft" : `What ${reader}s see`;
  const aside = version ? (version === live ? "Live now" : "As it was kept.") : draft ? `As a ${reader} would see it once it is live.` : `Version ${live}`;
  const href = (next: { look?: Look; device?: string }) => {
    const l = next.look ?? look;
    const d = next.device ?? device;
    return `${hrefWith(base, { look: l === "now" ? undefined : String(l), device: d === "phone" ? "phone" : undefined })}#look`;
  };
  const shownAs = `${title === `What ${reader}s see` ? name : `${title} of ${name}`}, as a ${reader} sees it`;
  return (
    <section id="look" className="growth-page-record-look" aria-labelledby="growth-record-look">
      <div className="growth-page-record-look-head">
        <h2 id="growth-record-look" className="growth-page-record-title">
          {title}
        </h2>
        <span className="growth-muted">{aside}</span>
      </div>
      <div className="growth-actions">
        <SegmentedLinks label="Seen on" size="sm" value={device} href={(d) => href({ device: d })} options={[{ value: "desktop", label: "Desktop" }, { value: "phone", label: "Phone" }]} />
        {live !== null && draftDiffers && version === null ? (
          <SegmentedLinks label="Which one" size="sm" value={draft ? "draft" : "now"} href={(l) => href({ look: l as Look })} options={[{ value: "now", label: "Live" }, { value: "draft", label: "Draft" }]} />
        ) : null}
        {version ? (
          <Link asChild>
            <NextLink href={href({ look: "now" })}>{live === null ? "Back to the draft" : "Back to the live one"}</NextLink>
          </Link>
        ) : null}
      </div>
      {note ? <p className="growth-muted">{note}</p> : null}
      {device === "phone" ? (
        <div className="growth-editor-preview">
          <PreviewFrame html={html} title={`${shownAs} on a phone`} device="phone" />
        </div>
      ) : (
        <BrowserWindow
          className="growth-page-record-window"
          address={
            <>
              <Icon name="globe" />
              {address.replace(/^https?:\/\//, "")}
            </>
          }
        >
          <div className="growth-page-record-frame">
            {posterWords && !poster ? <span className="growth-page-card-words-poster" aria-hidden="true">{posterWords}</span> : null}
            <PreviewFrame html={html} title={shownAs} scale={0.5} height={560} className={poster ? "growth-preview-poster" : "growth-preview-clear"} style={poster ? { backgroundImage: `url(${JSON.stringify(poster)})` } : undefined} />
          </div>
        </BrowserWindow>
      )}
    </section>
  );
}
