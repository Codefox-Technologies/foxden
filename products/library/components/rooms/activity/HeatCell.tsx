"use client";

import { Tooltip } from "@/packages/brand/react/Popover";
import styles from "../activity.module.css";

/** The value is always printed, so nothing is told by colour alone. */
export function HeatCell({ step, value, detail }: { step: number; value: string; detail: string }) {
  if (!step) return <span className={styles.heatEmpty} aria-label={detail}>·</span>;
  return (
    <Tooltip content={detail}>
      <span className={styles.heatCell} data-step={step} tabIndex={0} aria-label={detail}>
        {value}
      </span>
    </Tooltip>
  );
}
