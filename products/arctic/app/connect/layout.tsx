import type { Metadata } from "next";
import { RailShell } from "@/components/RailShell";

/** The page itself is a client component (live noVNC stream), so the tab title
 *  lives here (see app/settings/[section]/layout.tsx for the same shape). The
 *  rail stays, as it does on Settings: Connect is one of its rows. */
export const metadata: Metadata = { title: "Connect the notetaker" };

export default function ConnectMetadata({ children }: { children: React.ReactNode }) {
  return <RailShell>{children}</RailShell>;
}
