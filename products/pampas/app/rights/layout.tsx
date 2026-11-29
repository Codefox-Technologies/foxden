import "@codefoxai/pampas-react/styles.css"; // the edit surface mounts <Form> here
import type { ReactNode } from "react";
import type { Metadata } from "next";
import { genericOgMetadata } from "@/lib/og/metadata";
import { respondentHostStyle } from "@/app/respondent-host";
export const metadata: Metadata = genericOgMetadata("Your answers");
// The respondent's own ground, as /f, /e and /r stand on, not the app's dot-grid door: the token
// page never knows the form's theme before it has loaded, so it starts (and stays) neutral.
export default function RightsLayout({ children }: { children: ReactNode }) {
  return <div className="pf-host" style={respondentHostStyle()}>{children}</div>;
}
