import type { GuideFileType } from "@/lib/db/schema";
import { FILE_TYPE_WORDS } from "@/lib/guides/words";
import "./guides.css";

/** Decorative: the row names the guide. */
export function GuideThumb({ cover, type, size = "md" }: { cover: string | null; type: GuideFileType | null; size?: "md" | "lg" }) {
  return (
    <span className="growth-guide-thumb" data-size={size} aria-hidden="true">
      {cover ? (
        // eslint-disable-next-line @next/next/no-img-element -- the image library's own address, any size
        <img src={cover} alt="" loading="lazy" decoding="async" />
      ) : (
        <span className="growth-guide-thumb-page">
          <i />
          <span className="growth-guide-thumb-line" />
          <span className="growth-guide-thumb-line" data-short />
          {type ? <b>{FILE_TYPE_WORDS[type]}</b> : null}
        </span>
      )}
    </span>
  );
}
