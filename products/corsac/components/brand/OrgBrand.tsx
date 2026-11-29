import type { OrgBranding } from "@/lib/branding/types";
import styles from "./org-brand.module.css";
import { withBasePath } from "@codefox/shared/http/base-path.ts";

/**
 * The organisation's own identity on counterparty pages (see lib/branding).
 * Both pieces render nothing without branding, so a default install draws
 * exactly what it always did. They take plain props and hold no state, so the
 * server pages and the client ceremony use the same ones.
 */

/** Logo and/or display name; null when the org set neither (the lockup stays). */
export function OrgMark({ branding, className }: { branding?: OrgBranding | null; className?: string }) {
  if (!branding || (!branding.logoUrl && !branding.name)) return null;
  return (
    <span className={`${styles.mark} ${className ?? ""}`}>
      {branding.logoUrl && (
        // The org's own file, same origin; alt is the name so a blocked image still says who.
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

/**
 * Footer line, support address and the product credit. "Powered by Corsac
 * Sign" is part of the same block on purpose: a branded page never loses it.
 */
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
