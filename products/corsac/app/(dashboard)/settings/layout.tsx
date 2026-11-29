import type { ReactNode } from "react";
import styles from "@/components/dashboard/dashboard.module.css";

/**
 * Shared chrome for the settings pages: the page column only. Each page draws
 * its own head band (the library's HeadBand and PageHeader), because the head's
 * sentence is counted off what that page loads.
 *
 * Not an auth boundary — a layout is not one in Next.js, so every page below
 * calls its own `requireAdminPageUser`/`requirePageUser`.
 */
export default function SettingsLayout({ children }: { children: ReactNode }) {
  return <main className={styles.main}>{children}</main>;
}
