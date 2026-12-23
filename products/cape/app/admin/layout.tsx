import type { ReactNode } from "react";
import styles from "./Admin.module.css";
export default function AdminLayout({ children }: { children: ReactNode }) {
  return <main className={`cape-page ${styles.page}`}>{children}</main>;
}
