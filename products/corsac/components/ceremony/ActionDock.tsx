"use client";

import { type CSSProperties, useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/packages/brand/react/controls";
import { Icon } from "@/packages/brand/react/icons";
import { Progress } from "@/packages/brand/react/Notice";
import type { CeremonyField } from "./api";
import styles from "./ceremony.module.css";

/**
 * Nouns, not the verbs the field boxes wear. In the box "Sign" is an
 * instruction you are looking straight at; in a list of five rows it reads as
 * five instructions competing for the same click.
 */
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
 * Read at the moment of the gesture, not at mount: a signer who turns the
 * system setting on mid-ceremony gets the still version from the next press.
 * Used only to decide whether the checklist gets an exit — under `reduce`
 * there is no exit animation to wait for, so the panel just goes.
 */
function reducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

/** Stagger cap: past this the list is long enough that a cascade reads as lag. */
const MAX_STAGGER_ROWS = 8;

/**
 * The ceremony's one action surface: what is left, what each remaining item
 * is, and the button that ends the signing.
 *
 * The count is the whole point of the checklist and it covers OPTIONAL fields
 * too, so a signer is never told "done" while two empty boxes sit on page 3.
 * The primary button still follows the required-only walk — optional work is
 * shown, never enforced.
 */
export default function ActionDock({
  items,
  nextField,
  finishable,
  busy,
  onJump,
  onFinish,
}: {
  /** The signer's own fillable fields, in document order (ceremony-logic). */
  items: CeremonyField[];
  /** Next stop on the required-field walk, or null when the walk is done. */
  nextField: CeremonyField | null;
  finishable: boolean;
  busy: boolean;
  onJump(field: CeremonyField): void;
  onFinish(): void;
}) {
  const [open, setOpen] = useState(false);
  // Held one beat past `open` so the panel can animate out instead of
  // vanishing. Never set under `reduce` — see reducedMotion().
  const [closing, setClosing] = useState(false);
  const dockRef = useRef<HTMLDivElement>(null);
  const openRef = useRef(false);
  openRef.current = open;

  const close = useCallback(() => {
    if (!openRef.current) return;
    setOpen(false);
    if (!reducedMotion()) setClosing(true);
  }, []);

  // A timer, not animationend: the row animations bubble their own end events
  // through this node, and a panel stuck half-closed because one of them was
  // skipped is worse than a fixed 200ms.
  useEffect(() => {
    if (!closing) return;
    const t = setTimeout(() => setClosing(false), 200);
    return () => clearTimeout(t);
  }, [closing]);

  // A panel over the document closes the way every other overlay here does:
  // Escape, or a press anywhere that is not it.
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
          // On the way out it is decoration, not content: hide it from the
          // reader that already heard aria-expanded flip to false.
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
                    // Rows arrive in reading order rather than all at once, so
                    // the list resolves top-down the way it will be read.
                    style={{ "--row": Math.min(i, MAX_STAGGER_ROWS) } as CSSProperties}
                    // The marker and the muted meta column carry the state
                    // visually; the label has to carry it for everyone else.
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
            {/* Keyed on the count so each fill replays the tick: the number
                changes while the signer is looking at the page, not at the
                dock, and the bar alone is too quiet to catch. The button's
                name says the same thing, so the bar is drawing only. */}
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
          // The ready class is added exactly once, when the last required
          // field lands, and its one-shot ring is the only unprompted motion
          // in the ceremony: the document is done, this is the commitment.
          className={
            finishable ? `${styles.actionButton} ${styles.actionButtonReady}` : styles.actionButton
          }
          loading={busy}
          onClick={() => (finishable ? onFinish() : nextField && onJump(nextField))}
        >
          {/* Keyed on the text: "Start signing" -> "Next field" -> "Finish
              signing" is three different promises, not one label being
              edited. */}
          <span className={styles.actionLabel} key={label}>
            {label}
          </span>
        </Button>
      </div>
    </div>
  );
}
