"use client";

import { Tooltip } from "@/packages/brand/react/Popover";
import styles from "../activity.module.css";

/**
 * One cell of a heat view: its value printed (so nothing is told by colour alone, and nothing hides behind
 * the tooltip), shaded by its step, and on hover or focus the detail behind it.
 */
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
