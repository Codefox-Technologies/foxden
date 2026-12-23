import type { CSSProperties } from "react";
import type { MailBrand } from "./MonthCard";

/** Decorative: the row's own words name the email, so the picture is hidden from assistive technology. */
export function MailThumb({ subject, brand, image, size = "md", className }: { subject: string; brand?: MailBrand; image?: string | null; size?: "sm" | "md" | "lg"; className?: string }) {
  const style = { ...(brand?.accent ? { "--growth-mail-accent": brand.accent } : {}), ...(brand?.paper ? { "--growth-mail-paper": brand.paper } : {}) } as CSSProperties;
  return (
    <span className={["growth-mail-thumb", className].filter(Boolean).join(" ")} data-size={size} style={style} aria-hidden="true">
      <span className="growth-mail-thumb-letter">
        {/* eslint-disable-next-line @next/next/no-img-element -- the image library's own address, any size */}
        {image ? <img src={image} alt="" loading="lazy" decoding="async" /> : <i />}
        <b>{subject}</b>
        <span className="growth-mail-thumb-line" />
        <span className="growth-mail-thumb-line" data-short />
        <em />
      </span>
    </span>
  );
}
