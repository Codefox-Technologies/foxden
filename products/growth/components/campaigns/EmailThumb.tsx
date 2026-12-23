import { MailThumb } from "@/components/moments/MailThumb";
import type { EmailDocument } from "@/lib/design/document";
import { accentFill } from "@/lib/design/palette";

/**
 * Decorative: the row beside it says what it is. The accent is the company's, never Growth's chrome.
 * `plain` (a list's row): no words drawn small.
 */
export function EmailThumb({ document, subject, companyAccent, plain = false }: { document: EmailDocument | null; subject?: string | null; companyAccent: string | null; plain?: boolean }) {
  const heading = document ? headingOf(document) : null;
  const image = document ? imageOf(document) : null;
  if (plain && image) {
    return (
      <span className="growth-mail-thumb growth-mail-photo" aria-hidden="true">
        {/* eslint-disable-next-line @next/next/no-img-element -- the image library's own address, any size */}
        <img src={image} alt="" loading="lazy" decoding="async" />
      </span>
    );
  }
  if (plain) return <MailThumb subject="" brand={{ accent: accentFill(document?.settings.accent ?? "brand", companyAccent) }} />;
  return <MailThumb subject={heading || subject || ""} image={image} brand={{ accent: accentFill(document?.settings.accent ?? "brand", companyAccent) }} />;
}

function headingOf(doc: EmailDocument): string | null {
  for (const b of doc.blocks) {
    if (b.type === "heading") return (b.content as Array<{ text?: string }>).map((n) => n.text ?? "").join("").trim() || null;
  }
  return null;
}

function imageOf(doc: EmailDocument): string | null {
  for (const b of doc.blocks) if (b.type === "image" && b.src) return b.src;
  return null;
}
