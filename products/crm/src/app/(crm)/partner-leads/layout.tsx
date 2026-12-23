import type { ReactNode } from "react";
import { notFound } from "next/navigation";
import { features } from "@/config/env";
import { PageSwitch } from "../page-switch";

/**
 * The refusal when the `partners` module is off: a layout wraps every nested route, so typing the URL does
 * not get past it. An admin switching the page off hides it without the 404.
 */
export default function PartnerLeadsLayout({ children }: { children: ReactNode }) {
  if (!features.module("partners")) notFound();
  return <PageSwitch page="partners">{children}</PageSwitch>;
}
