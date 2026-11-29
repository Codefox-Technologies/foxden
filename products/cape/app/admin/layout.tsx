import type { ReactNode } from "react";
import styles from "./Admin.module.css";
/** The frame's `main`; each section draws its head band and body (`AdminPage`). The confirm is the root layout's. */
export default function AdminLayout({ children }: { children: ReactNode }) {
  return <main className={`cape-page ${styles.page}`}>{children}</main>;
}
