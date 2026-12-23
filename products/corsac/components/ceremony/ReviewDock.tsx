"use client";

import { Button } from "@/packages/brand/react/controls";
import styles from "./ceremony.module.css";

export default function ReviewDock({
  role,
  busy,
  onConfirm,
}: {
  role: "approver" | "viewer";
  busy: boolean;
  onConfirm(): void;
}) {
  return (
    <div className={styles.actionDock}>
      <div className={styles.dockRow}>
        <Button
          variant="primary"
          size="touch"
          className={`${styles.actionButton} ${styles.actionButtonReady}`}
          loading={busy}
          onClick={onConfirm}
        >
          {role === "approver" ? "Approve" : "I have read this"}
        </Button>
      </div>
    </div>
  );
}
