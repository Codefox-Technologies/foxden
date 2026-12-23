"use client";

import { type CSSProperties, useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/packages/brand/react/controls";
import { Icon } from "@/packages/brand/react/icons";
import { Progress } from "@/packages/brand/react/Notice";
import type { CeremonyField } from "./api";
import styles from "./ceremony.module.css";

const TYPE_NOUN: Record<string, string> = {
  signature: "Signature",
  initials: "Initials",
  date: "Date",
  name: "Full name",
  email: "Email",
  text: "Text",
  checkbox: "Checkbox",
  dropdown: "Choice",
  radio: "Choice",
};

function rowLabel(field: CeremonyField): string {
  return field.label ?? TYPE_NOUN[field.type] ?? "Field";
}

/**
 * Read at the moment of the gesture: the system setting can change mid-ceremony. Under `reduce` there is no
 * exit animation to wait for.
 */
function reducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

const MAX_STAGGER_ROWS = 8;

/**
 * The count covers optional fields too, so a signer is never told "done" while empty boxes remain. The button
 * follows the required-only walk: optional work is shown, never enforced.
 */
export default function ActionDock({
  items,
  nextField,
  finishable,
  busy,
  onJump,
  onFinish,
}: {
  items: CeremonyField[];
  /** Next stop on the required-field walk, or null when the walk is done. */
  nextField: CeremonyField | null;
  finishable: boolean;
  busy: boolean;
  onJump(field: CeremonyField): void;
  onFinish(): void;
}) {
  const [open, setOpen] = useState(false);
  // Held past `open` so the panel can animate out. Never set under `reduce`.
  const [closing, setClosing] = useState(false);
  const dockRef = useRef<HTMLDivElement>(null);
  const openRef = useRef(false);
  openRef.current = open;

  const close = useCallback(() => {
    if (!openRef.current) return;
    setOpen(false);
    if (!reducedMotion()) setClosing(true);
  }, []);

  // A timer, not animationend: the rows' own end events bubble through this node, and a skipped one would leave
  // the panel half-closed.
  useEffect(() => {
    if (!closing) return;
    const t = setTimeout(() => setClosing(false), 200);
    return () => clearTimeout(t);
  }, [closing]);

  // Closes on Escape or a press outside, like every other overlay here.
  useEffect(() => {
    if (!open) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") close();
    }
    function onPointer(e: PointerEvent) {
      if (!dockRef.current?.contains(e.target as Node)) close();
    }
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointer);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointer);
    };
  }, [open, close]);

  const done = items.filter((i) => i.insertedAt).length;
  const total = items.length;
  const left = total - done;

  const label = finishable ? "Finish signing" : done > 0 ? "Next field" : "Start signing";

  return (
    <div className={styles.actionDock} ref={dockRef}>
      {(open || closing) && total > 0 && (
        <div
          className={closing ? `${styles.checklist} ${styles.checklistClosing}` : styles.checklist}
          id="signing-checklist"
          // On the way out it is decoration: aria-expanded already said false.
          aria-hidden={closing || undefined}
        >
          <p className={styles.checklistHead}>
            {left === 0 ? "Every field is filled" : `${left} field${left === 1 ? "" : "s"} left`}
          </p>
          <ul className={styles.checklistItems}>
            {items.map((item, i) => {
              const filled = !!item.insertedAt;
              return (
                <li key={item.id}>
                  <button
                    type="button"
                    className={styles.checkRow}
                    style={{ "--row": Math.min(i, MAX_STAGGER_ROWS) } as CSSProperties}
                    // The marker and the meta column say the state only visually; the label says it for everyone else.
                    aria-label={`${rowLabel(item)}, page ${item.page}, ${
                      filled ? "filled" : item.required ? "required, empty" : "optional, empty"
                    }. Go to this field.`}
                    onClick={() => {
                      close();
                      onJump(item);
                    }}
                  >
                    <span
                      className={filled ? styles.checkMarkDone : styles.checkMark}
                      aria-hidden="true"
                    >
                      <Icon name={filled ? "check-circle" : "circle"} size={16} />
                    </span>
                    <span className={filled ? styles.checkLabelDone : styles.checkLabel}>
                      {rowLabel(item)}
                    </span>
                    <span className={styles.checkMeta}>
                      {filled ? "Filled" : item.required ? "Required" : "Optional"} · p.{item.page}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      <div className={styles.dockRow}>
        {total > 0 && (
          <Button
            size="touch"
            className={styles.progressToggle}
            aria-expanded={open}
            aria-controls="signing-checklist"
            aria-label={`${done} of ${total} filled`}
            onClick={() => {
              if (open) close();
              else {
                setClosing(false);
                setOpen(true);
              }
            }}
          >
            {/*
             * Keyed on the count so each fill replays the tick. The button's name says the same, so the bar is drawing
             * only.
             */}
            <Progress
              key={done}
              className={styles.progress}
              value={done}
              max={total}
              size="sm"
              label={`${done} of ${total} filled`}
              aria-hidden="true"
            />
          </Button>
        )}
        <Button
          variant="primary"
          size="touch"
          // Added once, when the last required field lands.
          className={
            finishable ? `${styles.actionButton} ${styles.actionButtonReady}` : styles.actionButton
          }
          loading={busy}
          onClick={() => (finishable ? onFinish() : nextField && onJump(nextField))}
        >
          <span className={styles.actionLabel} key={label}>
            {label}
          </span>
        </Button>
      </div>
    </div>
  );
}
