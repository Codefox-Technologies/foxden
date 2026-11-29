import type { Metadata } from "next";

/**
 * Carries the tab title for every settings section.
 *
 * `app/settings/layout.tsx` is where this would naturally live, but that shell
 * reads the pathname and the session, so it is a client component — and a
 * client module cannot export `metadata`. This server layout sits between the
 * two and does nothing else.
 */
export const metadata: Metadata = { title: "Settings" };

export default function SettingsSectionMetadata({ children }: { children: React.ReactNode }) {
  return children;
}
