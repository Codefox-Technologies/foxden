"use client";
/**
 * Everything on it is what the product answered for this reader just now (lib/suite/links.ts); nothing is
 * kept once it closes. Focus goes back to the chip.
 */
import { useEffect, useRef } from "react";
import { Chip } from "@/packages/brand/react/controls";
import { Popover, PopoverContent } from "@/packages/brand/react/Popover";
import { AppAction } from "@/packages/brand/react/OtherApp";
import { SuiteHead } from "@/packages/brand/react/SuiteHead";
import { productOf, type RecordView } from "./SuiteLink";
import styles from "./suite.module.css";

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1).replace(/_/g, " ");

export function RecordCard({ chip, view, onClose }: { chip: HTMLElement; view: RecordView; onClose: () => void }) {
  const anchor = useRef<HTMLElement | null>(chip);
  anchor.current = chip;
  const { name } = productOf(view.app);
  useEffect(() => {
    chip.setAttribute("aria-expanded", "true");
    return () => chip.setAttribute("aria-expanded", "false");
  }, [chip]);
  return (
    <Popover open anchorRef={anchor} onOpenChange={(open) => !open && onClose()}>
      <PopoverContent className={styles.card} aria-label={`${view.title}, in ${name}`} side="bottom" align="start">
        <div className={styles.cardHead}>
          <SuiteHead app={view.app} size={16} />
          <span>{name} · {capital(view.type)}</span>
        </div>
        <p className={styles.cardTitle}>{view.title}</p>
        {view.detail && <p className={styles.cardDetail}>{view.detail}</p>}
        <div className={styles.cardFoot}>
          {view.state ? <Chip>{capital(view.state)}</Chip> : <span />}
          <AppAction app={view.app} size="sm" href={view.url} data-autofocus>
            {`Open in ${name}`}
          </AppAction>
        </div>
      </PopoverContent>
    </Popover>
  );
}
