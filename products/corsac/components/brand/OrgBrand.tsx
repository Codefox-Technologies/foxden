import type { OrgBranding } from "@/lib/branding/types";
import styles from "./org-brand.module.css";
import { withBasePath } from "@codefox/shared/http/base-path.ts";

/** Plain props and no state: server pages and the client ceremony both use these. */

/** Null when the org set neither, so the lockup stays. */
export function OrgMark({ branding, className }: { branding?: OrgBranding | null; className?: string }) {
  if (!branding || (!branding.logoUrl && !branding.name)) return null;
  return (
    <span className={`${styles.mark} ${className ?? ""}`}>
      {branding.logoUrl && (
        // The alt is the name, so a blocked image still says who.
        <img
          src={withBasePath(branding.logoUrl)}
          alt={branding.name ?? ""}
          className={styles.logo}
          draggable={false}
        />
      )}
      {branding.name && <span className={styles.name}>{branding.name}</span>}
    </span>
  );
}

/** "Powered by Corsac Sign" is part of this block on purpose: a branded page never loses it. */
export function OrgFoot({ branding }: { branding?: OrgBranding | null }) {
  if (!branding) return null;
  return (
    <footer className={styles.foot}>
      {branding.footer && <p className={styles.footLine}>{branding.footer}</p>}
      {branding.supportEmail && (
        <p className={styles.footLine}>
          Questions? <a href={`mailto:${branding.supportEmail}`}>{branding.supportEmail}</a>
        </p>
      )}
      <p className={styles.powered}>Powered by Corsac Sign</p>
    </footer>
  );
}
