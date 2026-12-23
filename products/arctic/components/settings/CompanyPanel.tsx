"use client";
import { BrandingPanel } from "./BrandingPanel";
import { OrganizationPanel } from "./OrganizationPanel";

export function CompanyPanel() {
  return (
    <>
      <OrganizationPanel />
      <BrandingPanel />
    </>
  );
}
