"use client";
/**
 * A record's card (design §7.6), opened from its chip in a page: the product and kind, the record's own title, its
 * one line (a deal's stage, a company's domain, a meeting's date), its state, and "Open in Fennec". Everything on it
 * is what the product answered for this reader just now (lib/suite/links.ts); nothing is kept once it closes.
 * Escape, a press outside, or the chip again closes it, and focus goes back to the chip.
 */
import { useEffect, useRef } from "react";
import { Chip } from "@/packages/brand/react/controls";
import { Popover, PopoverContent } from "@/packages/brand/react/Popover";
import { productOf, type RecordView } from "./SuiteLink";
import styles from "./suite.module.css";

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1).replace(/_/g, " ");

export function RecordCard({ chip, view, onClose }: { chip: HTMLElement; view: RecordView; onClose: () => void }) {
  const anchor = useRef<HTMLElement | null>(chip);
  anchor.current = chip;
  const { name, mark } = productOf(view.app);
  useEffect(() => {
    chip.setAttribute("aria-expanded", "true");
    return () => chip.setAttribute("aria-expanded", "false");
  }, [chip]);
  return (
    <Popover open anchorRef={anchor} onOpenChange={(open) => !open && onClose()}>
      <PopoverContent className={styles.card} aria-label={`${view.title}, in ${name}`} side="bottom" align="start">
        <div className={styles.cardHead}>
          <span className={styles.mark} data-mark={mark} aria-hidden="true" />
          <span>{name} · {capital(view.type)}</span>
        </div>
        <p className={styles.cardTitle}>{view.title}</p>
        {view.detail && <p className={styles.cardDetail}>{view.detail}</p>}
        <div className={styles.cardFoot}>
          {view.state ? <Chip>{capital(view.state)}</Chip> : <span />}
          <a className="fx-btn fx-btn-sm" href={view.url} target="_blank" rel="noopener noreferrer" data-autofocus>
            Open in {name}
          </a>
        </div>
      </PopoverContent>
    </Popover>
  );
}
