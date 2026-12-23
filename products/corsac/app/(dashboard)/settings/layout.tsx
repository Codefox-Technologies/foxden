import type { ReactNode } from "react";
import styles from "@/components/dashboard/dashboard.module.css";

/**
 * Not an auth boundary: a layout is not one in Next.js, so every page below calls its own
 * `requireAdminPageUser` or `requirePageUser`.
 */
export default function SettingsLayout({ children }: { children: ReactNode }) {
  return <main className={styles.main}>{children}</main>;
}
