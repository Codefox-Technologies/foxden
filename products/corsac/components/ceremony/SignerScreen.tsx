import type { ReactNode } from "react";
import { BrandScreen } from "@/components/brand/BrandScreen";
import { OrgFoot, OrgMark } from "@/components/brand/OrgBrand";
import { brandStyle, type OrgBranding } from "@/lib/branding/types";
import styles from "./ceremony.module.css";
import TestModeBanner from "./TestModeBanner";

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
  lead?: ReactNode;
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
