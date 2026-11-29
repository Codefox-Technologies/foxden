import "@codefoxai/pampas-react/styles.css";
import type { ReactNode } from "react";
import type { Metadata } from "next";
import { respondentHostStyle } from "@/app/respondent-host";
import { genericOgMetadata } from "@/lib/og/metadata";
export const metadata: Metadata = genericOgMetadata("Continue your response");
export default function ResumeLayout({ children }: { children: ReactNode }) { return <div className="pf-host" style={respondentHostStyle()}>{children}</div>; }
