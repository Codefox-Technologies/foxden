"use client";

import { Button } from "@/packages/brand/react/controls";
import styles from "./ceremony.module.css";

/**
 * The action surface for an approver or a viewer. They own no fields, so there
 * is no checklist or progress to show: one button says what is being asked
 * ("Approve", "I have read this"), on the same dock the signer's Finish uses.
 */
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
