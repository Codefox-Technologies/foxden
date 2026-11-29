import type { ReactNode } from "react";
import { BrandScreen } from "@/components/brand/BrandScreen";
import { OrgFoot, OrgMark } from "@/components/brand/OrgBrand";
import { brandStyle, type OrgBranding } from "@/lib/branding/types";
import styles from "./ceremony.module.css";
import TestModeBanner from "./TestModeBanner";

/**
 * Every screen a signer lands on instead of the document — finished, closed,
 * waiting their turn, handed on — as the library's standing card
 * (`BrandScreen` over `.fx-screen*`): the organisation's mark when it set one,
 * the test-mode notice, a title and one sentence, then the foot.
 */
export default function SignerScreen({
  title,
  branding,
  testMode = false,
  lead,
  foot,
  children,
}: {
  title: string;
  branding?: OrgBranding | null;
  testMode?: boolean;
  /** Above the title: the finish screen's fox. */
  lead?: ReactNode;
  /** In place of the organisation's foot (an embedded ceremony's attribution). */
  foot?: ReactNode;
  children: ReactNode;
}) {
  const mark =
    branding && (branding.logoUrl || branding.name) ? <OrgMark branding={branding} /> : null;
  return (
    <BrandScreen brand={mark} style={brandStyle(branding)}>
      {lead}
      {testMode && (
        <div className={styles.screenNotice}>
          <TestModeBanner />
        </div>
      )}
      <h1 className="fx-screen-title">{title}</h1>
      <p className="fx-screen-body">{children}</p>
      {foot ?? <OrgFoot branding={branding} />}
    </BrandScreen>
  );
}
